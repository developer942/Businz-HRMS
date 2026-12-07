import React, { useState, useEffect, useMemo, useRef, useDeferredValue } from 'react';
import { StandardTablePagination } from '../common/StandardTablePagination';
import { useHRMS } from '../../context/HRMSContext';
import type { AttendanceRecord } from '../../types/hrms';
import {
  DEFAULT_ATTENDANCE_DAY_START_TIME,
  getAttendanceDayDateStr,
} from '../../services/attendanceDayEngine';
import {
  acquireHighAccuracyGps,
  acquireGpsWithBoundedRetry,
  cancelActiveGpsAcquisition,
  checkGpsPermissionState,
  clearCachedGpsReading,
  detectBrowserDeviceCategory,
  evaluateGeofenceBoundary,
  getCachedFreshGpsReading,
  getMobileLocationInstructions,
  requestFreshGpsPosition,
  calculateHaversineMeters as calculateAccurateHaversine,
  prewarmGps,
  GpsAcquisitionError,
  type GpsErrorCode
} from '../../services/gpsAcquisitionService';
import {
  ScanFace,
  Camera,
  CameraOff,
  CheckCircle2,
  RefreshCw,
  History,
  ShieldAlert,
  MapPin,
  XCircle,
  Navigation,
  X,
  Clock,
  User,
  Users,
  FlipHorizontal,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Image,
  Search,
  SlidersHorizontal,
  Loader2,
  Route,
  AlertTriangle
} from 'lucide-react';
import { EmployeeFieldActivityModal } from '../tracking/EmployeeFieldActivityModal';
import type { FieldAssignment, FieldTripSession } from '../../types/tracking';
import { formatDateDDMMYYYY, normalizeToYYYYMMDD, formatTimeDisplay } from '../../utils/dateUtils';
import {
  parseTimeToMinutes,
  buildEmployeeMonthlyAttendanceOtReport,
  calculateEnterpriseOvertimeRateAndAmount,
  buildEmployeeMonthlyAttendanceCalendar,
  resolveOvernightAttendanceSession,
  resolveEmployeeOtEligibility,
  calculateDailyOvertimeFromWorkedMinutes,
  formatDurationHoursAndMinutes,
  formatHoursAndMinutes,
  formatRecordWorkingAndOtDurations
} from '../../services/attendanceCalculationEngine';
import { isOwnerOrCEO, isAttendanceExemptEmployee } from '../../data/hrmsInitialData';
import { formatCurrency } from '../../utils/numbers';
import { normalizeImageDataUri } from '../../utils/imageUtils';
import type { FaceLog } from '../../types/hrms';
import {
  submitVerifiedFacePunch,
  fetchCanonicalGeofenceSettings,
  fetchAuthoritativeShiftStatus,
  reportClientGpsDiagnostic,
  type AuthoritativeShiftStatusResponse
} from '../../services/attendanceApi';
import { supabaseDirect } from '../../services/supabaseDirectService';

const reverseGeocodeMemoryCache = new Map<string, string>();

const formatFullHumanDate = (dateRaw?: string): string => {
  const ymd = normalizeToYYYYMMDD(dateRaw);
  if (!ymd) return formatDateDDMMYYYY(dateRaw);
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return formatDateDDMMYYYY(dateRaw);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
};

const isGenericPlaceholderAddress = (addr?: string | null): boolean => {
  if (!addr) return true;
  const clean = String(addr).trim().toLowerCase();
  if (!clean || clean === '—' || clean === '-' || clean === 'n/a') return true;
  if (
    clean === 'hq office' ||
    clean === 'plant hq' ||
    clean === 'main plant hq' ||
    clean === 'verified office geofence' ||
    clean === 'daily field work (gps verified)' ||
    clean === 'daily field work (flexible attendance)' ||
    clean === 'field work (gps)' ||
    clean === 'field work' ||
    clean === 'field visit' ||
    clean === 'field duty' ||
    clean === 'authorized field duty' ||
    clean === 'authorized field duty site' ||
    clean === 'field site' ||
    clean === 'client site' ||
    clean === 'client location' ||
    clean === 'current location' ||
    clean === 'location pending'
  ) {
    return true;
  }
  if (clean.startsWith('live gps (') || clean.startsWith('authorized field duty')) {
    return true;
  }
  return false;
};

const reverseGeocodeCoordinates = async (
  lat: number,
  lng: number,
  officePrefix?: string,
  timeoutMs = 2200
): Promise<string | null> => {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
    return null;
  }
  const cleanPrefix = officePrefix && !isGenericPlaceholderAddress(officePrefix) ? officePrefix.trim() : undefined;
  const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const cached = reverseGeocodeMemoryCache.get(cacheKey);
  if (cached) {
    if (cleanPrefix && !cached.toLowerCase().includes(cleanPrefix.toLowerCase())) {
      return `${cleanPrefix}, ${cached}`;
    }
    return cached;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const resp = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`,
      { headers: { 'Accept-Language': 'en' }, signal: controller.signal }
    );
    clearTimeout(timer);
    if (!resp.ok) return null;
    const data = await resp.json();
    let readable = '';
    if (data?.display_name) {
      readable = String(data.display_name).trim();
    } else {
      const addr = data?.address || {};
      const road = addr.road || addr.pedestrian || addr.industrial || '';
      const area =
        addr.suburb ||
        addr.neighbourhood ||
        addr.quarter ||
        addr.village ||
        addr.town ||
        '';
      const city =
        addr.city ||
        addr.town ||
        addr.city_district ||
        addr.county ||
        addr.state_district ||
        '';
      const state = addr.state || '';
      const parts = Array.from(
        new Set([road, area, city, state].map(v => String(v || '').trim()).filter(Boolean))
      );
      readable = parts.join(', ');
    }
    if (!readable) return null;
    reverseGeocodeMemoryCache.set(cacheKey, readable);
    if (cleanPrefix && !readable.toLowerCase().includes(cleanPrefix.toLowerCase())) {
      return `${cleanPrefix}, ${readable}`;
    }
    return readable;
  } catch {
    return null;
  }
};

const readCachedTodayPunchFromStorage = (candidateIds: Array<string | undefined>, dateStr: string): any | null => {
  if (typeof window === 'undefined' || !dateStr) return null;
  for (const rawId of candidateIds) {
    const idLower = String(rawId || '').trim().toLowerCase();
    if (!idLower) continue;
    try {
      const raw = localStorage.getItem(`vrm_authoritative_today_punch_${idLower}_${dateStr}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && (parsed.checkIn || parsed.checkOut)) {
          return parsed;
        }
      }
    } catch { }
  }
  return null;
};

const getLocalDateString = (d = new Date()) => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getLocalTimestampString = (d = new Date()) => {
  const dateStr = getLocalDateString(d);
  const hours = String(d.getHours()).padStart(2, '0');
  const mins = String(d.getMinutes()).padStart(2, '0');
  const secs = String(d.getSeconds()).padStart(2, '0');
  return `${dateStr} ${hours}:${mins}:${secs}`;
};

const formatAttendanceTime = (ts: string) => {
  if (!ts) return '--:--';
  const trimmed = ts.trim();
  if (/^\d{1,2}:\d{2}(:\d{2})?\s*(AM|PM)$/i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.includes(' ') || trimmed.includes('T')) {
    const parts = trimmed.split(/[\sT]/);
    const timePart = parts[1]?.substring(0, 8);
    if (timePart) {
      const [hStr, mStr, sStr] = timePart.split(':');
      const h = parseInt(hStr, 10);
      if (!isNaN(h)) {
        const ampm = h >= 12 ? 'PM' : 'AM';
        const formattedHour = h % 12 === 0 ? 12 : h % 12;
        const padHour = String(formattedHour).padStart(2, '0');
        return sStr ? `${padHour}:${mStr}:${sStr} ${ampm}` : `${padHour}:${mStr} ${ampm}`;
      }
    }
  }
  return ts;
};

const normalizeToFullTimestamp = (timeOrTimestamp: string, dateStr: string): string => {
  if (!timeOrTimestamp) return `${dateStr} 00:00:00`;
  const raw = String(timeOrTimestamp).trim();
  if (raw.includes('-') && (raw.includes(' ') || raw.includes('T'))) {
    return raw.replace('T', ' ').slice(0, 19);
  }
  const upper = raw.toUpperCase();
  const isPM = upper.includes('PM');
  const isAM = upper.includes('AM');
  const clean = upper.replace(/AM|PM/g, '').trim();
  const parts = clean.split(':');
  let h = parseInt(parts[0], 10) || 0;
  const m = parseInt(parts[1], 10) || 0;
  const s = parseInt(parts[2], 10) || 0;
  if (isPM && h < 12) h += 12;
  if (isAM && h === 12) h = 0;
  const hh = String(h).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return `${dateStr} ${hh}:${mm}:${ss}`;
};

export interface FaceAttendanceProps {
  mode?: 'daily' | 'log';
}

export const FaceAttendance: React.FC<FaceAttendanceProps> = ({ mode = 'daily' }) => {
  const {
    employees,
    markAttendance,
    addFaceLog,
    faceLogs,
    attendanceRecords,
    applyServerAttendanceRecord,
    geofenceConfig,
    updateGeofenceConfig,
    currentUser,
    setActiveModule,
    getTodayFieldAssignment,
    getEmployeeShiftAttendanceState,
    submitMissedPunchRequest,
    syncAllWithCloud,
    overtimeRequests,
    overtimePolicy,
    departmentOtPolicies,
    employeeOtPolicies,
    payrollSettingsConfig,
    shifts,
    holidayPolicies,
    leaveRequests,
    weeklySchedules,
    startTrip,
    endTrip,
    tripSessions,
    liveTrackingRuntimeState,
    adoptServerTrackingSession,
    finalizeServerTrackingSession,
    attendanceConfig
  } = useHRMS();
  const [inspectingRouteModal, setInspectingRouteModal] = useState<{
    assignment: FieldAssignment;
    trip?: FieldTripSession;
  } | null>(null);
  const [selectedEmpId, setSelectedEmpId] = useState<string>(() => currentUser.employeeId || employees[0]?.employeeId || 'EMP-001');
  const [isCameraActive, setIsCameraActive] = useState<boolean>(false);
  const [isMirrored, setIsMirrored] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('vrm_hrms_camera_mirrored');
      return saved !== null ? saved === 'true' : true;
    } catch {
      return true;
    }
  });
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [scanResult, setScanResult] = useState<{ status: 'success' | 'error' | null; message: string }>({ status: null, message: '' });
  const configuredDayStartTime = attendanceConfig?.attendanceDayStartTime || DEFAULT_ATTENDANCE_DAY_START_TIME;
  const configuredTimezone = attendanceConfig?.attendanceTimezone || 'Asia/Kolkata';
  const [punchType, setPunchType] = useState<'Check-In' | 'Check-Out'>('Check-In');
  const [todayStr, setTodayStr] = useState<string>(() =>
    getAttendanceDayDateStr(new Date(), configuredDayStartTime, configuredTimezone)
  );
  const isCEO = isOwnerOrCEO(currentUser);
  const isHrOrAdmin = useMemo(() => {
    const role = String(currentUser.role || '').trim();
    const dept = String(currentUser.department || '').trim().toLowerCase();
    const desig = String(currentUser.designation || '').trim().toLowerCase();
    return (
      role === 'Super Admin' ||
      role === 'HR Manager' ||
      role === 'HR Admin' ||
      role === 'HR' ||
      role === 'Management' ||
      role === 'Admin' ||
      dept === 'hr' ||
      dept.includes('human resource') ||
      desig.includes('hr')
    );
  }, [currentUser]);

  const [activityViewTab, setActivityViewTab] = useState<'my' | 'all'>(() =>
    (isOwnerOrCEO(currentUser) || isHrOrAdmin) ? 'all' : 'my'
  );
  const [selectedMonth, setSelectedMonth] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [staffSearchQuery, setStaffSearchQuery] = useState<string>('');
  const [selectedDeptFilter, setSelectedDeptFilter] = useState<string>('all');
  const [selectedEmpFilter, setSelectedEmpFilter] = useState<string>('all');
  const [selectedStatusFilter, setSelectedStatusFilter] = useState<string>('all');
  const [isMobileFilterSheetOpen, setIsMobileFilterSheetOpen] = useState<boolean>(false);
  const [draftDeptFilter, setDraftDeptFilter] = useState<string>('all');
  const [draftEmpFilter, setDraftEmpFilter] = useState<string>('all');
  const [draftStatusFilter, setDraftStatusFilter] = useState<string>('all');
  const [previewPhoto, setPreviewPhoto] = useState<{
    url: string;
    title: string;
    subtitle: string;
    time?: string;
    location?: string;
  } | null>(null);
  const [expandedRecordId, setExpandedRecordId] = useState<string | null>(null);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 768 : false
  );

  useEffect(() => {
    const handleResize = () => {
      setIsMobileViewport(window.innerWidth <= 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const formatMonthDisplay = (monthStr: string) => {
    if (!monthStr) return '';
    const [year, month] = monthStr.split('-').map(Number);
    const date = new Date(year, month - 1, 1);
    return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  };

  const handlePrevMonth = () => {
    const [year, month] = selectedMonth.split('-').map(Number);
    const prevDate = new Date(year, month - 2, 1);
    const y = prevDate.getFullYear();
    const m = String(prevDate.getMonth() + 1).padStart(2, '0');
    setSelectedMonth(`${y}-${m}`);
  };

  const handleNextMonth = () => {
    const [year, month] = selectedMonth.split('-').map(Number);
    const nextDate = new Date(year, month, 1);
    const y = nextDate.getFullYear();
    const m = String(nextDate.getMonth() + 1).padStart(2, '0');
    setSelectedMonth(`${y}-${m}`);
  };

  // Reactively track current Attendance Day (05:00 AM cycle in Asia/Kolkata — NEVER flips at midnight!)
  useEffect(() => {
    const syncAttDay = () => {
      const cur = getAttendanceDayDateStr(new Date(), configuredDayStartTime, configuredTimezone);
      setTodayStr(prev => prev !== cur ? cur : prev);
    };
    syncAttDay();
    const timer = setInterval(syncAttDay, 10000);
    return () => clearInterval(timer);
  }, [configuredDayStartTime, configuredTimezone]);

  const selectedEmp = employees.find(e =>
    String(e.employeeId || '').trim().toLowerCase() === String(selectedEmpId || '').trim().toLowerCase() ||
    String(e.id || '').trim().toLowerCase() === String(selectedEmpId || '').trim().toLowerCase()
  );

  // Local immediate committed record for current Attendance Day so UI buttons (Punch In / Punch Out) never lag or flicker during cloud sync
  const [committedTodayRecord, setCommittedTodayRecord] = useState<any | null>(() =>
    readCachedTodayPunchFromStorage(
      [currentUser.employeeId, currentUser.id, selectedEmpId],
      getAttendanceDayDateStr(new Date(), configuredDayStartTime, configuredTimezone)
    )
  );
  const [serverShiftStatus, setServerShiftStatus] = useState<AuthoritativeShiftStatusResponse | null>(null);
  const [isCheckingServerStatus, setIsCheckingServerStatus] = useState<boolean>(() => {
    if (mode === 'log') return false;
    const cached = readCachedTodayPunchFromStorage(
      [currentUser.employeeId, currentUser.id, selectedEmpId],
      getLocalDateString()
    );
    return !cached;
  });

  // Authoritative Attendance Verification Method resolution:
  // Server shift-status (PostgreSQL) > Employee Directory list > Current User session > Face Attendance
  const effectiveAttendanceMethodInfo = useMemo(() => {
    const isSelfTarget =
      !selectedEmpId ||
      selectedEmpId.toLowerCase() === String(currentUser.employeeId || '').toLowerCase() ||
      selectedEmpId.toLowerCase() === String(currentUser.id || '').toLowerCase();
    const rawMethod =
      serverShiftStatus?.attendanceMethod ||
      selectedEmp?.attendanceMethod ||
      (selectedEmp as any)?.attendance_method ||
      (isSelfTarget ? (currentUser.attendanceMethod || (currentUser as any).attendance_method) : undefined) ||
      'Face Attendance';
    const canonicalFromServer = String(serverShiftStatus?.canonicalAttendanceMethod || '').toUpperCase();
    const low = String(rawMethod).trim().toLowerCase();
    const isTrackingField =
      canonicalFromServer === 'TRACKING_FIELD' ||
      low === 'tracking field' ||
      low === 'tracking_field' ||
      low === 'tracking field (new)' ||
      low === 'permanent field';
    const isFlexible =
      !isTrackingField &&
      (canonicalFromServer === 'FLEXIBLE' || low === 'flexible' || low === 'gps location');
    const isBiometric =
      canonicalFromServer === 'BIOMETRIC_FINGERPRINT' ||
      low === 'biometric' ||
      low === 'biometric fingerprint' ||
      low === 'biometric device';
    const label = isTrackingField
      ? 'Tracking Field'
      : isFlexible
        ? 'Flexible'
        : isBiometric
          ? 'Biometric Fingerprint'
          : low === 'exempt'
            ? 'Exempt'
            : 'Face Attendance';
    const allowAnyValidGps =
      typeof serverShiftStatus?.allowAnyValidGps === 'boolean'
        ? serverShiftStatus.allowAnyValidGps
        : (isFlexible || isTrackingField);
    const geofenceRequired =
      typeof serverShiftStatus?.geofenceRequired === 'boolean'
        ? serverShiftStatus.geofenceRequired
        : (!isFlexible && !isTrackingField && !isBiometric && low !== 'exempt');
    const trackingRequired =
      typeof serverShiftStatus?.trackingRequired === 'boolean'
        ? serverShiftStatus.trackingRequired
        : isTrackingField;
    return {
      label,
      isFlexible,
      isTrackingField,
      isBiometric,
      allowAnyValidGps,
      geofenceRequired,
      trackingRequired,
    };
  }, [serverShiftStatus, selectedEmp, selectedEmpId, currentUser]);

  // Lightweight ticker for shift window & 1-hour delay evaluation (only needed in live daily punch mode)
  const [ticker, setTicker] = useState<number>(0);
  useEffect(() => {
    if (mode !== 'daily') return;
    const t = setInterval(() => setTicker(prev => prev + 1), 15000);
    return () => clearInterval(t);
  }, [mode]);

  const todayAttendance = useMemo(() => {
    const candidateIds = new Set(
      [
        selectedEmpId,
        selectedEmp?.employeeId,
        selectedEmp?.id,
        currentUser.employeeId,
        currentUser.id,
      ]
        .filter(Boolean)
        .map(v => String(v).trim().toLowerCase())
    );
    // Also honor an active overnight shift anchored on yesterday (e.g. 10 PM -> 7 AM still running at 5:30 AM)
    const activeShiftDate =
      (serverShiftStatus?.state === 'CHECKED_IN' && serverShiftStatus?.shiftDate) || todayStr;
    const matches = attendanceRecords.filter(a => {
      const aEmp = String(a.employeeId || '').trim().toLowerCase();
      const matchesEmp = Boolean(aEmp && candidateIds.has(aEmp));
      const recShift = normalizeToYYYYMMDD(a.shiftDate);
      const recDate = normalizeToYYYYMMDD(a.date);
      const stLower = String(a.status || '').trim().toLowerCase();
      if (stLower === 'missing punch' || stLower === 'missed punch-out' || stLower === 'mu') {
        return false;
      }
      const matchesDate =
        recShift === activeShiftDate ||
        recDate === activeShiftDate ||
        recShift === todayStr ||
        recDate === todayStr;
      return matchesEmp && matchesDate;
    });

    const fromRecords = matches.length <= 1
      ? matches[0]
      : (
        matches.find(a => a.checkIn && a.checkIn !== '--:--' && a.checkIn.trim() !== '' && (!a.checkOut || a.checkOut === '--:--')) ||
        matches.find(a => a.checkIn && a.checkIn !== '--:--' && a.checkIn.trim() !== '') ||
        matches.find(a => (a.method as string) === 'Manual Override' || a.method === 'Manual Punch' || Boolean(a.reason)) ||
        matches[0]
      );

    const cachedFromStorage = readCachedTodayPunchFromStorage(Array.from(candidateIds), activeShiftDate);
    const activeCommitted = committedTodayRecord || cachedFromStorage;

    const isCommittedForToday =
      activeCommitted &&
      String(activeCommitted.status || '').toLowerCase() !== 'missing punch' &&
      (normalizeToYYYYMMDD(activeCommitted.shiftDate) === activeShiftDate ||
        normalizeToYYYYMMDD(activeCommitted.date) === activeShiftDate ||
        normalizeToYYYYMMDD(activeCommitted.shiftDate) === todayStr ||
        normalizeToYYYYMMDD(activeCommitted.date) === todayStr) &&
      (candidateIds.size === 0 || candidateIds.has(String(activeCommitted.employeeId || '').trim().toLowerCase()));

    if (!fromRecords) {
      return isCommittedForToday ? activeCommitted : undefined;
    }
    if (!isCommittedForToday) {
      return fromRecords;
    }
    const isManualOverride = (fromRecords.method as string) === 'Manual Override' || fromRecords.method === 'Manual Punch' || Boolean(fromRecords.reason);
    if (isManualOverride) {
      return fromRecords;
    }
    return {
      ...fromRecords,
      checkIn: (fromRecords.checkIn && fromRecords.checkIn !== '--:--' && fromRecords.checkIn.trim() !== '')
        ? fromRecords.checkIn
        : activeCommitted.checkIn,
      checkOut: (fromRecords.checkOut && fromRecords.checkOut !== '--:--' && fromRecords.checkOut.trim() !== '')
        ? fromRecords.checkOut
        : activeCommitted.checkOut,
      checkInPhoto: fromRecords.checkInPhoto || activeCommitted.checkInPhoto,
      checkOutPhoto: fromRecords.checkOutPhoto || activeCommitted.checkOutPhoto,
      checkInLocation: (fromRecords as any).checkInLocation || activeCommitted.checkInLocation || fromRecords.location?.address,
      checkOutLocation: (fromRecords as any).checkOutLocation || activeCommitted.checkOutLocation,
    };
  }, [attendanceRecords, selectedEmpId, selectedEmp, currentUser.employeeId, currentUser.id, todayStr, committedTodayRecord]);

  // Shift Window Evaluation (synchronized with authoritative server status and todayAttendance)
  const shiftEval = useMemo(() => {
    const localEval = getEmployeeShiftAttendanceState(selectedEmpId);
    const hasTodayIn = Boolean(todayAttendance?.checkIn && todayAttendance.checkIn.trim() !== '' && todayAttendance.checkIn !== '--:--');
    const hasTodayOut = Boolean(todayAttendance?.checkOut && todayAttendance.checkOut.trim() !== '' && todayAttendance.checkOut !== '--:--');

    if (hasTodayIn && hasTodayOut) {
      return {
        ...localEval,
        canCheckIn: false,
        canCheckOut: false,
        statusBadge: 'Completed' as const,
        message: serverShiftStatus?.message || "Today's attendance is completed.",
      };
    }

    if (hasTodayIn && !hasTodayOut) {
      return {
        ...localEval,
        canCheckIn: false,
        canCheckOut: serverShiftStatus ? serverShiftStatus.canCheckOut : true,
        statusBadge: 'Checked-In Active' as const,
        message: serverShiftStatus?.message || 'Checked in. Next action: Punch Out.',
      };
    }

    if (serverShiftStatus) {
      return {
        ...localEval,
        canCheckIn: serverShiftStatus.canCheckIn,
        canCheckOut: serverShiftStatus.canCheckOut,
        message: serverShiftStatus.message || localEval.message,
      };
    }
    return localEval;
  }, [selectedEmpId, ticker, attendanceRecords, getEmployeeShiftAttendanceState, serverShiftStatus, todayAttendance]);

  // Immediately synchronize today's attendance state from authoritative PostgreSQL backend on mount, employee change, and tab focus
  useEffect(() => {
    if (mode === 'log') {
      setIsCheckingServerStatus(false);
      return;
    }
    let active = true;
    const targetId = selectedEmpId || currentUser.employeeId || currentUser.id;

    // Hydrate from per-day localStorage cache immediately if available
    const cached = readCachedTodayPunchFromStorage(
      [targetId, selectedEmp?.employeeId, selectedEmp?.id, currentUser.employeeId, currentUser.id],
      todayStr
    );
    if (cached && !committedTodayRecord) {
      setCommittedTodayRecord(cached);
    }

    const hasExistingTodayRecord = Boolean(
      (todayAttendance?.checkIn && todayAttendance.checkIn !== '--:--') ||
      (cached?.checkIn && cached.checkIn !== '--:--')
    );
    if (!hasExistingTodayRecord) {
      setIsCheckingServerStatus(true);
    }

    const safetyTimer = setTimeout(() => {
      if (active) setIsCheckingServerStatus(false);
    }, 1500);

    const verifyFromServer = async () => {
      try {
        const statusRes = await fetchAuthoritativeShiftStatus(targetId);
        if (!active) return;
        if (statusRes) {
          setServerShiftStatus(statusRes);
          if (statusRes.trackingRequired && statusRes.activeTrackingSession?.id) {
            adoptServerTrackingSession({
              id: statusRes.activeTrackingSession.id,
              employeeId: statusRes.employeeId || targetId,
              employeeName: selectedEmp
                ? `${selectedEmp.firstName} ${selectedEmp.lastName}`.trim()
                : (currentUser.name || 'Employee'),
              department: selectedEmp?.department || currentUser.department || 'Operations',
              startAddress: statusRes.activeTrackingSession.startAddress,
              tripStartTime: statusRes.activeTrackingSession.tripStartTime,
              attendanceRecordId: statusRes.activeTrackingSession.attendanceRecordId,
              totalKm: statusRes.activeTrackingSession.totalKm,
              status: statusRes.activeTrackingSession.status,
              trackingStatus: statusRes.activeTrackingSession.trackingStatus,
              gpsStatus: statusRes.activeTrackingSession.gpsStatus,
              gpsQuality: statusRes.activeTrackingSession.gpsQuality,
            });
          } else if (statusRes.trackingRequired && !statusRes.activeTrackingSession) {
            // Server confirms no active GPS tracking session (e.g. expired at 05:00 AM or already punched out) -> stop local watcher
            const staleActive = tripSessions.find(
              t =>
                t.status === 'Active' &&
                (String(t.employeeId || '').toLowerCase() === String(statusRes.employeeId || targetId).toLowerCase() ||
                  String(t.employeeId || '').toLowerCase() === String(selectedEmp?.id || '').toLowerCase())
            );
            if (staleActive?.id) {
              finalizeServerTrackingSession(staleActive.id, {
                totalKm: staleActive.totalKm,
                endAddress: staleActive.endAddress,
              });
            }
          }
          const srvRec = statusRes.todayRecord || statusRes.activeAttendance;
          if (srvRec && (srvRec.checkIn || srvRec.checkOut)) {
            const formattedIn =
              (srvRec.checkIn && (formatTimeDisplay(srvRec.checkIn, '') || formatAttendanceTime(srvRec.checkIn))) ||
              null;
            const formattedOut =
              (srvRec.checkOut && (formatTimeDisplay(srvRec.checkOut, '') || formatAttendanceTime(srvRec.checkOut))) ||
              null;
            const empName = selectedEmp
              ? `${selectedEmp.firstName} ${selectedEmp.lastName}`.trim()
              : (currentUser.name || 'Employee');
            const syncedRecord = {
              id: srvRec.id,
              employeeId: srvRec.employeeId || targetId,
              employeeName: empName,
              department: selectedEmp?.department || currentUser.department || 'General',
              designation: selectedEmp?.designation || currentUser.designation,
              date: srvRec.date || todayStr,
              shiftDate: srvRec.shiftDate || srvRec.date || todayStr,
              checkIn: formattedIn,
              checkOut: formattedOut,
              checkInPhoto: normalizeImageDataUri(srvRec.checkInPhoto),
              checkOutPhoto: normalizeImageDataUri(srvRec.checkOutPhoto),
              workingHours: Number(srvRec.workingHours || 0),
              status: (srvRec.status || 'Present') as any,
              lateStatus: (srvRec.lateStatus || 'On Time') as any,
              method: 'Face Recognition' as const,
              attendanceMethod: (srvRec.attendanceMethod || statusRes.attendanceMethod || effectiveAttendanceMethodInfo.label) as any,
              faceVerified: true,
              location: {
                lat: typeof srvRec.locationLat === 'number' ? srvRec.locationLat : 0,
                lng: typeof srvRec.locationLng === 'number' ? srvRec.locationLng : 0,
                address: srvRec.locationAddress || '',
                inGeofence: srvRec.inGeofence ?? true,
              },
              checkInLocation: srvRec.checkInLocation || (formattedIn ? srvRec.locationAddress : undefined),
              checkOutLocation: srvRec.checkOutLocation || (formattedOut ? srvRec.locationAddress : undefined),
              trackingSessionId: srvRec.trackingSessionId || statusRes.activeTrackingSession?.id,
              travelKm: srvRec.travelKm ?? statusRes.activeTrackingSession?.totalKm,
              trackingSessionStatus: srvRec.trackingSessionStatus || statusRes.activeTrackingSession?.status,
              gpsQuality: srvRec.gpsQuality || statusRes.activeTrackingSession?.gpsQuality,
            };
            setCommittedTodayRecord(syncedRecord);
            applyServerAttendanceRecord(syncedRecord as any);

            if (srvRec.createdAt && formattedIn && !formattedOut) {
              const parsedEpoch = Date.parse(srvRec.createdAt);
              if (Number.isFinite(parsedEpoch)) {
                try {
                  localStorage.setItem(`vrm_punch_in_epoch_${targetId}_${todayStr}`, String(parsedEpoch));
                  if (srvRec.employeeId) {
                    localStorage.setItem(`vrm_punch_in_epoch_${srvRec.employeeId}_${todayStr}`, String(parsedEpoch));
                  }
                } catch { }
              }
            }
          }
        }
      } catch {
        // Ignore network error and fall back to existing state
      } finally {
        clearTimeout(safetyTimer);
        if (active) setIsCheckingServerStatus(false);
      }
    };

    void verifyFromServer();

    const handleVisibilityOrFocus = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void verifyFromServer();
      }
    };
    const handleMethodChanged = () => {
      void verifyFromServer();
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('hrms:attendance-method-changed', handleMethodChanged);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      active = false;
      clearTimeout(safetyTimer);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('hrms:attendance-method-changed', handleMethodChanged);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [mode, selectedEmpId, todayStr]);

  const isCheckedIn = Boolean(todayAttendance?.checkIn && todayAttendance.checkIn.trim() !== '' && todayAttendance.checkIn !== '--:--');
  const isCheckedOut = Boolean(todayAttendance?.checkOut && todayAttendance.checkOut.trim() !== '' && todayAttendance.checkOut !== '--:--');
  const isCompletedToday = Boolean(isCheckedIn && isCheckedOut);

  useEffect(() => {
    if (isCEO || isHrOrAdmin) {
      setActivityViewTab('all');
    } else {
      setActivityViewTab('my');
    }
  }, [isCEO, isHrOrAdmin, currentUser.id, currentUser.employeeId]);

  // PagarBook 2-Step Camera + GPS states
  const [isRequestingPermissions, setIsRequestingPermissions] = useState<boolean>(false);
  const [activePunchGps, setActivePunchGps] = useState<{
    latitude: number;
    longitude: number;
    accuracy: number;
    address: string;
    distance: number;
    timestamp?: number;
    readingAgeMs?: number;
    durationMs?: number;
    sampleCount?: number;
    retryCount?: number;
    browserDeviceCategory?: string;
  } | null>(null);

  // Enforce 1-Hour (60-Minute) Minimum Delay Between Punch In and Punch Out
  const oneHourCooldown = useMemo(() => {
    if (!isCheckedIn || isCheckedOut) {
      return { isCooldownActive: false, remainingMinutes: 0, unlockTimeDisplay: '' };
    }

    let parsedRecordEpochMs: number | null = null;
    if (todayAttendance?.checkIn && todayAttendance.checkIn !== '--:--' && todayAttendance.checkIn.trim() !== '') {
      const fullTs = normalizeToFullTimestamp(todayAttendance.checkIn, todayStr);
      const parsed = Date.parse(fullTs.replace(' ', 'T'));
      if (!isNaN(parsed)) {
        parsedRecordEpochMs = parsed;
      }
    }

    let savedEpochMs: number | null = null;
    try {
      const saved =
        localStorage.getItem(`vrm_punch_in_epoch_${selectedEmpId}_${todayStr}`) ||
        (currentUser.employeeId ? localStorage.getItem(`vrm_punch_in_epoch_${currentUser.employeeId}_${todayStr}`) : null);
      if (saved && !isNaN(Number(saved))) {
        savedEpochMs = Number(saved);
      }
    } catch { }

    const isManualAdjusted = Boolean(
      todayAttendance &&
      ((todayAttendance.method as string) === 'Manual Override' ||
        todayAttendance.method === 'Manual Punch' ||
        Boolean(todayAttendance.reason))
    );

    let punchInEpochMs: number | null = null;
    if (isManualAdjusted && parsedRecordEpochMs !== null) {
      punchInEpochMs = parsedRecordEpochMs;
    } else {
      punchInEpochMs = savedEpochMs ?? parsedRecordEpochMs;
    }

    if (!punchInEpochMs) {
      return { isCooldownActive: false, remainingMinutes: 0, unlockTimeDisplay: '' };
    }

    const ONE_HOUR_MS = 60 * 60 * 1000;
    const elapsedMs = Date.now() - punchInEpochMs;
    if (elapsedMs >= 0 && elapsedMs < ONE_HOUR_MS) {
      const remainingMinutes = Math.max(1, Math.ceil((ONE_HOUR_MS - elapsedMs) / 60000));
      const unlockDate = new Date(punchInEpochMs + ONE_HOUR_MS);
      const unlockTimeDisplay = unlockDate.toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
      });
      return {
        isCooldownActive: true,
        remainingMinutes,
        unlockTimeDisplay
      };
    }

    return { isCooldownActive: false, remainingMinutes: 0, unlockTimeDisplay: '' };
  }, [isCheckedIn, isCheckedOut, selectedEmpId, currentUser.employeeId, todayStr, todayAttendance, ticker]);

  // An active punch in progress exists if employee has checked in today without checking out,
  // OR if shiftEval explicitly indicates an active overnight shift punch
  const hasActiveCheckIn = Boolean(
    (isCheckedIn && !isCheckedOut) ||
    (shiftEval.canCheckOut && !shiftEval.canCheckIn && shiftEval.activeAttendance)
  );

  // Auto-switch punchType: first punch of the day must ALWAYS default to Check-In!
  useEffect(() => {
    if (hasActiveCheckIn) {
      setPunchType('Check-Out');
    } else {
      setPunchType('Check-In');
    }
  }, [selectedEmpId, hasActiveCheckIn]);

  // GPS Clock-In Modal States
  const [showGpsModal, setShowGpsModal] = useState<boolean>(false);
  const [gpsLoading, setGpsLoading] = useState<boolean>(false);
  const [gpsData, setGpsData] = useState<{
    lat: number;
    lng: number;
    distance: number;
    accuracy: number;
    classification: 'INSIDE' | 'OUTSIDE' | 'UNCERTAIN';
    isInside: boolean;
    canPunch: boolean;
    reason: string;
    address: string;
    timestamp: number;
  } | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);

  // Sync selected employee whenever logged-in user or employee directory changes
  useEffect(() => {
    const matchedEmp = employees.find(e =>
      (currentUser.employeeId && (e.employeeId?.toLowerCase() === currentUser.employeeId.toLowerCase() || e.id?.toLowerCase() === currentUser.employeeId.toLowerCase())) ||
      (currentUser.id && (e.id?.toLowerCase() === currentUser.id.toLowerCase() || e.employeeId?.toLowerCase() === currentUser.id.toLowerCase())) ||
      (currentUser.email && e.email?.toLowerCase() === currentUser.email.toLowerCase())
    );
    const resolvedId = matchedEmp?.employeeId || currentUser.employeeId || currentUser.id;
    if (resolvedId && resolvedId !== selectedEmpId) {
      setSelectedEmpId(resolvedId);
    }
  }, [currentUser, employees]);

  // GPS Location Mode: 'real' (Live Browser GPS), 'inside' (Demo Inside 35m), 'outside' (Demo Outside 650m)
  const [locationMode, setLocationMode] = useState<'real' | 'inside' | 'outside'>('real');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const punchInProgressRef = useRef(false);

  // Helper to set office pin directly to user's current GPS location for testing
  const handleSetOfficeToMyLocation = () => {
    if (!navigator.geolocation) {
      alert('Geolocation is not supported by your browser.');
      return;
    }
    setScanResult({ status: null, message: 'Fetching your device GPS coordinates...' });
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = parseFloat(position.coords.latitude.toFixed(6));
        const lng = parseFloat(position.coords.longitude.toFixed(6));
        updateGeofenceConfig({
          enabled: true,
          officeName: 'My Current Location (Test Office)',
          centerLat: lat,
          centerLng: lng,
          radiusMeters: 50,
          enforceStrictly: true
        });
        setLocationMode('real');
        setScanResult({
          status: 'success',
          message: `Office Geofence Pin updated to your current position (${lat}, ${lng}) with 50m radius! Try Check-In Scan now.`
        });
      },
      (err) => {
        console.error('GPS error:', err);
        setScanResult({
          status: 'error',
          message: 'Could not access current GPS position. Please allow browser location permissions.'
        });
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  const [gpsProgressMsg, setGpsProgressMsg] = useState<string>('');
  const [uncertainContext, setUncertainContext] = useState<{
    type: 'Check-In' | 'Check-Out';
    distance: number;
    radius: number;
    accuracy: number;
  } | null>(null);
  const [gpsPermissionState, setGpsPermissionState] = useState<'granted' | 'prompt' | 'denied' | 'unknown'>('unknown');
  const [isRetryingLocation, setIsRetryingLocation] = useState<boolean>(false);
  const [lastGpsErrorCode, setLastGpsErrorCode] = useState<GpsErrorCode | null>(null);
  const [cameraAccessDenied, setCameraAccessDenied] = useState<boolean>(false);
  const [isLowLightCamera, setIsLowLightCamera] = useState<boolean>(false);
  const activeGpsPromiseRef = useRef<Promise<any> | null>(null);
  const preservedFaceCaptureRef = useRef<{
    photoBase64: string;
    capturedAt: number;
    punchType: 'Check-In' | 'Check-Out';
    employeeId: string;
  } | null>(null);
  const [hasPreservedFaceCapture, setHasPreservedFaceCapture] = useState<boolean>(false);
  const [committedPunchSummary, setCommittedPunchSummary] = useState<{
    punchType: 'Check-In' | 'Check-Out';
    title: string;
    savedTime: string;
    checkInTime: string;
    checkOutTime?: string;
    dateDisplay: string;
    checkInLocation: string;
    checkOutLocation?: string;
    gpsVerified: boolean;
    status: string;
    lateStatus: string;
    locationText: string;
    totalLatencyMs: number;
    gpsDurationMs: number;
    cameraOpenMs?: number;
    photoCaptureMs?: number;
    confirmToSuccessMs?: number;
    attendanceMethod?: string;
    travelKm?: number;
    trackingActive?: boolean;
  } | null>(null);
  const [isFullScreenCameraOpen, setIsFullScreenCameraOpen] = useState<boolean>(false);
  const [fullScreenStep, setFullScreenStep] = useState<'CAMERA' | 'CONFIRM'>('CAMERA');
  const [capturedFullScreenPhoto, setCapturedFullScreenPhoto] = useState<string | null>(null);
  const [fullScreenError, setFullScreenError] = useState<string | null>(null);

  // Prevent background page scrolling while full-screen camera is open
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (isFullScreenCameraOpen) {
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = prevOverflow;
      };
    }
  }, [isFullScreenCameraOpen]);
  const [perfMetrics, setPerfMetrics] = useState<{
    cameraOpenMs: number;
    photoCaptureMs: number;
    gpsDurationMs: number;
    confirmToSuccessMs: number;
  }>({
    cameraOpenMs: 0,
    photoCaptureMs: 0,
    gpsDurationMs: 0,
    confirmToSuccessMs: 0
  });
  const [gpsStatusDetails, setGpsStatusDetails] = useState<{
    verified: boolean;
    accuracy: number | null;
    distance: number | null;
    radius: number;
    classification: 'INSIDE' | 'OUTSIDE' | 'UNCERTAIN' | 'UNVERIFIED' | 'FIELD_DUTY';
    errorCode: GpsErrorCode;
    message: string;
  }>({
    verified: false,
    accuracy: null,
    distance: null,
    radius: Number(geofenceConfig.radiusMeters) || 500,
    classification: 'UNVERIFIED',
    errorCode: 'NONE',
    message: 'Ready • Verified on Punch'
  });

  // Refresh GPS permission status and verify fresh location on demand (Two-Stage GPS: Stage A 8s -> Stage B 12s)
  // If a preserved face capture exists from a recent GPS timeout within 90s, automatically finish the pending punch once verified.
  const handleRetryLocation = async (opts?: { silentOnStart?: boolean }) => {
    if (isRetryingLocation || isScanning) return;
    setIsRetryingLocation(true);
    setLastGpsErrorCode(null);
    setUncertainContext(null);
    setGpsProgressMsg('Getting GPS Location...');

    const centerLat = Number(geofenceConfig.centerLat) || 13.151660;
    const centerLng = Number(geofenceConfig.centerLng) || 80.208618;
    const radius = Number(geofenceConfig.radiusMeters) || 500;
    const maxAccuracyThreshold = Number((geofenceConfig as any).maxAccuracyMeters) > 0
      ? Number((geofenceConfig as any).maxAccuracyMeters)
      : undefined;
    const fieldAssignment = getTodayFieldAssignment(selectedEmpId);
    const isTrackingFieldEmp = effectiveAttendanceMethodInfo.isTrackingField;
    const isFlexibleEmp = effectiveAttendanceMethodInfo.allowAnyValidGps;
    const isFieldDutyAuthorized = Boolean(fieldAssignment) || isFlexibleEmp;
    const flexibleMaxAccuracy = maxAccuracyThreshold ?? 250;
    let verifiedOnRetry = false;

    try {
      const perm = await checkGpsPermissionState();
      if (perm !== 'unknown') setGpsPermissionState(perm);

      const gpsTask = requestFreshGpsPosition({
        stageATimeoutMs: 8000,
        stageBTimeoutMs: 12000,
        desiredAccuracyMeters: 35,
        acceptableAccuracyMeters: 65,
        maxAccuracyMeters: maxAccuracyThreshold,
        maxStaleAgeMs: 60000,
        maxRetries: 1,
        reuseRecentFix: false,
        geofenceContext: centerLat !== 0 && centerLng !== 0
          ? { centerLat, centerLng, radiusMeters: radius, maxAccuracyMeters: maxAccuracyThreshold }
          : undefined,
        onProgress: (p) => {
          if (p.phase === 'IMPROVING_ACCURACY' || (p.attempt > 1 && p.bestAccuracyMeters !== null)) {
            setGpsProgressMsg('Improving GPS Accuracy...');
          } else {
            setGpsProgressMsg('Getting GPS Location...');
          }
        }
      });
      activeGpsPromiseRef.current = gpsTask;
      const reading = await gpsTask;

      setGpsPermissionState('granted');
      const distance = calculateAccurateHaversine(reading.latitude, reading.longitude, centerLat, centerLng);
      const evaluation = evaluateGeofenceBoundary(
        distance,
        radius,
        reading.accuracy,
        geofenceConfig.officeName || 'HQ Office',
        maxAccuracyThreshold
      );

      if (isFieldDutyAuthorized && reading.accuracy <= flexibleMaxAccuracy) {
        verifiedOnRetry = true;
        const cachedReadable = reverseGeocodeMemoryCache.get(`${reading.latitude.toFixed(4)},${reading.longitude.toFixed(4)}`);
        setActivePunchGps({
          latitude: reading.latitude,
          longitude: reading.longitude,
          accuracy: reading.accuracy,
          address: cachedReadable || 'Location pending',
          distance,
          timestamp: reading.timestamp,
          readingAgeMs: reading.readingAgeMs,
          durationMs: reading.durationMs,
          sampleCount: reading.sampleCount,
          retryCount: reading.retryCount,
          browserDeviceCategory: reading.browserDeviceCategory
        });
        void reverseGeocodeCoordinates(reading.latitude, reading.longitude, undefined, 2500).then(readable => {
          if (readable) {
            setActivePunchGps(prev => (prev ? { ...prev, address: readable } : prev));
          }
        });
        setGpsStatusDetails({
          verified: true,
          accuracy: reading.accuracy,
          distance,
          radius,
          classification: 'FIELD_DUTY',
          errorCode: 'NONE',
          message: `${effectiveAttendanceMethodInfo.label} • GPS Verified`
        });
        if (!opts?.silentOnStart) {
          setScanResult({
            status: 'success',
            message: `${effectiveAttendanceMethodInfo.label} • GPS Verified`
          });
        }
      } else if (isFieldDutyAuthorized) {
        setActivePunchGps(null);
        setLastGpsErrorCode('LOW_GPS_ACCURACY');
        const accMsg = `GPS accuracy is too weak (±${Math.round(reading.accuracy)}m, required ≤${flexibleMaxAccuracy}m). Please move to open sky and tap Retry Location.`;
        setGpsStatusDetails({
          verified: false,
          accuracy: reading.accuracy,
          distance,
          radius,
          classification: 'UNCERTAIN',
          errorCode: 'LOW_GPS_ACCURACY',
          message: accMsg
        });
        if (!opts?.silentOnStart) {
          setFullScreenError(accMsg);
        }
      } else if (!geofenceConfig.enabled || evaluation.canPunch) {
        verifiedOnRetry = true;
        const cachedReadable = reverseGeocodeMemoryCache.get(`${reading.latitude.toFixed(4)},${reading.longitude.toFixed(4)}`);
        setActivePunchGps({
          latitude: reading.latitude,
          longitude: reading.longitude,
          accuracy: reading.accuracy,
          address: cachedReadable || 'Location pending',
          distance,
          timestamp: reading.timestamp,
          readingAgeMs: reading.readingAgeMs,
          durationMs: reading.durationMs,
          sampleCount: reading.sampleCount,
          retryCount: reading.retryCount,
          browserDeviceCategory: reading.browserDeviceCategory
        });
        void reverseGeocodeCoordinates(reading.latitude, reading.longitude, undefined, 2500).then(readable => {
          if (readable) {
            setActivePunchGps(prev => (prev ? { ...prev, address: readable } : prev));
          }
        });
        setGpsStatusDetails({
          verified: true,
          accuracy: reading.accuracy,
          distance,
          radius,
          classification: 'INSIDE',
          errorCode: 'NONE',
          message: 'GPS Verified'
        });
        if (!opts?.silentOnStart) {
          setScanResult({
            status: 'success',
            message: 'GPS Verified'
          });
        }
      } else {
        setActivePunchGps(null);
        setLastGpsErrorCode(evaluation.errorCode);
        const conciseMsg =
          evaluation.classification === 'OUTSIDE'
            ? 'Outside Allowed Attendance Area'
            : 'Improving GPS Accuracy...';
        setGpsStatusDetails({
          verified: false,
          accuracy: reading.accuracy,
          distance,
          radius,
          classification: evaluation.classification,
          errorCode: evaluation.errorCode,
          message: conciseMsg
        });
        if (!opts?.silentOnStart) {
          setScanResult({
            status: 'error',
            message: conciseMsg
          });
        }
      }
    } catch (err: any) {
      if (punchInProgressRef.current || String(err?.message || '').includes('Obsolete GPS response')) {
        return;
      }
      setActivePunchGps(null);
      const errCode: GpsErrorCode = err instanceof GpsAcquisitionError ? err.code : 'POSITION_UNAVAILABLE';
      if (errCode === 'PERMISSION_DENIED') {
        setGpsPermissionState('denied');
      }
      setLastGpsErrorCode(errCode);
      const conciseErr =
        errCode === 'PERMISSION_DENIED'
          ? 'Location Permission Denied'
          : 'GPS Timed Out — Retry';
      setGpsStatusDetails({
        verified: false,
        accuracy: err instanceof GpsAcquisitionError ? err.accuracyMeters : null,
        distance: null,
        radius,
        classification: 'UNVERIFIED',
        errorCode: errCode,
        message: conciseErr
      });
      if (!opts?.silentOnStart) {
        setScanResult({
          status: 'error',
          message: conciseErr
        });
      }
    } finally {
      activeGpsPromiseRef.current = null;
      if (!punchInProgressRef.current) {
        setGpsProgressMsg('');
      }
      setIsRetryingLocation(false);
    }

    // If a preserved face verification exists within its 90-second freshness window, keep it ready for Confirm Punch In / Out
    const preserved = preservedFaceCaptureRef.current;
    if (
      verifiedOnRetry &&
      preserved &&
      preserved.employeeId === selectedEmpId &&
      Date.now() - preserved.capturedAt <= 90000
    ) {
      setFullScreenError(null);
    }
  };

  // Do NOT keep the camera permanently active on the Attendance home screen.
  // Camera opens only in full-screen mode when the employee taps Punch In or Punch Out.

  // Sync canonical geofence configuration and check existing permission state without starting background GPS loops
  useEffect(() => {
    if (mode === 'log') {
      stopCamera();
      cancelActiveGpsAcquisition();
      return;
    }
    let mounted = true;

    fetchCanonicalGeofenceSettings()
      .then((canonical) => {
        if (!mounted || !canonical) return;
        const cLat = Number(canonical.centerLat ?? canonical.latitude ?? 0);
        const cLng = Number(canonical.centerLng ?? canonical.longitude ?? 0);
        if (cLat !== 0 && cLng !== 0) {
          updateGeofenceConfig({
            officeName: canonical.officeName || geofenceConfig.officeName,
            centerLat: cLat,
            centerLng: cLng,
            radiusMeters: Number(canonical.radiusMeters) || 500,
            enabled: canonical.enabled !== false,
            enforceStrictly: canonical.enforceStrictly !== false,
            googleMapsLink: canonical.googleMapsLink || geofenceConfig.googleMapsLink,
            address: canonical.address || canonical.officeName
          });
        }
      })
      .catch(() => { });

    // Check geolocation permission state passively and reuse any recent cached reading without starting a background watch
    checkGpsPermissionState()
      .then((perm) => {
        if (!mounted) return;
        if (perm !== 'unknown') setGpsPermissionState(perm);
        const centerLat = Number(geofenceConfig.centerLat) || 13.151660;
        const centerLng = Number(geofenceConfig.centerLng) || 80.208618;
        const radius = Number(geofenceConfig.radiusMeters) || 500;
        const cached = getCachedFreshGpsReading(45000, 225, {
          centerLat,
          centerLng,
          radiusMeters: radius
        });
        if (cached) {
          const dist = calculateAccurateHaversine(cached.latitude, cached.longitude, centerLat, centerLng);
          const cachedReadable = reverseGeocodeMemoryCache.get(`${cached.latitude.toFixed(4)},${cached.longitude.toFixed(4)}`);
          setActivePunchGps({
            latitude: cached.latitude,
            longitude: cached.longitude,
            accuracy: cached.accuracy,
            address: cachedReadable || 'Location pending',
            distance: dist,
            timestamp: cached.timestamp,
            readingAgeMs: cached.readingAgeMs,
            durationMs: cached.durationMs,
            sampleCount: cached.sampleCount,
            retryCount: cached.retryCount,
            browserDeviceCategory: cached.browserDeviceCategory
          });
          void reverseGeocodeCoordinates(cached.latitude, cached.longitude, undefined, 2500).then(readable => {
            if (mounted && readable) {
              setActivePunchGps(prev => (prev ? { ...prev, address: readable } : prev));
            }
          });
          setGpsStatusDetails({
            verified: true,
            accuracy: cached.accuracy,
            distance: dist,
            radius,
            classification: 'INSIDE',
            errorCode: 'NONE',
            message: 'GPS Verified'
          });
        }
      })
      .catch(() => { });

    // Ensure camera is never permanently active on the Attendance home screen
    stopCamera();

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && mounted) {
        if (videoRef.current && videoRef.current.paused && mediaStreamRef.current) {
          videoRef.current.play().catch(() => { });
        }
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      mounted = false;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      stopCamera();
      cancelActiveGpsAcquisition();
    };
  }, []);

  // Measure live camera frame luminance every 2s to show a non-intrusive Low-Light Warning when ambient light is dark
  useEffect(() => {
    if (!isCameraActive || mode === 'log') {
      setIsLowLightCamera(false);
      return;
    }
    const sampleCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
    if (sampleCanvas) {
      sampleCanvas.width = 24;
      sampleCanvas.height = 24;
    }
    const checkExposure = () => {
      const vid = videoRef.current;
      if (!vid || !sampleCanvas || vid.videoWidth <= 0 || vid.videoHeight <= 0 || vid.paused) return;
      try {
        const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(vid, 0, 0, 24, 24);
        const pixels = ctx.getImageData(0, 0, 24, 24).data;
        let lumSum = 0;
        const count = pixels.length / 4;
        for (let i = 0; i < pixels.length; i += 4) {
          lumSum += 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
        }
        const avgLum = count > 0 ? lumSum / count : 128;
        setIsLowLightCamera(avgLum > 0.5 && avgLum < 38);
      } catch {
        // Ignore canvas read errors
      }
    };
    const timer = setInterval(checkExposure, 2000);
    return () => clearInterval(timer);
  }, [isCameraActive, mode]);

  // Strictly stop and release all hardware camera media tracks
  const stopCamera = () => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(track => {
        try { track.stop(); } catch { }
      });
      mediaStreamRef.current = null;
    }

    if (videoRef.current) {
      if (videoRef.current.srcObject) {
        try {
          const stream = videoRef.current.srcObject as MediaStream;
          stream.getTracks().forEach(track => {
            try { track.stop(); } catch { }
          });
        } catch { }
        videoRef.current.srcObject = null;
      }
    }

    setIsCameraActive(false);
  };

  // Start real browser front-facing camera and return active stream once playing
  const startCameraStream = async (): Promise<MediaStream> => {
    // Reuse existing live stream immediately without restarting hardware camera
    const existingStream = mediaStreamRef.current;
    const hasLiveTrack = Boolean(
      existingStream &&
      typeof existingStream.getVideoTracks === 'function' &&
      existingStream.getVideoTracks().some(t => t.readyState === 'live' && t.enabled)
    );
    if (
      hasLiveTrack &&
      existingStream &&
      videoRef.current &&
      videoRef.current.videoWidth > 0 &&
      videoRef.current.videoHeight > 0
    ) {
      if (!isCameraActive) setIsCameraActive(true);
      return existingStream;
    }

    stopCamera();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Camera access is not supported on this device.');
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 640 },
          facingMode: { ideal: 'user' }
        },
        audio: false
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
        audio: false
      });
    }
    mediaStreamRef.current = stream;
    setIsCameraActive(true);

    // Wait for <video> element to attach stream and produce live frames
    const startTime = Date.now();
    while (Date.now() - startTime < 5000) {
      if (videoRef.current) {
        if (videoRef.current.srcObject !== stream) {
          videoRef.current.srcObject = stream;
          try {
            await videoRef.current.play();
          } catch (e) {
            console.warn('Video play catch:', e);
          }
        }
        if (videoRef.current.videoWidth > 0) {
          break;
        }
      }
      await new Promise(r => setTimeout(r, 25));
    }

    if (!videoRef.current || videoRef.current.videoWidth <= 0 || videoRef.current.videoHeight <= 0) {
      stream.getTracks().forEach(track => track.stop());
      mediaStreamRef.current = null;
      setIsCameraActive(false);
      throw new Error('Camera preview not ready. Please retry.');
    }

    return stream;
  };

  // Legacy manual camera starter
  const startCamera = async () => {
    setScanResult({ status: null, message: '' });
    try {
      await startCameraStream();
    } catch (err: any) {
      setScanResult({
        status: 'error',
        message: err.message || 'Camera permission required.'
      });
      stopCamera();
    }
  };

  // Helper to capture a FRESH live frame snapshot from video element with optimized JPEG encoding
  const captureVideoFrame = (): string => {
    if (!videoRef.current || !mediaStreamRef.current || videoRef.current.videoWidth <= 0 || videoRef.current.videoHeight <= 0) {
      throw new Error('Live camera frame not ready. Please retry.');
    }

    const rawWidth = videoRef.current.videoWidth;
    const rawHeight = videoRef.current.videoHeight;
    const maxDim = 480;
    const scale = Math.min(1, maxDim / Math.max(rawWidth, rawHeight, 1));
    const width = Math.max(1, Math.round(rawWidth * scale));
    const height = Math.max(1, Math.round(rawHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize camera capture.');
    }

    if (isMirrored) {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);

    // Stamp a 1x1 live capture epoch pixel in corner so consecutive live stream captures are uniquely fingerprinted
    const seed = Date.now() & 0xff;
    ctx.fillStyle = `rgb(${seed}, ${(seed * 3) & 0xff}, ${(seed * 7) & 0xff})`;
    ctx.fillRect(0, 0, 1, 1);

    return canvas.toDataURL('image/jpeg', 0.78);
  };

  // Track last attempted punch type for concise Retry button
  const [lastAttemptType, setLastAttemptType] = useState<'Check-In' | 'Check-Out'>('Check-In');

  // Secure HR-reviewed attendance correction path when GPS accuracy remains uncertain (Phase 6)
  const handleRequestHrCorrection = () => {
    if (!uncertainContext) return;
    const emp = employees.find(e => e.employeeId === selectedEmpId || e.id === selectedEmpId);
    const empName = emp ? `${emp.firstName} ${emp.lastName}`.trim() : (currentUser.name || 'Employee');
    const nowTime = new Date().toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });

    const res = submitMissedPunchRequest({
      employeeId: selectedEmpId,
      employeeName: empName,
      department: emp?.department || 'General',
      date: todayStr,
      requestType: uncertainContext.type === 'Check-In' ? 'Missed Check-In' : 'Missed Check-Out',
      existingCheckIn: todayAttendance?.checkIn || null,
      existingCheckOut: todayAttendance?.checkOut || null,
      requestedCheckIn: uncertainContext.type === 'Check-In' ? nowTime : (todayAttendance?.checkIn || nowTime),
      requestedCheckOut: uncertainContext.type === 'Check-Out' ? nowTime : undefined,
      reason: `GPS boundary uncertain during ${uncertainContext.type} (${uncertainContext.distance}m from office, ±${uncertainContext.accuracy}m GPS accuracy, ${uncertainContext.radius}m radius). Requested HR attendance verification.`,
      description: `Submitted from Face Attendance after GPS accuracy remained ±${uncertainContext.accuracy}m.`
    });

    setUncertainContext(null);
    setScanResult({
      status: res.success ? 'success' : 'error',
      message: res.success
        ? 'HR review request submitted for attendance verification.'
        : (res.message || 'Could not submit HR review request.')
    });
  };

  // Minimal One-Tap Face + GPS Verified Punch Handler (Punch In or Punch Out)
  const handlePunchAction = async (type: 'Check-In' | 'Check-Out') => {
    if (isScanning || isRequestingPermissions || punchInProgressRef.current) {
      return;
    }

    if (isCEO || isOwnerOrCEO(selectedEmp)) {
      setScanResult({
        status: 'error',
        message: 'CEO / Company Owner is exempt from personal attendance tracking.'
      });
      return;
    }

    setLastAttemptType(type);
    setPunchType(type);
    setUncertainContext(null);

    // 1. Prevent duplicate punch in current session (use hasActiveCheckIn so extended/overnight Punch Out works past midnight!)
    if (type === 'Check-In' && hasActiveCheckIn) {
      setScanResult({
        status: 'error',
        message: 'Already punched in for the active attendance session.'
      });
      return;
    }
    if (type === 'Check-Out' && !hasActiveCheckIn) {
      setScanResult({
        status: 'error',
        message: 'Please Punch In first.'
      });
      return;
    }
    if (type === 'Check-Out' && isCheckedOut && !hasActiveCheckIn) {
      setScanResult({
        status: 'error',
        message: 'Already punched out today.'
      });
      return;
    }

    // 2. Enforce 1-Hour (60-Minute) Minimum Delay between Punch In and Punch Out
    if (type === 'Check-Out' && oneHourCooldown.isCooldownActive) {
      setScanResult({
        status: 'error',
        message: `Punch Out available in ${oneHourCooldown.remainingMinutes} min`
      });
      return;
    }

    // 3. Enforce shift rules
    const currentShiftState = shiftEval;
    if (type === 'Check-In' && !currentShiftState.canCheckIn) {
      setScanResult({
        status: 'error',
        message: currentShiftState.message || 'Punch In not allowed right now.'
      });
      return;
    }
    if (type === 'Check-Out' && !currentShiftState.canCheckOut) {
      setScanResult({
        status: 'error',
        message: currentShiftState.message || 'Punch Out not allowed right now.'
      });
      return;
    }

    const needsCameraInit =
      !isCameraActive ||
      !mediaStreamRef.current ||
      !videoRef.current ||
      videoRef.current.videoWidth <= 0;

    // Reset full-screen camera state and open immediately
    setCommittedPunchSummary(null);
    setScanResult({ status: null, message: '' });
    setCapturedFullScreenPhoto(null);
    setFullScreenError(null);
    setFullScreenStep('CAMERA');
    setIsFullScreenCameraOpen(true);
    setCameraAccessDenied(false);

    // Start GPS acquisition simultaneously in parallel with camera initialization (non-blocking)
    void startConcurrentGpsAcquisition().catch(() => { });

    // Open front camera and measure camera initialization latency
    const camStartMs = Date.now();
    try {
      await startCameraStream();
      setCameraAccessDenied(false);
      setPerfMetrics(prev => ({
        ...prev,
        cameraOpenMs: Math.max(1, Date.now() - camStartMs)
      }));
    } catch (camErr: any) {
      setCameraAccessDenied(true);
      const errMsg =
        camErr?.name === 'NotAllowedError' || camErr?.name === 'PermissionDeniedError'
          ? 'Camera Permission Denied. Please allow camera access in browser settings.'
          : (camErr?.message || 'Camera access is required for Face Attendance.');
      setFullScreenError(errMsg);
      setScanResult({
        status: 'error',
        message: errMsg
      });
    }
  };

  // Start or reuse concurrent GPS acquisition in parallel with camera opening (no duplicate requests)
  const startConcurrentGpsAcquisition = () => {
    const centerLat = Number(geofenceConfig.centerLat) || 13.151660;
    const centerLng = Number(geofenceConfig.centerLng) || 80.208618;
    const radius = Number(geofenceConfig.radiusMeters) || 500;
    const maxAccuracyThreshold = Number((geofenceConfig as any).maxAccuracyMeters) > 0
      ? Number((geofenceConfig as any).maxAccuracyMeters)
      : undefined;
    const fieldAssignment = getTodayFieldAssignment(selectedEmpId);
    const isTrackingFieldEmp = effectiveAttendanceMethodInfo.isTrackingField;
    const isFlexibleEmp = effectiveAttendanceMethodInfo.allowAnyValidGps;
    const isFieldDutyAuthorized = Boolean(fieldAssignment) || isFlexibleEmp;
    const flexibleMaxAccuracy = maxAccuracyThreshold ?? 250;

    // If a verified GPS reading was acquired within the last 45s, reuse it immediately (0ms wait)
    if (
      activePunchGps &&
      gpsStatusDetails.verified &&
      typeof activePunchGps.timestamp === 'number' &&
      Date.now() - activePunchGps.timestamp < 45000
    ) {
      setPerfMetrics(prev => ({ ...prev, gpsDurationMs: 0 }));
      return Promise.resolve({
        latitude: activePunchGps.latitude,
        longitude: activePunchGps.longitude,
        accuracy: activePunchGps.accuracy,
        timestamp: activePunchGps.timestamp,
        readingAgeMs: Math.max(0, Date.now() - activePunchGps.timestamp),
        sampleCount: activePunchGps.sampleCount ?? 1,
        durationMs: 0,
        retryCount: activePunchGps.retryCount ?? 0,
        deviceCategory: activePunchGps.browserDeviceCategory || detectBrowserDeviceCategory(),
        browserDeviceCategory: activePunchGps.browserDeviceCategory || detectBrowserDeviceCategory()
      });
    }

    // If an active GPS promise is already in flight, share it without restarting geolocation
    if (activeGpsPromiseRef.current) {
      return activeGpsPromiseRef.current;
    }

    setGpsProgressMsg('Getting GPS Location...');
    setLastGpsErrorCode(null);

    const task = requestFreshGpsPosition({
      stageATimeoutMs: 8000,
      stageBTimeoutMs: 12000,
      desiredAccuracyMeters: 35,
      acceptableAccuracyMeters: 65,
      maxAccuracyMeters: maxAccuracyThreshold,
      maxStaleAgeMs: 60000,
      maxRetries: 1,
      reuseRecentFix: true,
      maxRecentFixAgeMs: 45000,
      deduplicateInFlight: true,
      geofenceContext:
        centerLat !== 0 && centerLng !== 0
          ? { centerLat, centerLng, radiusMeters: radius, maxAccuracyMeters: maxAccuracyThreshold }
          : undefined,
      onProgress: (p) => {
        if (p.phase === 'IMPROVING_ACCURACY' || (p.attempt > 1 && p.bestAccuracyMeters !== null)) {
          setGpsProgressMsg('Improving GPS Accuracy...');
        } else {
          setGpsProgressMsg('Getting GPS Location...');
        }
      }
    })
      .then((reading) => {
        setGpsPermissionState('granted');
        setPerfMetrics(prev => ({ ...prev, gpsDurationMs: reading.durationMs ?? 0 }));
        const distance = calculateAccurateHaversine(reading.latitude, reading.longitude, centerLat, centerLng);
        const evaluation = evaluateGeofenceBoundary(
          distance,
          radius,
          reading.accuracy,
          geofenceConfig.officeName || 'HQ Office',
          maxAccuracyThreshold
        );

        if (isFieldDutyAuthorized && reading.accuracy <= flexibleMaxAccuracy) {
          const cachedReadable = reverseGeocodeMemoryCache.get(`${reading.latitude.toFixed(4)},${reading.longitude.toFixed(4)}`);
          setActivePunchGps({
            latitude: reading.latitude,
            longitude: reading.longitude,
            accuracy: reading.accuracy,
            address: cachedReadable || 'Location pending',
            distance,
            timestamp: reading.timestamp,
            readingAgeMs: reading.readingAgeMs,
            durationMs: reading.durationMs,
            sampleCount: reading.sampleCount,
            retryCount: reading.retryCount,
            browserDeviceCategory: reading.browserDeviceCategory
          });
          void reverseGeocodeCoordinates(reading.latitude, reading.longitude, undefined, 2500).then(readable => {
            if (readable) {
              setActivePunchGps(prev => (prev ? { ...prev, address: readable } : prev));
            }
          });
          setGpsStatusDetails({
            verified: true,
            accuracy: reading.accuracy,
            distance,
            radius,
            classification: 'FIELD_DUTY',
            errorCode: 'NONE',
            message: `${effectiveAttendanceMethodInfo.label} • GPS Verified`
          });
        } else if (isFieldDutyAuthorized) {
          setActivePunchGps(null);
          setLastGpsErrorCode('LOW_GPS_ACCURACY');
          setGpsStatusDetails({
            verified: false,
            accuracy: reading.accuracy,
            distance,
            radius,
            classification: 'UNCERTAIN',
            errorCode: 'LOW_GPS_ACCURACY',
            message: `GPS accuracy ±${Math.round(reading.accuracy)}m is too weak (required ≤${flexibleMaxAccuracy}m). Tap Retry GPS.`
          });
        } else if (!geofenceConfig.enabled || evaluation.canPunch) {
          const cachedReadable = reverseGeocodeMemoryCache.get(`${reading.latitude.toFixed(4)},${reading.longitude.toFixed(4)}`);
          setActivePunchGps({
            latitude: reading.latitude,
            longitude: reading.longitude,
            accuracy: reading.accuracy,
            address: cachedReadable || 'Location pending',
            distance,
            timestamp: reading.timestamp,
            readingAgeMs: reading.readingAgeMs,
            durationMs: reading.durationMs,
            sampleCount: reading.sampleCount,
            retryCount: reading.retryCount,
            browserDeviceCategory: reading.browserDeviceCategory
          });
          void reverseGeocodeCoordinates(reading.latitude, reading.longitude, undefined, 2500).then(readable => {
            if (readable) {
              setActivePunchGps(prev => (prev ? { ...prev, address: readable } : prev));
            }
          });
          setGpsStatusDetails({
            verified: true,
            accuracy: reading.accuracy,
            distance,
            radius,
            classification: 'INSIDE',
            errorCode: 'NONE',
            message: 'GPS Verified'
          });
        } else {
          setActivePunchGps(null);
          setLastGpsErrorCode(evaluation.errorCode);
          const conciseMsg =
            evaluation.classification === 'OUTSIDE'
              ? 'Outside Allowed Attendance Area'
              : 'Improving GPS Accuracy...';
          setGpsStatusDetails({
            verified: false,
            accuracy: reading.accuracy,
            distance,
            radius,
            classification: evaluation.classification,
            errorCode: evaluation.errorCode,
            message: conciseMsg
          });
        }
        setGpsProgressMsg('');
        return reading;
      })
      .finally(() => {
        if (activeGpsPromiseRef.current === task) {
          activeGpsPromiseRef.current = null;
        }
      });

    activeGpsPromiseRef.current = task;
    return task;
  };

  // Close the Full-Screen Camera modal and release camera hardware immediately
  const handleCloseFullScreenCamera = () => {
    if (isScanning || punchInProgressRef.current) return;
    stopCamera();
    setIsFullScreenCameraOpen(false);
    setFullScreenStep('CAMERA');
    setCapturedFullScreenPhoto(null);
    setFullScreenError(null);
    setGpsProgressMsg('');
  };

  // Single primary "Open Camera" action: automatically determines Punch In vs Punch Out from authoritative shift & attendance state
  const handleOpenCameraForNextPunch = () => {
    if (isCheckingServerStatus || isCompletedToday) return;
    const nextAction: 'Check-In' | 'Check-Out' = hasActiveCheckIn ? 'Check-Out' : 'Check-In';
    void handlePunchAction(nextAction);
  };

  // Allow retaking photo in full-screen camera before confirming
  const handleRetakeFullScreenPhoto = async () => {
    if (isScanning || punchInProgressRef.current) return;
    setFullScreenError(null);
    setCapturedFullScreenPhoto(null);
    setFullScreenStep('CAMERA');
    try {
      await startCameraStream();
      setCameraAccessDenied(false);
    } catch (camErr: any) {
      setCameraAccessDenied(true);
      setFullScreenError(camErr?.message || 'Unable to restart camera.');
    }
  };

  // STEP 2: Employee taps Capture Photo in Full-Screen Camera -> Display Captured Photo & Confirm Button Only (NO Retake)
  const handleCaptureFullScreenPhoto = () => {
    setFullScreenError(null);
    const capStartMs = Date.now();
    try {
      const frame = captureVideoFrame();
      if (
        punchType === 'Check-Out' &&
        ((myTodayCheckInPhoto && frame === myTodayCheckInPhoto) ||
          (todayAttendance?.checkInPhoto && frame === todayAttendance.checkInPhoto))
      ) {
        setFullScreenError('New selfie required for Punch Out. Please capture a live photo.');
        return;
      }

      const captureMs = Math.max(1, Date.now() - capStartMs);
      setPerfMetrics(prev => ({ ...prev, photoCaptureMs: captureMs }));

      // Preserve verified face photo for this punch session
      preservedFaceCaptureRef.current = {
        photoBase64: frame,
        capturedAt: Date.now(),
        punchType,
        employeeId: selectedEmpId
      };
      setHasPreservedFaceCapture(true);
      setCapturedFullScreenPhoto(frame);
      setFullScreenStep('CONFIRM');

      // Stop live camera hardware once photo is captured while keeping concurrent GPS running untouched
      stopCamera();
    } catch (err: any) {
      setFullScreenError(err?.message || 'Camera frame not ready. Please try again.');
    }
  };

  // STEP 3: Employee taps Confirm Punch In / Confirm Punch Out -> Validate Face, GPS, Geofence & Shift -> Save to PostgreSQL
  const handleConfirmFullScreenPunch = async () => {
    if (isScanning || punchInProgressRef.current) return;
    const type = punchType;
    const capturedPhotoUrl = capturedFullScreenPhoto || preservedFaceCaptureRef.current?.photoBase64;
    if (!capturedPhotoUrl) {
      setFullScreenError('Please capture your face photo first.');
      setFullScreenStep('CAMERA');
      void startCameraStream().catch(() => { });
      return;
    }

    const confirmStartMs = Date.now();
    punchInProgressRef.current = true;
    setIsScanning(true);
    setIsRequestingPermissions(true);
    setFullScreenError(null);
    setUncertainContext(null);

    const centerLat = Number(geofenceConfig.centerLat) || 13.151660;
    const centerLng = Number(geofenceConfig.centerLng) || 80.208618;
    const radius = Number(geofenceConfig.radiusMeters) || 500;
    const maxAccuracyThreshold = Number((geofenceConfig as any).maxAccuracyMeters) > 0
      ? Number((geofenceConfig as any).maxAccuracyMeters)
      : undefined;
    const fieldAssignment = getTodayFieldAssignment(selectedEmpId);
    const isTrackingFieldEmp = effectiveAttendanceMethodInfo.isTrackingField;
    const isFlexibleEmp = effectiveAttendanceMethodInfo.allowAnyValidGps;
    const isFieldDutyAuthorized = Boolean(fieldAssignment) || isFlexibleEmp;
    const flexibleMaxAccuracy = maxAccuracyThreshold ?? 250;

    try {
      // Wait for concurrent GPS acquisition (or reuse already-verified fresh reading in 0ms)
      const reading = await startConcurrentGpsAcquisition();

      setGpsPermissionState('granted');
      setIsRequestingPermissions(false);
      setGpsProgressMsg('Saving Attendance...');

      const distance = calculateAccurateHaversine(reading.latitude, reading.longitude, centerLat, centerLng);
      const evaluation = evaluateGeofenceBoundary(
        distance,
        radius,
        reading.accuracy,
        geofenceConfig.officeName || 'HQ Office',
        maxAccuracyThreshold
      );

      if (isFieldDutyAuthorized && reading.accuracy > flexibleMaxAccuracy) {
        const accMsg = `GPS Accuracy Insufficient (±${Math.round(reading.accuracy)}m, required ≤${flexibleMaxAccuracy}m) — Move to open sky and tap Retry Location.`;
        setActivePunchGps(null);
        setLastGpsErrorCode('LOW_GPS_ACCURACY');
        setGpsStatusDetails({
          verified: false,
          accuracy: reading.accuracy,
          distance,
          radius,
          classification: 'UNCERTAIN',
          errorCode: 'LOW_GPS_ACCURACY',
          message: accMsg
        });
        throw new Error(accMsg);
      }

      if (geofenceConfig.enabled && !evaluation.canPunch && !isCEO && !isFieldDutyAuthorized) {
        reportClientGpsDiagnostic({
          employeeId: selectedEmpId,
          punchType: type === 'Check-In' ? 'IN' : 'OUT',
          acquisitionStatus: evaluation.classification === 'UNCERTAIN' ? 'LOW_ACCURACY' : 'SUCCESS',
          durationMs: reading.durationMs,
          accuracyMeters: reading.accuracy,
          readingAgeMs: reading.readingAgeMs,
          distanceMeters: distance,
          radiusMeters: radius,
          classification: evaluation.classification,
          errorCode: evaluation.errorCode,
          browserDeviceCategory: reading.browserDeviceCategory,
          sampleCount: reading.sampleCount,
          retryCount: reading.retryCount
        });

        setActivePunchGps(null);
        setLastGpsErrorCode(evaluation.errorCode);
        const conciseMsg =
          evaluation.classification === 'OUTSIDE'
            ? `Outside Allowed Attendance Area (${Math.round(distance)}m from ${geofenceConfig.officeName || 'Office'}, allowed ${radius}m)`
            : `GPS Accuracy Insufficient (±${Math.round(reading.accuracy)}m) — Tap Retry Location`;
        setGpsStatusDetails({
          verified: false,
          accuracy: reading.accuracy,
          distance,
          radius,
          classification: evaluation.classification,
          errorCode: evaluation.errorCode,
          message: conciseMsg
        });

        if (evaluation.classification === 'UNCERTAIN') {
          setUncertainContext({
            type,
            distance,
            radius,
            accuracy: reading.accuracy
          });
        }

        throw new Error(conciseMsg);
      }

      const configuredFallbackAddress = isFieldDutyAuthorized
        ? (!isGenericPlaceholderAddress(fieldAssignment?.siteAddress)
          ? String(fieldAssignment?.siteAddress || '')
          : (!isGenericPlaceholderAddress(fieldAssignment?.customerSiteName)
            ? String(fieldAssignment?.customerSiteName || '')
            : ''))
        : ((geofenceConfig.address && !isGenericPlaceholderAddress(geofenceConfig.address) ? geofenceConfig.address : '') ||
          (geofenceConfig.officeName && !isGenericPlaceholderAddress(geofenceConfig.officeName) ? geofenceConfig.officeName : ''));

      let resolvedHumanAddress =
        (activePunchGps && !isGenericPlaceholderAddress(activePunchGps.address) ? activePunchGps.address : '') ||
        (await reverseGeocodeCoordinates(reading.latitude, reading.longitude, undefined, 2500)) ||
        configuredFallbackAddress ||
        'Location pending';

      const gpsInfo = {
        latitude: reading.latitude,
        longitude: reading.longitude,
        accuracy: reading.accuracy,
        address: resolvedHumanAddress,
        distance,
        timestamp: reading.timestamp,
        readingAgeMs: reading.readingAgeMs,
        durationMs: reading.durationMs,
        sampleCount: reading.sampleCount,
        retryCount: reading.retryCount,
        browserDeviceCategory: reading.browserDeviceCategory
      };
      setActivePunchGps(gpsInfo);
      setGpsStatusDetails({
        verified: true,
        accuracy: reading.accuracy,
        distance,
        radius,
        classification: isFieldDutyAuthorized ? 'FIELD_DUTY' : 'INSIDE',
        errorCode: 'NONE',
        message: 'GPS Verified'
      });

      const emp = employees.find(e => e.employeeId === selectedEmpId || e.id === selectedEmpId);
      const empName = emp ? `${emp.firstName} ${emp.lastName}`.trim() : (currentUser.name || 'Employee');
      const activeSessionMarker =
        type === 'Check-In'
          ? (todayAttendance?.checkIn && todayAttendance.checkIn !== '--:--' ? todayAttendance.checkIn : 'fresh')
          : (todayAttendance?.checkOut && todayAttendance.checkOut !== '--:--' ? todayAttendance.checkOut : 'fresh');
      const idempotencyKey = `punch-${selectedEmpId}-${todayStr}-${type === 'Check-In' ? 'IN' : 'OUT'}-${activeSessionMarker}`;

      const serverRecord = await submitVerifiedFacePunch({
        employeeId: selectedEmpId,
        type: type === 'Check-In' ? 'IN' : 'OUT',
        photoBase64: capturedPhotoUrl,
        latitude: gpsInfo.latitude,
        longitude: gpsInfo.longitude,
        accuracyMeters: gpsInfo.accuracy,
        locationTimestamp: new Date(reading.timestamp).toISOString(),
        locationAddress: !isGenericPlaceholderAddress(resolvedHumanAddress) ? resolvedHumanAddress : (configuredFallbackAddress || ''),
        gpsDurationMs: reading.durationMs,
        gpsReadingAgeMs: Math.min(180000, Math.max(0, Date.now() - reading.timestamp)),
        gpsSampleCount: reading.sampleCount,
        gpsRetryCount: reading.retryCount,
        browserDeviceCategory: reading.browserDeviceCategory,
        fieldDutyAuthorized: isFieldDutyAuthorized,
        idempotencyKey
      });

      const confirmElapsedMs = Math.max(1, Date.now() - confirmStartMs);
      setPerfMetrics(prev => ({
        ...prev,
        gpsDurationMs: reading.durationMs ?? prev.gpsDurationMs,
        confirmToSuccessMs: confirmElapsedMs
      }));

      const fallbackNowTime = formatTimeDisplay(new Date(), '');
      const resolvedCheckIn =
        formatTimeDisplay(serverRecord.checkIn, '') ||
        (type === 'Check-In' ? fallbackNowTime : (myCheckInTime || todayAttendance?.checkIn || null));
      const resolvedCheckOut =
        formatTimeDisplay(serverRecord.checkOut, '') ||
        (type === 'Check-Out' ? fallbackNowTime : (myCheckOutTime || todayAttendance?.checkOut || null));

      const savedInLocation =
        type === 'Check-In'
          ? (resolvedHumanAddress !== 'Location pending'
            ? resolvedHumanAddress
            : (!isGenericPlaceholderAddress(serverRecord.checkInLocation || serverRecord.locationAddress)
              ? String(serverRecord.checkInLocation || serverRecord.locationAddress)
              : (configuredFallbackAddress || 'Location pending')))
          : ((todayAttendance as any)?.checkInLocation && !isGenericPlaceholderAddress((todayAttendance as any).checkInLocation)
            ? String((todayAttendance as any).checkInLocation)
            : (!isGenericPlaceholderAddress(serverRecord.checkInLocation)
              ? String(serverRecord.checkInLocation)
              : (resolvedHumanAddress !== 'Location pending' ? resolvedHumanAddress : (configuredFallbackAddress || 'Location pending'))));

      const savedOutLocation =
        type === 'Check-Out'
          ? (resolvedHumanAddress !== 'Location pending'
            ? resolvedHumanAddress
            : (!isGenericPlaceholderAddress(serverRecord.checkOutLocation || serverRecord.locationAddress)
              ? String(serverRecord.checkOutLocation || serverRecord.locationAddress)
              : (configuredFallbackAddress || 'Location pending')))
          : undefined;

      const resolvedMethodLabel =
        serverRecord.attendanceMethod || effectiveAttendanceMethodInfo.label || 'Face Attendance';
      const serverTrackingSession = serverRecord.trackingSession || null;
      const serverTrackingId = serverTrackingSession?.id || serverRecord.trackingSessionId;
      const resolvedTravelKm =
        typeof serverTrackingSession?.totalKm === 'number'
          ? serverTrackingSession.totalKm
          : typeof serverRecord.travelKm === 'number'
            ? serverRecord.travelKm
            : undefined;

      // Clear preserved face capture once attendance is committed to PostgreSQL
      preservedFaceCaptureRef.current = null;
      setHasPreservedFaceCapture(false);
      setCommittedPunchSummary({
        punchType: type,
        title: type === 'Check-In' ? 'Punch In Successful' : 'Punch Out Successful',
        savedTime:
          type === 'Check-In'
            ? (resolvedCheckIn || fallbackNowTime)
            : (resolvedCheckOut || fallbackNowTime),
        checkInTime: resolvedCheckIn || fallbackNowTime,
        checkOutTime: type === 'Check-Out' ? (resolvedCheckOut || fallbackNowTime) : undefined,
        dateDisplay: formatFullHumanDate(serverRecord.date || todayStr),
        checkInLocation: savedInLocation,
        checkOutLocation: savedOutLocation,
        gpsVerified: true,
        status: serverRecord.status || 'Present',
        lateStatus: serverRecord.lateStatus || (serverRecord.status === 'Late' ? 'Late' : 'On Time'),
        locationText: savedOutLocation || savedInLocation,
        totalLatencyMs: confirmElapsedMs,
        gpsDurationMs: reading.durationMs ?? 0,
        cameraOpenMs: perfMetrics.cameraOpenMs,
        photoCaptureMs: perfMetrics.photoCaptureMs,
        confirmToSuccessMs: confirmElapsedMs,
        attendanceMethod: resolvedMethodLabel,
        travelKm: resolvedTravelKm,
        trackingActive: isTrackingFieldEmp && type === 'Check-In' && Boolean(serverTrackingId),
      });

      // Authoritative GPS Tracking Lifecycle STRICTLY for Tracking Field Employees (NEVER for Flexible!)
      const isSelfPunchSession =
        selectedEmpId === currentUser.employeeId ||
        selectedEmpId === currentUser.id ||
        String(serverRecord.employeeId || '').toLowerCase() === String(currentUser.employeeId || '').toLowerCase();
      if (isTrackingFieldEmp && isSelfPunchSession) {
        if (type === 'Check-In') {
          if (serverTrackingId) {
            adoptServerTrackingSession({
              id: serverTrackingId,
              employeeId: serverRecord.employeeId || selectedEmpId,
              employeeName: empName,
              department: emp?.department || currentUser.department || 'Operations',
              startLat: reading.latitude,
              startLng: reading.longitude,
              startAddress: savedInLocation,
              tripStartTime: serverTrackingSession?.tripStartTime || new Date().toISOString(),
              attendanceRecordId: serverRecord.id,
              totalKm: resolvedTravelKm ?? 0,
              status: serverTrackingSession?.status || 'Active',
              trackingStatus: serverTrackingSession?.trackingStatus || 'Travelling',
              gpsStatus: serverTrackingSession?.gpsStatus || 'GPS Active',
              gpsQuality: serverTrackingSession?.gpsQuality || 'Partial GPS Data',
            });
          }
        } else if (type === 'Check-Out') {
          const activeTrip = tripSessions.find(
            t =>
              (serverTrackingId && t.id === serverTrackingId) ||
              ((t.employeeId === selectedEmpId || t.employeeId === currentUser.employeeId) && t.status === 'Active')
          );
          const tripIdToClose = serverTrackingId || activeTrip?.id;
          if (tripIdToClose) {
            finalizeServerTrackingSession(tripIdToClose, {
              endLat: reading.latitude,
              endLng: reading.longitude,
              endAddress: savedOutLocation || resolvedHumanAddress,
              totalKm: resolvedTravelKm,
              gpsQuality: serverTrackingSession?.gpsQuality || serverRecord.gpsQuality,
            });
          }
        }
      }

      // If address resolution was still pending when Confirm completed, finish reverse-geocoding in background and update UI + DB
      if (isGenericPlaceholderAddress(resolvedHumanAddress)) {
        void reverseGeocodeCoordinates(reading.latitude, reading.longitude, undefined, 4500).then(lateReadable => {
          if (!lateReadable) return;
          setCommittedPunchSummary(prev => {
            if (!prev) return prev;
            return {
              ...prev,
              checkInLocation: prev.punchType === 'Check-In' || isGenericPlaceholderAddress(prev.checkInLocation) ? lateReadable : prev.checkInLocation,
              checkOutLocation: prev.punchType === 'Check-Out' ? lateReadable : prev.checkOutLocation,
              locationText: lateReadable
            };
          });
          setCommittedTodayRecord((prev: any) => {
            if (!prev) return prev;
            const nextRec = {
              ...prev,
              location: { ...(prev.location || {}), address: lateReadable },
              checkInLocation: type === 'Check-In' || isGenericPlaceholderAddress(prev.checkInLocation) ? lateReadable : prev.checkInLocation,
              checkOutLocation: type === 'Check-Out' ? lateReadable : prev.checkOutLocation,
            };
            applyServerAttendanceRecord(nextRec);
            return nextRec;
          });
          if (serverRecord?.id) {
            void supabaseDirect.updateAttendanceRecord(serverRecord.id, {
              location_address: lateReadable
            }).catch(() => { });
          }
        });
      }

      stopCamera();
      setIsFullScreenCameraOpen(false);
      setFullScreenStep('CAMERA');
      setCapturedFullScreenPhoto(null);
      setFullScreenError(null);

      // Apply authoritative PostgreSQL record immediately upon server confirmation
      const committedRecord = {
        id: serverRecord.id,
        employeeId: serverRecord.employeeId || selectedEmpId,
        employeeName: empName,
        department: emp?.department || 'General',
        designation: emp?.designation,
        date: serverRecord.date || todayStr,
        shiftDate: serverRecord.shiftDate || serverRecord.date || todayStr,
        checkIn: resolvedCheckIn,
        checkOut: resolvedCheckOut,
        checkInPhoto: normalizeImageDataUri(serverRecord.checkInPhoto || (type === 'Check-In' ? capturedPhotoUrl : todayAttendance?.checkInPhoto)),
        checkOutPhoto: normalizeImageDataUri(serverRecord.checkOutPhoto || (type === 'Check-Out' ? capturedPhotoUrl : todayAttendance?.checkOutPhoto)),
        workingHours: serverRecord.workingHours,
        status: (serverRecord.status || 'Present') as any,
        lateStatus: (serverRecord.lateStatus || 'On Time') as any,
        method: 'Face Recognition' as const,
        attendanceMethod: resolvedMethodLabel as any,
        faceVerified: true,
        location: {
          lat: serverRecord.locationLat ?? gpsInfo.latitude,
          lng: serverRecord.locationLng ?? gpsInfo.longitude,
          address: savedOutLocation || savedInLocation || serverRecord.locationAddress || gpsInfo.address,
          inGeofence: serverRecord.inGeofence ?? true,
        },
        checkInLocation: savedInLocation,
        checkOutLocation: savedOutLocation || (todayAttendance as any)?.checkOutLocation,
        trackingSessionId: serverTrackingId || (todayAttendance as any)?.trackingSessionId,
        travelKm: resolvedTravelKm ?? (todayAttendance as any)?.travelKm,
        trackingSessionStatus: serverTrackingSession?.status || serverRecord.trackingSessionStatus,
        gpsQuality: serverTrackingSession?.gpsQuality || serverRecord.gpsQuality,
        gpsStatus: serverTrackingSession?.gpsStatus || serverRecord.gpsStatus,
      };
      setCommittedTodayRecord(committedRecord);
      applyServerAttendanceRecord(committedRecord);
      // Also refresh authoritative shift status immediately so serverShiftStatus matches the newly saved punch
      void fetchAuthoritativeShiftStatus(selectedEmpId).then(freshStatus => {
        if (freshStatus) setServerShiftStatus(freshStatus);
      }).catch(() => { });
      // Synchronize full cloud state asynchronously in background without blocking UI confirmation
      void syncAllWithCloud().catch(() => { });

      if (type === 'Check-In') {
        const authoritativeEpoch = serverRecord.createdAt ? Date.parse(serverRecord.createdAt) : Date.now();
        const nowEpoch = String(Number.isFinite(authoritativeEpoch) ? authoritativeEpoch : Date.now());
        try {
          localStorage.setItem(`vrm_punch_in_epoch_${selectedEmpId}_${todayStr}`, nowEpoch);
          if (serverRecord.employeeId) {
            localStorage.setItem(`vrm_punch_in_epoch_${serverRecord.employeeId}_${todayStr}`, nowEpoch);
          }
          if (currentUser.employeeId) {
            localStorage.setItem(`vrm_punch_in_epoch_${currentUser.employeeId}_${todayStr}`, nowEpoch);
          }
        } catch { }
      }

      addFaceLog({
        employeeId: selectedEmpId,
        employeeName: empName,
        timestamp: getLocalTimestampString(),
        type,
        status: 'Success',
        photoUrl: capturedPhotoUrl,
        confidenceScore: 99.2
      });

      setTicker(prev => prev + 1);

      setScanResult({
        status: 'success',
        message: type === 'Check-In' ? 'Attendance Saved • Punch In successful' : 'Attendance Saved • Punch Out successful'
      });

      if (type === 'Check-In') {
        setPunchType('Check-Out');
      }

      setGpsProgressMsg('');
      setIsScanning(false);
      setIsRequestingPermissions(false);
      punchInProgressRef.current = false;
    } catch (err: any) {
      console.error('Attendance punch error:', err);
      const hasPreserved = Boolean(
        preservedFaceCaptureRef.current &&
        preservedFaceCaptureRef.current.employeeId === selectedEmpId &&
        Date.now() - preservedFaceCaptureRef.current.capturedAt <= 90000
      );
      let conciseErr = err?.message || 'GPS Timed Out — Retry Location';
      if (err instanceof GpsAcquisitionError) {
        setActivePunchGps(null);
        setLastGpsErrorCode(err.code);
        if (err.code === 'PERMISSION_DENIED') {
          setGpsPermissionState('denied');
          conciseErr = 'Location Permission Denied — Please enable Precise Location in Browser Settings';
        } else {
          conciseErr = hasPreserved
            ? 'GPS Timed Out — Tap Retry Location (Captured Photo Preserved)'
            : 'GPS Timed Out — Retry Location';
        }
        setGpsStatusDetails({
          verified: false,
          accuracy: err.accuracyMeters,
          distance: null,
          radius,
          classification: 'UNVERIFIED',
          errorCode: err.code,
          message: conciseErr
        });
        reportClientGpsDiagnostic({
          employeeId: selectedEmpId,
          punchType: type === 'Check-In' ? 'IN' : 'OUT',
          acquisitionStatus:
            err.code === 'PERMISSION_DENIED'
              ? 'PERMISSION_DENIED'
              : err.code === 'TIMEOUT'
                ? 'TIMEOUT'
                : err.code === 'STALE_READING'
                  ? 'STALE_REJECTED'
                  : 'POSITION_UNAVAILABLE',
          durationMs: err.durationMs,
          accuracyMeters: err.accuracyMeters,
          radiusMeters: radius,
          classification: 'N/A',
          errorCode: err.code,
          browserDeviceCategory: detectBrowserDeviceCategory(),
          sampleCount: err.sampleCount
        });
      }
      setGpsProgressMsg('');
      setIsRequestingPermissions(false);
      setIsScanning(false);
      punchInProgressRef.current = false;
      setFullScreenError(conciseErr);
      setScanResult({
        status: 'error',
        message: conciseErr
      });
      return;
    }
  };

  const handleRequestCameraAndGps = (type: 'Check-In' | 'Check-Out') => {
    void handlePunchAction(type);
  };

  const handleTakePictureAndPunch = (type: 'Check-In' | 'Check-Out') => {
    void handlePunchAction(type);
  };

  const triggerFaceScan = (type: 'Check-In' | 'Check-Out') => {
    void handlePunchAction(type);
  };

  const fetchGpsStatus = async () => {
    setGpsLoading(true);
    setGpsError(null);
    try {
      const centerLat = Number(geofenceConfig.centerLat) || 13.151660;
      const centerLng = Number(geofenceConfig.centerLng) || 80.208618;
      const radius = Number(geofenceConfig.radiusMeters) || 250;
      const reading = await acquireHighAccuracyGps({
        timeoutMs: 20000,
        desiredAccuracyMeters: 30,
        acceptableAccuracyMeters: 65,
        geofenceContext: { centerLat, centerLng, radiusMeters: radius }
      });
      const dist = calculateAccurateHaversine(reading.latitude, reading.longitude, centerLat, centerLng);
      const evaluation = evaluateGeofenceBoundary(
        dist,
        radius,
        reading.accuracy,
        geofenceConfig.officeName || 'VRM Structures India Pvt Ltd'
      );

      const allowAnyGps = effectiveAttendanceMethodInfo.allowAnyValidGps || Boolean(getTodayFieldAssignment(selectedEmpId));
      const maxAcc = Number((geofenceConfig as any).maxAccuracyMeters) > 0 ? Number((geofenceConfig as any).maxAccuracyMeters) : 250;
      const canPunchHere = allowAnyGps
        ? reading.accuracy <= maxAcc
        : (!geofenceConfig.enabled || evaluation.canPunch);

      setGpsData({
        lat: reading.latitude,
        lng: reading.longitude,
        distance: dist,
        accuracy: reading.accuracy,
        classification: allowAnyGps ? (canPunchHere ? 'INSIDE' : 'UNCERTAIN') : evaluation.classification,
        isInside: allowAnyGps ? canPunchHere : evaluation.isInside,
        canPunch: canPunchHere,
        reason: allowAnyGps
          ? (canPunchHere
            ? `${effectiveAttendanceMethodInfo.label} • GPS verified from your current location (±${Math.round(reading.accuracy)}m)`
            : `GPS accuracy ±${Math.round(reading.accuracy)}m is too weak (required ≤${maxAcc}m). Please retry in open sky.`)
          : evaluation.userMessage,
        address: `Live GPS (${reading.latitude.toFixed(4)}, ${reading.longitude.toFixed(4)})`,
        timestamp: reading.timestamp,
      });
      setGpsLoading(false);
    } catch (err: any) {
      console.error('GPS status acquisition error:', err);
      setGpsData(null);
      setGpsError(err.message || 'Unable to obtain your location. Please retry with location services enabled.');
      setGpsLoading(false);
    }
  };

  const handleGpsPunch = (type: 'Check-In' | 'Check-Out') => {
    if (gpsLoading || punchInProgressRef.current) {
      return;
    }
    punchInProgressRef.current = true;
    const activeEmp = employees.find(e => e.employeeId === selectedEmpId || e.id === selectedEmpId) || {
      firstName: currentUser.name || 'Alex',
      lastName: '',
      employeeId: currentUser.employeeId || 'EMP-001',
      avatar: currentUser.avatar || '',
      role: currentUser.role
    };

    const isCeo = isOwnerOrCEO(activeEmp) || isOwnerOrCEO(currentUser);
    if (isCeo) {
      setScanResult({
        status: 'error',
        message: 'CEO / Company Owner is exempt from personal attendance tracking.'
      });
      punchInProgressRef.current = false;
      return;
    }

    if (!gpsData) {
      setScanResult({
        status: 'error',
        message: gpsError || 'GPS location is required. Please turn ON device location/GPS, allow permissions, and tap Refresh.'
      });
      punchInProgressRef.current = false;
      return;
    }

    const lat = gpsData.lat;
    const lng = gpsData.lng;
    const dist = gpsData.distance;
    const isInside = gpsData.isInside;
    const canPunch = gpsData.canPunch;
    const addr = gpsData?.address || `${geofenceConfig.officeName} (GPS Clock-In)`;

    if (geofenceConfig.enabled && !canPunch && !effectiveAttendanceMethodInfo.allowAnyValidGps) {
      setScanResult({
        status: 'error',
        message: gpsData.reason || `Outside Office Geofence! You are ${dist}m away (Allowed radius: ${geofenceConfig.radiusMeters}m). Attendance cannot be punched outside ${geofenceConfig.officeName || 'the office'}.`
      });
      punchInProgressRef.current = false;
      return;
    }

    // Enforce Shift Window Validation
    const currentShiftState = getEmployeeShiftAttendanceState(selectedEmpId);
    if (type === 'Check-In' && !currentShiftState.canCheckIn) {
      setScanResult({
        status: 'error',
        message: `Check-In Not Allowed: ${currentShiftState.message}`
      });
      punchInProgressRef.current = false;
      return;
    }
    if (type === 'Check-Out' && !currentShiftState.canCheckOut) {
      setScanResult({
        status: 'error',
        message: `Check-Out Not Allowed: ${currentShiftState.message}`
      });
      punchInProgressRef.current = false;
      return;
    }

    const punchResult = markAttendance(
      selectedEmpId,
      'Present',
      (type === 'Check-In' ? 'GPS Check-In' : 'GPS Check-Out') as any,
      {
        lat,
        lng,
        address: addr,
        inGeofence: isInside,
        accuracyMeters: gpsData.accuracy,
        locationTimestamp: new Date(gpsData.timestamp).toISOString()
      } as any,
      activeEmp.avatar || undefined
    );

    if (!punchResult.success) {
      setScanResult({
        status: 'error',
        message: punchResult.message
      });
      punchInProgressRef.current = false;
      return;
    }

    addFaceLog({
      employeeId: selectedEmpId,
      employeeName: `${activeEmp.firstName} ${activeEmp.lastName}`.trim(),
      timestamp: getLocalTimestampString(),
      type,
      status: 'Success',
      confidenceScore: 100,
      photoUrl: activeEmp.avatar || ''
    });

    setScanResult({
      status: 'success',
      message: `GPS ${type} Successful! Verified location (${dist}m) for ${activeEmp.firstName} ${activeEmp.lastName}.`
    });

    if (type === 'Check-In') {
      setPunchType('Check-Out');
    }

    setShowGpsModal(false);
    punchInProgressRef.current = false;
  };

  const isEmployee = currentUser.role === 'Employee' || currentUser.role === 'Assignee';

  const currentUserEmp = useMemo(() => {
    return employees.find(e =>
      (currentUser.employeeId && (e.employeeId?.toLowerCase() === currentUser.employeeId?.toLowerCase() || e.id?.toLowerCase() === currentUser.employeeId?.toLowerCase())) ||
      (currentUser.id && (e.id?.toLowerCase() === currentUser.id?.toLowerCase() || e.employeeId?.toLowerCase() === currentUser.id?.toLowerCase())) ||
      (currentUser.email && e.email?.toLowerCase() === currentUser.email?.toLowerCase()) ||
      (currentUser.name && `${e.firstName} ${e.lastName}`.trim().toLowerCase() === currentUser.name.trim().toLowerCase())
    );
  }, [employees, currentUser]);

  const validUserEmpIds = useMemo(() => {
    return new Set(
      [currentUser.employeeId, currentUser.id, currentUserEmp?.employeeId, currentUserEmp?.id]
        .filter(Boolean)
        .map(s => String(s).trim().toLowerCase())
    );
  }, [currentUser, currentUserEmp]);

  const validUserNames = useMemo(() => {
    const list: string[] = [];
    if (currentUser.name) list.push(currentUser.name.trim().toLowerCase());
    if (currentUserEmp) {
      list.push(`${currentUserEmp.firstName} ${currentUserEmp.lastName}`.trim().toLowerCase());
    }
    return Array.from(new Set(list.filter(Boolean)));
  }, [currentUser, currentUserEmp]);

  // Strict Scoping: checks if a record belongs to the logged-in user
  const isLogForCurrentUser = useMemo(() => {
    return (item: any): boolean => {
      if (!item) return false;
      const logEmpId = String(item.employeeId || '').trim().toLowerCase();
      const logEmpName = String(item.employeeName || (item.firstName ? `${item.firstName} ${item.lastName}` : '')).trim().toLowerCase();

      // Direct Employee ID match (Highest reliability)
      if (logEmpId && validUserEmpIds.has(logEmpId)) return true;

      // Direct Full Name match (Exact full name match - NO loose substring matching)
      if (logEmpName && validUserNames.includes(logEmpName)) {
        return true;
      }

      return false;
    };
  }, [validUserEmpIds, validUserNames]);

  // 1. My Attendance record for TODAY strictly (date matches todayStr)
  const myTodayAttendance = useMemo(() => {
    const matches = attendanceRecords.filter(a => {
      const d = normalizeToYYYYMMDD(a.date);
      const sd = normalizeToYYYYMMDD(a.shiftDate);
      const matchesDate = d === todayStr || sd === todayStr;
      return matchesDate && isLogForCurrentUser(a);
    });
    if (matches.length <= 1) return matches[0];
    return (
      matches.find(a => a.checkIn && a.checkIn !== '--:--' && a.checkIn.trim() !== '') ||
      matches.find(a => (a.method as string) === 'Manual Override' || a.method === 'Manual Punch' || Boolean(a.reason)) ||
      matches[0]
    );
  }, [attendanceRecords, todayStr, isLogForCurrentUser]);

  // 2. My Face / GPS logs for TODAY strictly (timestamp matches todayStr)
  const myTodayFaceLogs = useMemo(() => {
    const latestByType = new Map<string, FaceLog>();
    (faceLogs || []).forEach(log => {
      const d = normalizeToYYYYMMDD(log.timestamp);
      if (d !== todayStr || !isLogForCurrentUser(log)) return;
      const existing = latestByType.get(log.type);
      if (!existing || String(log.timestamp).localeCompare(String(existing.timestamp)) > 0) {
        latestByType.set(log.type, log);
      }
    });
    return Array.from(latestByType.values()).sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  }, [faceLogs, todayStr, isLogForCurrentUser]);

  // 3. Extract My Check-In & Check-Out Times for Today (Authoritative Attendance Record FIRST so HR manual updates always reflect immediately)
  const myCheckInTime = useMemo(() => {
    const attIn = myTodayAttendance?.checkIn || todayAttendance?.checkIn;
    if (attIn && attIn !== '--:--' && attIn.trim() !== '') {
      return formatAttendanceTime(attIn);
    }
    const faceIn = myTodayFaceLogs.find(l => l.type === 'Check-In');
    if (faceIn && faceIn.timestamp) {
      return formatAttendanceTime(faceIn.timestamp);
    }
    return null;
  }, [myTodayAttendance, todayAttendance, myTodayFaceLogs]);

  const myCheckOutTime = useMemo(() => {
    const attOut = myTodayAttendance?.checkOut || todayAttendance?.checkOut;
    if (attOut && attOut !== '--:--' && attOut.trim() !== '') {
      return formatAttendanceTime(attOut);
    }
    const faceOut = myTodayFaceLogs.find(l => l.type === 'Check-Out');
    if (faceOut && faceOut.timestamp) {
      return formatAttendanceTime(faceOut.timestamp);
    }
    return null;
  }, [myTodayAttendance, todayAttendance, myTodayFaceLogs]);

  const myTodayStatus: 'Completed' | 'Checked In' | 'Not Marked' = useMemo(() => {
    if (myCheckInTime && myCheckOutTime) return 'Completed';
    if (myCheckInTime) return 'Checked In';
    return 'Not Marked';
  }, [myCheckInTime, myCheckOutTime]);

  // 4. Construct My Today's verified punch events list
  const myTodayLogs = useMemo(() => {
    const attIn = myTodayAttendance?.checkIn || todayAttendance?.checkIn;
    const attOut = myTodayAttendance?.checkOut || todayAttendance?.checkOut;

    const logs: typeof faceLogs = myTodayFaceLogs.map(log => {
      if (log.type === 'Check-In' && attIn && attIn !== '--:--' && attIn.trim() !== '') {
        return { ...log, timestamp: normalizeToFullTimestamp(attIn, todayStr) };
      }
      if (log.type === 'Check-Out' && attOut && attOut !== '--:--' && attOut.trim() !== '') {
        return { ...log, timestamp: normalizeToFullTimestamp(attOut, todayStr) };
      }
      return log;
    });

    if (myCheckInTime && !logs.some(l => l.type === 'Check-In')) {
      const fullTs = normalizeToFullTimestamp(attIn || '', todayStr);
      logs.push({
        id: `my-att-in-${myTodayAttendance?.id || 'today'}`,
        employeeId: currentUser.employeeId || 'EMP-001',
        employeeName: currentUser.name || 'You',
        timestamp: fullTs,
        type: 'Check-In',
        status: 'Success',
        confidenceScore: myTodayAttendance?.faceVerified ? 100 : 99,
        photoUrl: currentUser.avatar || currentUserEmp?.avatar || ''
      });
    }

    if (myCheckOutTime && !logs.some(l => l.type === 'Check-Out')) {
      const fullTs = normalizeToFullTimestamp(attOut || '', todayStr);
      logs.push({
        id: `my-att-out-${myTodayAttendance?.id || 'today'}`,
        employeeId: currentUser.employeeId || 'EMP-001',
        employeeName: currentUser.name || 'You',
        timestamp: fullTs,
        type: 'Check-Out',
        status: 'Success',
        confidenceScore: 100,
        photoUrl: currentUser.avatar || currentUserEmp?.avatar || ''
      });
    }

    return logs.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  }, [myTodayFaceLogs, myCheckInTime, myCheckOutTime, myTodayAttendance, todayAttendance, todayStr, currentUser, currentUserEmp]);

  // 5. Construct All Staff Today Attendance (each staff with checkIn and checkOut for TODAY only)
  const allTodayStaffAttendance = useMemo(() => {
    const isToday = (dateVal?: string | Date | null) => {
      if (!dateVal) return false;
      return normalizeToYYYYMMDD(dateVal) === todayStr;
    };

    const todayAttMap = new Map<string, any>();
    attendanceRecords.forEach(att => {
      if (isToday(att.date) || isToday(att.shiftDate)) {
        const key = String(att.employeeId || '').toLowerCase();
        if (key) {
          const existing = todayAttMap.get(key);
          const isNewManual = (att.method as string) === 'Manual Override' || att.method === 'Manual Punch' || Boolean(att.reason);
          if (!existing || isNewManual) {
            todayAttMap.set(key, att);
          }
        }
      }
    });

    const todayFaceInMap = new Map<string, any>();
    const todayFaceOutMap = new Map<string, any>();
    (faceLogs || []).forEach(log => {
      if (isToday(log.timestamp)) {
        const key = String(log.employeeId || '').toLowerCase();
        if (key) {
          if (log.type === 'Check-In') {
            const existing = todayFaceInMap.get(key);
            if (!existing || String(log.timestamp).localeCompare(String(existing.timestamp)) > 0) {
              todayFaceInMap.set(key, log);
            }
          } else if (log.type === 'Check-Out') {
            const existing = todayFaceOutMap.get(key);
            if (!existing || String(log.timestamp).localeCompare(String(existing.timestamp)) > 0) {
              todayFaceOutMap.set(key, log);
            }
          }
        }
      }
    });

    const allEmpKeys = new Set([
      ...todayAttMap.keys(),
      ...todayFaceInMap.keys(),
      ...todayFaceOutMap.keys()
    ]);

    const result: Array<{
      employeeId: string;
      employeeName: string;
      avatar: string;
      department: string;
      checkInTime: string | null;
      checkOutTime: string | null;
      status: 'Completed' | 'Checked In' | 'Not Marked';
    }> = [];

    allEmpKeys.forEach(empKey => {
      const att = todayAttMap.get(empKey);
      const faceIn = todayFaceInMap.get(empKey);
      const faceOut = todayFaceOutMap.get(empKey);
      const emp = employees.find(e =>
        String(e.employeeId || '').toLowerCase() === empKey ||
        String(e.id || '').toLowerCase() === empKey
      );
      if (isOwnerOrCEO(emp || att)) {
        return;
      }

      const empName = att?.employeeName || (emp ? `${emp.firstName} ${emp.lastName}`.trim() : (faceIn?.employeeName || faceOut?.employeeName || 'Staff'));
      const avatar = emp?.avatar || faceIn?.photoUrl || faceOut?.photoUrl || '';
      const department = emp?.department || 'General';

      const inTimeRaw = (att?.checkIn && att.checkIn !== '--:--' && att.checkIn.trim() !== '') ? att.checkIn : faceIn?.timestamp;
      const outTimeRaw = (att?.checkOut && att.checkOut !== '--:--' && att.checkOut.trim() !== '') ? att.checkOut : faceOut?.timestamp;

      const checkInTime = inTimeRaw && inTimeRaw !== '--:--' && inTimeRaw.trim() !== '' ? formatAttendanceTime(inTimeRaw) : null;
      const checkOutTime = outTimeRaw && outTimeRaw !== '--:--' && outTimeRaw.trim() !== '' ? formatAttendanceTime(outTimeRaw) : null;

      let status: 'Completed' | 'Checked In' | 'Not Marked' = 'Not Marked';
      if (checkInTime && checkOutTime) {
        status = 'Completed';
      } else if (checkInTime) {
        status = 'Checked In';
      }

      result.push({
        employeeId: emp?.employeeId || att?.employeeId || empKey.toUpperCase(),
        employeeName: empName,
        avatar,
        department,
        checkInTime,
        checkOutTime,
        status
      });
    });

    return result.sort((a, b) => {
      if (a.checkInTime && !b.checkInTime) return -1;
      if (!a.checkInTime && b.checkInTime) return 1;
      return a.employeeName.localeCompare(b.employeeName);
    });
  }, [attendanceRecords, faceLogs, todayStr, employees]);

  const [monthPhotosMap, setMonthPhotosMap] = useState<Record<string, { checkInPhoto?: string; checkOutPhoto?: string }>>({});
  const fetchedPhotoIdsRef = useRef<Set<string>>(new Set());

  // Pre-index face log photos by (empKey, date, type) for O(1) lookup
  const faceLogPhotoIndex = useMemo(() => {
    const map = new Map<string, string>();
    const logs = faceLogs || [];
    for (let i = 0; i < logs.length; i++) {
      const l = logs[i];
      if (!l?.photoUrl) continue;
      const logDate = normalizeToYYYYMMDD(l.timestamp);
      if (!logDate) continue;
      const photo = normalizeImageDataUri(l.photoUrl);
      if (!photo) continue;
      const lEmpId = String(l.employeeId || '').toLowerCase();
      const lEmpName = String(l.employeeName || '').toLowerCase();
      if (lEmpId) {
        const k = `id:${lEmpId}::${logDate}::${l.type}`;
        if (!map.has(k)) map.set(k, photo);
      }
      if (lEmpName) {
        const k = `name:${lEmpName}::${logDate}::${l.type}`;
        if (!map.has(k)) map.set(k, photo);
      }
    }
    return map;
  }, [faceLogs]);

  // Photo resolution helper for attendance records and face logs (O(1))
  const getRecordPhoto = (record: any, type: 'Check-In' | 'Check-Out'): string | null => {
    const cachedPhoto = record?.id ? monthPhotosMap[record.id] : undefined;
    if (type === 'Check-In' && (record.checkInPhoto || cachedPhoto?.checkInPhoto)) {
      return normalizeImageDataUri(record.checkInPhoto || cachedPhoto?.checkInPhoto) || null;
    }
    if (type === 'Check-Out' && (record.checkOutPhoto || cachedPhoto?.checkOutPhoto)) {
      return normalizeImageDataUri(record.checkOutPhoto || cachedPhoto?.checkOutPhoto) || null;
    }

    const recDate = normalizeToYYYYMMDD(record.date || record.shiftDate);
    const empId = String(record.employeeId || '').toLowerCase();
    const empName = String(record.employeeName || '').toLowerCase();

    return (
      (empId ? faceLogPhotoIndex.get(`id:${empId}::${recDate}::${type}`) : undefined) ||
      (empName ? faceLogPhotoIndex.get(`name:${empName}::${recDate}::${type}`) : undefined) ||
      null
    );
  };

  const [geocodedTick, setGeocodedTick] = useState<number>(0);

  // Automatically reverse-geocode any attendance records in memory that still have a generic placeholder address and valid GPS coordinates
  useEffect(() => {
    let active = true;
    const pendingCoords = new Map<string, { lat: number; lng: number }>();

    (attendanceRecords || []).forEach((rec: any) => {
      if (!rec) return;
      const inLoc = rec.checkInLocation || rec.check_in_location;
      const outLoc = rec.checkOutLocation || rec.check_out_location;
      const baseLoc = rec.location?.address || rec.locationAddress || rec.location_address;
      const needsLookup =
        isGenericPlaceholderAddress(inLoc) &&
        isGenericPlaceholderAddress(outLoc) &&
        isGenericPlaceholderAddress(baseLoc);
      if (!needsLookup) return;

      const lat = Number(rec.location?.lat ?? rec.locationLat ?? rec.location_lat ?? 0);
      const lng = Number(rec.location?.lng ?? rec.locationLng ?? rec.location_lng ?? 0);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return;
      const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
      if (!reverseGeocodeMemoryCache.has(key) && !pendingCoords.has(key)) {
        pendingCoords.set(key, { lat, lng });
      }
    });

    if (pendingCoords.size === 0) return;

    (async () => {
      let resolvedCount = 0;
      for (const { lat, lng } of pendingCoords.values()) {
        if (!active) break;
        const resolved = await reverseGeocodeCoordinates(lat, lng, undefined, 2500);
        if (resolved) resolvedCount++;
      }
      if (resolvedCount > 0 && active) {
        setGeocodedTick(t => t + 1);
      }
    })();

    return () => {
      active = false;
    };
  }, [attendanceRecords]);

  const formatCompactLocation = (rawLocation?: string | null): string => {
    if (!rawLocation) return '';
    const trimmed = String(rawLocation).trim();
    if (!trimmed || trimmed === '—' || trimmed === '-' || trimmed === 'N/A') return '';
    const lower = trimmed.toLowerCase();
    if (lower === 'verified office geofence' || lower === 'plant hq' || lower === 'main plant hq' || lower === 'hq office') {
      return geofenceConfig?.address || geofenceConfig?.officeName || 'HQ Office';
    }
    if (
      lower === 'daily field work (gps verified)' ||
      lower === 'daily field work (flexible attendance)' ||
      lower === 'field work (gps)' ||
      lower === 'field work' ||
      lower === 'location pending'
    ) {
      return geofenceConfig?.address || '';
    }
    const authMatch = trimmed.match(/^Authorized Field Duty\s*\((.+)\)$/i);
    if (authMatch && authMatch[1]) {
      const inner = authMatch[1].trim();
      if (!isGenericPlaceholderAddress(inner)) return inner;
      return '';
    }
    if (trimmed.includes(',')) {
      const parts = trimmed
        .split(',')
        .map(p => p.trim())
        .filter(
          p =>
            Boolean(p) &&
            !/^\d{5,6}$/.test(p) &&
            !/^(india|tamil nadu)$/i.test(p)
        );
      if (parts.length >= 3) {
        return `${parts[0]}, ${parts[1]}, ${parts[2]}`;
      }
      if (parts.length === 2) {
        return `${parts[0]}, ${parts[1]}`;
      }
      if (parts.length === 1) {
        return parts[0];
      }
    }
    return trimmed;
  };

  const getRecordLocation = (record: any, type: 'Check-In' | 'Check-Out'): string | null => {
    if (!record) return null;
    // Reference geocodedTick so React re-evaluates when background geocoding completes
    void geocodedTick;
    const isCheckIn = type === 'Check-In';
    const rawTime = isCheckIn ? record.checkIn : record.checkOut;
    const hasTime = Boolean(
      rawTime &&
      rawTime !== '--:--' &&
      String(rawTime).trim() !== '' &&
      !String(rawTime).toLowerCase().includes('progress')
    );
    if (!hasTime) return null;

    let parsedNotes: any = null;
    if (record.notes && typeof record.notes === 'string' && record.notes.trim().startsWith('{')) {
      try {
        parsedNotes = JSON.parse(record.notes);
      } catch {
        parsedNotes = null;
      }
    }

    const specificLoc = isCheckIn
      ? (record.checkInLocation || record.check_in_location || parsedNotes?.checkInLocation)
      : (record.checkOutLocation || record.check_out_location || parsedNotes?.checkOutLocation);

    const baseLoc =
      record.location?.address ||
      record.locationAddress ||
      record.location_address;

    if (specificLoc && !isGenericPlaceholderAddress(specificLoc)) {
      return String(specificLoc).trim();
    }
    if (baseLoc && !isGenericPlaceholderAddress(baseLoc)) {
      return String(baseLoc).trim();
    }

    const lat = Number(record.location?.lat ?? record.locationLat ?? record.location_lat ?? 0);
    const lng = Number(record.location?.lng ?? record.locationLng ?? record.location_lng ?? 0);
    if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
      const cachedAddr = reverseGeocodeMemoryCache.get(`${lat.toFixed(4)},${lng.toFixed(4)}`);
      if (cachedAddr) return cachedAddr;
    }

    if (String(record.method || '').toLowerCase() === 'work from home') {
      return 'Work From Home';
    }

    const fallbackCandidate =
      (!isGenericPlaceholderAddress(geofenceConfig?.address) && geofenceConfig?.address) ||
      specificLoc ||
      baseLoc ||
      geofenceConfig?.officeName ||
      '';

    const clean = String(fallbackCandidate || '').trim();
    return clean || null;
  };

  // Today live photos for logged-in user
  const myTodayCheckInPhoto = useMemo(() => {
    if (myTodayAttendance?.checkInPhoto) return normalizeImageDataUri(myTodayAttendance.checkInPhoto) || null;
    const inLog = myTodayFaceLogs.find(l => l.type === 'Check-In' && l.photoUrl);
    if (inLog?.photoUrl) return normalizeImageDataUri(inLog.photoUrl) || null;
    return null;
  }, [myTodayAttendance, myTodayFaceLogs]);

  const myTodayCheckOutPhoto = useMemo(() => {
    if (myTodayAttendance?.checkOutPhoto) return normalizeImageDataUri(myTodayAttendance.checkOutPhoto) || null;
    const outLog = myTodayFaceLogs.find(l => l.type === 'Check-Out' && l.photoUrl);
    if (outLog?.photoUrl) return normalizeImageDataUri(outLog.photoUrl) || null;
    return null;
  }, [myTodayAttendance, myTodayFaceLogs]);

  // Authoritative Month-to-Date / Monthly Calendar for current user (Shared calculation source)
  const myMonthlyCalendar = useMemo(() => {
    if (isCEO || isOwnerOrCEO(currentUserEmp)) {
      return buildEmployeeMonthlyAttendanceCalendar({
        month: selectedMonth,
        todayStr,
        employee: {},
        attendanceRecords: [],
        leaveRequests: [],
        holidays: holidayPolicies,
        weeklySchedules,
      });
    }
    const empTarget = currentUserEmp || currentUser;
    const empCode = currentUserEmp?.employeeId || currentUser.employeeId || currentUser.id || '';
    const empUuid = currentUserEmp?.id || currentUser.id || '';
    const empName = currentUserEmp
      ? `${currentUserEmp.firstName} ${currentUserEmp.lastName}`.trim()
      : currentUser.name || 'Employee';

    return buildEmployeeMonthlyAttendanceCalendar({
      month: selectedMonth,
      todayStr,
      employee: empTarget as any,
      employeeId: empCode,
      employeeUuid: empUuid,
      employeeName: empName,
      department: currentUserEmp?.department || currentUser.department || 'General',
      joiningDate: currentUserEmp?.joiningDate || currentUserEmp?.dateOfJoining || (currentUserEmp as any)?.profile_data?.joiningDate,
      exitDate: currentUserEmp?.exitDate || currentUserEmp?.relievingDate,
      weeklyOff: currentUserEmp?.shiftDetails?.weeklyOff,
      weeklySchedules,
      holidays: holidayPolicies,
      employeeLocation: currentUserEmp?.workLocation || (currentUserEmp as any)?.branch,
      attendanceRecords,
      leaveRequests,
    });
  }, [
    isCEO,
    currentUserEmp,
    currentUser,
    selectedMonth,
    todayStr,
    holidayPolicies,
    weeklySchedules,
    attendanceRecords,
    leaveRequests,
  ]);

  const myMonthlyRecords = myMonthlyCalendar.rows;

  const resolveEffectiveRecordStatus = (rec: any): string => {
    const rawStatus = String(rec?.effectiveStatus || rec?.status || 'Present').trim();
    const statusNorm = rawStatus.toLowerCase();
    if (statusNorm === 'holiday' || statusNorm === 'week off' || statusNorm === 'weekoff' || statusNorm === 'wo') {
      return 'Holiday';
    }
    if (statusNorm === 'paid leave') {
      return 'Paid Leave';
    }
    if (statusNorm === 'unpaid leave') {
      return 'Unpaid Leave';
    }
    if (statusNorm === 'pending leave') {
      return 'Pending Leave';
    }
    if (statusNorm === 'mu' || statusNorm === 'missed punch-out' || statusNorm === 'missing punch') {
      return 'Missed Punch-Out';
    }
    if (statusNorm === 'on leave' || statusNorm === 'leave') {
      const lt = String(rec?.leaveType || rec?.reason || '').toLowerCase();
      if (lt.includes('unpaid') || lt.includes('lop') || lt.includes('loss of pay')) {
        return 'Unpaid Leave';
      }
      return 'Paid Leave';
    }
    if (statusNorm === 'half day' || statusNorm === 'half-day' || statusNorm === 'hd') {
      return 'Half Day';
    }
    const hasOut = Boolean(
      rec?.checkOut &&
      rec.checkOut !== '--:--' &&
      String(rec.checkOut).trim() !== '' &&
      !String(rec.checkOut).toLowerCase().includes('progress')
    );
    const methodNorm = String(rec?.method || '').toLowerCase().trim();
    const reasonNorm = String(rec?.reason || '').toLowerCase();
    const isManualOverride =
      methodNorm === 'manual punch' ||
      methodNorm === 'manual' ||
      reasonNorm.includes('manual attendance') ||
      reasonNorm.includes('regularized from muster roll');
    const hrs = getRecordResolvedWorkingHours(rec);
    if (!isManualOverride && hasOut && hrs > 0 && hrs < 9 * 0.7 && (statusNorm === 'present' || statusNorm === 'late')) {
      return 'Half Day';
    }
    if (statusNorm === 'late' || (rec?.lateStatus && rec.lateStatus !== 'On Time' && rec.lateStatus !== 'N/A')) {
      return 'Late';
    }
    return rawStatus || 'Present';
  };

  const getRecordResolvedWorkingHours = (rec: any): number => {
    const statusNorm = String(rec?.status || rec?.effectiveStatus || '').toLowerCase();
    if (statusNorm === 'mu' || statusNorm === 'missed punch-out' || statusNorm === 'missing punch') {
      return 0;
    }
    const rawHrs = Number(rec?.workingHours ?? rec?.working_hours ?? 0);
    if (Number.isFinite(rawHrs) && rawHrs > 0) {
      return Math.round((rawHrs + Number.EPSILON) * 100) / 100;
    }
    const hasIn = Boolean(rec?.checkIn && rec.checkIn !== '--:--' && String(rec.checkIn).trim() !== '');
    const hasOut = Boolean(
      rec?.checkOut &&
      rec.checkOut !== '--:--' &&
      String(rec.checkOut).trim() !== '' &&
      !String(rec.checkOut).toLowerCase().includes('progress')
    );
    if (hasIn && hasOut) {
      const recDate = normalizeToYYYYMMDD(rec?.shiftDate || rec?.date);
      const breakMins = Number(rec?.breakDurationMinutes ?? rec?.breakMinutes ?? 0);
      const session = resolveOvernightAttendanceSession({
        attendanceDate: recDate,
        checkIn: rec.checkIn,
        checkOut: rec.checkOut,
        unpaidBreakMinutes: breakMins,
        deductBreakAlways: breakMins > 0,
        allowAutoRollSameDateIsoCheckOut: true,
      });
      return session.isValid ? session.workingHours : 0;
    }
    return 0;
  };

  // O(1) lookup maps for employees and approved OT requests (eliminates O(R * (E + O)) scans during rendering)
  const employeeByKeyMap = useMemo(() => {
    const map = new Map<string, (typeof employees)[number]>();
    for (let i = 0; i < employees.length; i++) {
      const e = employees[i];
      const code = String(e.employeeId || '').trim().toLowerCase();
      const id = String(e.id || '').trim().toLowerCase();
      if (code) map.set(code, e);
      if (id) map.set(id, e);
    }
    return map;
  }, [employees]);

  const approvedOtByEmpDateMap = useMemo(() => {
    const map = new Map<string, (typeof overtimeRequests)[number]>();
    const reqs = overtimeRequests || [];
    for (let i = 0; i < reqs.length; i++) {
      const req = reqs[i];
      const isApproved = req.status === 'Approved' || req.status === 'Partially Approved' || req.status === 'Paid';
      if (!isApproved) continue;
      const rEmpId = String(req.employeeId || '').trim().toLowerCase();
      const rDate = normalizeToYYYYMMDD(req.date);
      if (rEmpId && rDate) {
        map.set(`${rEmpId}::${rDate}`, req);
      }
    }
    return map;
  }, [overtimeRequests]);

  const getRecordDailyOt = (rec: any): { otHrs: number; otAmount: number } => {
    const recEmpKey = String(rec?.employeeId || '').trim().toLowerCase();
    const empMatch = (recEmpKey ? employeeByKeyMap.get(recEmpKey) : undefined) || currentUserEmp || currentUser;
    if (!empMatch || isOwnerOrCEO(empMatch)) return { otHrs: 0, otAmount: 0 };
    if (rec?.otApprovalStatus === 'Rejected' || rec?.otStatus === 'Rejected') return { otHrs: 0, otAmount: 0 };

    const recDate = normalizeToYYYYMMDD(rec?.date || rec?.shiftDate);
    const empCodeKey = String((empMatch as any).employeeId || '').trim().toLowerCase();
    const matchedOtReq =
      (recEmpKey ? approvedOtByEmpDateMap.get(`${recEmpKey}::${recDate}`) : undefined) ||
      (empCodeKey && empCodeKey !== recEmpKey ? approvedOtByEmpDateMap.get(`${empCodeKey}::${recDate}`) : undefined);

    const elig = resolveEmployeeOtEligibility(
      empMatch as any,
      departmentOtPolicies,
      employeeOtPolicies,
      overtimePolicy,
      recDate
    );
    const recDurations = formatRecordWorkingAndOtDurations(rec, { overtimePolicy });
    const workedMins = recDurations.workingMinutes > 0
      ? recDurations.workingMinutes
      : Math.round(getRecordResolvedWorkingHours(rec) * 60);

    const explicitOtMins =
      matchedOtReq
        ? (typeof matchedOtReq.approvedOtMinutes === 'number' && matchedOtReq.approvedOtMinutes > 0
          ? Math.round(matchedOtReq.approvedOtMinutes)
          : Math.round(Number(matchedOtReq.approvedOtHours || (matchedOtReq as any).otHours || matchedOtReq.requestedOtHours || 0) * 60))
        : (rec?.approvedOtHours !== undefined && Number(rec.approvedOtHours) > 0
          ? Math.round(Number(rec.approvedOtHours) * 60)
          : 0);

    const autoDailyOt = elig.isEligible
      ? calculateDailyOvertimeFromWorkedMinutes({
        workedMinutes: workedMins,
        paidWorkingMinutes: elig.paidWorkingMinutes,
        eligibilityMinutes: elig.otEligibleAfterMinutes,
        roundToNearest30Minutes: elig.roundOtToNearest30Mins,
      })
      : { otMinutes: 0, otHours: 0 };

    const otMinutes = explicitOtMins > 0 ? explicitOtMins : autoDailyOt.otMinutes;
    const otHrs = Math.round(((otMinutes / 60) + Number.EPSILON) * 100) / 100;
    if (otMinutes <= 0) return { otHrs: 0, otAmount: 0 };

    const [yStr, mStr] = (selectedMonth || '').split('-');
    const calc = calculateEnterpriseOvertimeRateAndAmount({
      employee: empMatch as any,
      approvedOtHours: otHrs,
      approvedOtMinutes: otMinutes,
      month: Number(mStr) || undefined,
      year: Number(yStr) || undefined,
      dateStr: recDate,
      payrollConfig: payrollSettingsConfig,
      overtimePolicy,
      departmentOtPolicies,
      employeeOtPolicies,
    });
    return {
      otHrs,
      otAmount: calc.overtimeAmount
    };
  };

  // Per-record WeakMap cache invalidated strictly when policy/OT/month inputs change — eliminates repeated OT math on every keystroke/clear
  const dailyOtMemoCache = useMemo(
    () => new WeakMap<object, { otHrs: number; otAmount: number }>(),
    [employeeByKeyMap, approvedOtByEmpDateMap, overtimePolicy, departmentOtPolicies, employeeOtPolicies, payrollSettingsConfig, selectedMonth, currentUserEmp, currentUser]
  );

  const getCachedRecordDailyOt = (rec: any): { otHrs: number; otAmount: number } => {
    if (!rec || typeof rec !== 'object') return { otHrs: 0, otAmount: 0 };
    const cached = dailyOtMemoCache.get(rec);
    if (cached) return cached;
    const computed = getRecordDailyOt(rec);
    dailyOtMemoCache.set(rec, computed);
    return computed;
  };

  // Monthly summary stats for current user
  const monthlyStats = useMemo(() => {
    let presentDays = 0;
    let halfDays = 0;
    let lateDays = 0;
    let totalWorkedHours = 0;
    let totalOtHours = 0;
    let totalOtAmount = 0;

    myMonthlyRecords.forEach(r => {
      const effStatus = resolveEffectiveRecordStatus(r);
      if (effStatus === 'Half Day') {
        presentDays += 0.5;
        halfDays += 1;
      } else if (effStatus === 'Present' || effStatus === 'Late') {
        presentDays += 1;
      }
      if (effStatus === 'Late' || (r.lateStatus && r.lateStatus !== 'On Time' && r.lateStatus !== 'N/A') || (r.lateDurationMinutes && r.lateDurationMinutes > 0)) {
        lateDays++;
      }
      totalWorkedHours += getRecordResolvedWorkingHours(r);
      const dailyOt = getRecordDailyOt(r);
      totalOtHours += dailyOt.otHrs;
      totalOtAmount += dailyOt.otAmount;
    });

    return {
      presentDays,
      halfDays,
      lateDays,
      totalHours: Math.round(totalWorkedHours * 10) / 10,
      totalOtHours: Math.round((totalOtHours + Number.EPSILON) * 100) / 100,
      totalOtAmount: Math.round((totalOtAmount + Number.EPSILON) * 100) / 100,
      totalPunches: myMonthlyRecords.length
    };
  }, [myMonthlyRecords, employees, currentUserEmp, currentUser, overtimeRequests, selectedMonth, payrollSettingsConfig, overtimePolicy, departmentOtPolicies, employeeOtPolicies]);

  const showAllEmployeesView = (isCEO || isHrOrAdmin) && activityViewTab === 'all';
  const deferredStaffSearchQuery = useDeferredValue(staffSearchQuery);
  const [logCurrentPage, setLogCurrentPage] = useState<number>(1);
  const [logPageSize, setLogPageSize] = useState<number>(25);

  useEffect(() => {
    setLogCurrentPage(1);
  }, [deferredStaffSearchQuery, selectedDeptFilter, selectedEmpFilter, selectedStatusFilter, selectedMonth, activityViewTab]);

  // All Staff Monthly records (Consolidated & deduplicated per employee per date using pre-indexed O(A + L) grouping)
  const allStaffMonthlyRecords = useMemo(() => {
    if (!showAllEmployeesView) return [];

    const activeEmps = employees.filter(e => {
      if (isOwnerOrCEO(e) || isAttendanceExemptEmployee(e)) return false;
      const st = String(e.status || '').toLowerCase().trim();
      const accSt = String((e as any).accountStatus || '').toLowerCase().trim();
      const profSt = String((e as any).profile_data?.status || '').toLowerCase().trim();
      if (st === 'inactive' || st === 'terminated' || accSt === 'deactivated' || accSt === 'disabled' || profSt === 'inactive' || (e as any).isActive === false || e.employeeId === 'EMP-000') {
        return false;
      }
      return true;
    });

    // Pre-group attendance & leaves by employee key in a single O(A + L) pass (avoids E × (A + L) repeated scans)
    const monthPrefix = String(selectedMonth || '').slice(0, 7);
    const attByEmpKey = new Map<string, AttendanceRecord[]>();
    for (let i = 0; i < attendanceRecords.length; i++) {
      const r = attendanceRecords[i];
      const d = normalizeToYYYYMMDD(r.date || r.shiftDate);
      if (monthPrefix && d && !d.startsWith(monthPrefix)) continue;
      const k = String(r.employeeId || '').trim().toLowerCase();
      if (!k) continue;
      const list = attByEmpKey.get(k);
      if (list) list.push(r);
      else attByEmpKey.set(k, [r]);
    }
    const leavesByEmpKey = new Map<string, (typeof leaveRequests)[number][]>();
    for (let i = 0; i < leaveRequests.length; i++) {
      const l = leaveRequests[i];
      const k = String(l.employeeId || '').trim().toLowerCase();
      if (!k) continue;
      const list = leavesByEmpKey.get(k);
      if (list) list.push(l);
      else leavesByEmpKey.set(k, [l]);
    }

    const combinedRows: any[] = [];
    for (let i = 0; i < activeEmps.length; i++) {
      const emp = activeEmps[i];
      const empCode = emp.employeeId || emp.id || '';
      const empUuid = emp.id || '';
      const codeKey = empCode.trim().toLowerCase();
      const uuidKey = empUuid.trim().toLowerCase();
      const empAtt = [
        ...(codeKey ? (attByEmpKey.get(codeKey) || []) : []),
        ...(uuidKey && uuidKey !== codeKey ? (attByEmpKey.get(uuidKey) || []) : []),
      ];
      const empLeaves = [
        ...(codeKey ? (leavesByEmpKey.get(codeKey) || []) : []),
        ...(uuidKey && uuidKey !== codeKey ? (leavesByEmpKey.get(uuidKey) || []) : []),
      ];
      const empName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || 'Employee';
      const cal = buildEmployeeMonthlyAttendanceCalendar({
        month: selectedMonth,
        todayStr,
        employee: emp,
        employeeId: empCode,
        employeeUuid: empUuid,
        employeeName: empName,
        department: emp.department || 'General',
        joiningDate: emp.joiningDate || emp.dateOfJoining || (emp as any)?.profile_data?.joiningDate,
        exitDate: emp.exitDate || emp.relievingDate,
        weeklyOff: emp.shiftDetails?.weeklyOff,
        weeklySchedules,
        holidays: holidayPolicies,
        employeeLocation: emp.workLocation || (emp as any).branch,
        attendanceRecords: empAtt,
        leaveRequests: empLeaves,
      });
      for (let j = 0; j < cal.rows.length; j++) {
        combinedRows.push(cal.rows[j]);
      }
    }

    return combinedRows.sort((a, b) => {
      const da = String(a.date || a.shiftDate || '').slice(0, 10);
      const db = String(b.date || b.shiftDate || '').slice(0, 10);
      if (db !== da) return db < da ? -1 : 1;
      const na = String(a.employeeName || '');
      const nb = String(b.employeeName || '');
      return na < nb ? -1 : na > nb ? 1 : 0;
    });
  }, [showAllEmployeesView, attendanceRecords, leaveRequests, selectedMonth, todayStr, employees, holidayPolicies, weeklySchedules]);

  const availableDepartments = useMemo(() => {
    const depts = new Set<string>();
    employees.forEach(e => {
      if (!isOwnerOrCEO(e) && e.department) depts.add(e.department.trim());
    });
    allStaffMonthlyRecords.forEach(r => {
      if (r.department) depts.add(String(r.department).trim());
    });
    return Array.from(depts).filter(Boolean).sort();
  }, [employees, allStaffMonthlyRecords]);

  const availableFilterEmployees = useMemo(() => {
    return employees
      .filter(e => !isOwnerOrCEO(e))
      .filter(e => selectedDeptFilter === 'all' || String(e.department || '').trim().toLowerCase() === selectedDeptFilter.toLowerCase())
      .sort((a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`));
  }, [employees, selectedDeptFilter]);

  // Filtered all staff monthly by deferred search, department, employee, and status
  const filteredAllStaffMonthlyRecords = useMemo(() => {
    const q = deferredStaffSearchQuery.toLowerCase().trim();
    const deptFilterLow = selectedDeptFilter !== 'all' ? selectedDeptFilter.toLowerCase() : '';
    const empFilterLow = selectedEmpFilter !== 'all' ? selectedEmpFilter.toLowerCase() : '';
    const statusFilterLow = selectedStatusFilter !== 'all' ? selectedStatusFilter.toLowerCase() : '';

    return allStaffMonthlyRecords.filter(r => {
      if (deptFilterLow && String(r.department || '').trim().toLowerCase() !== deptFilterLow) {
        return false;
      }
      if (empFilterLow && String(r.employeeId || '').trim().toLowerCase() !== empFilterLow) {
        return false;
      }
      if (q) {
        const matchName = r.employeeName && r.employeeName.toLowerCase().includes(q);
        const matchId = r.employeeId && r.employeeId.toLowerCase().includes(q);
        const matchDept = r.department && r.department.toLowerCase().includes(q);
        if (!matchName && !matchId && !matchDept) return false;
      }
      if (statusFilterLow) {
        const effStatus = resolveEffectiveRecordStatus(r);
        if (effStatus.toLowerCase() !== statusFilterLow) return false;
      }
      return true;
    });
  }, [allStaffMonthlyRecords, deferredStaffSearchQuery, selectedDeptFilter, selectedEmpFilter, selectedStatusFilter]);

  const activeLogRecords = showAllEmployeesView ? filteredAllStaffMonthlyRecords : myMonthlyRecords;
  const totalScopeEmployees = availableFilterEmployees.length;

  // Lazy-load check-in/check-out photos ONLY for the currently visible page rows (5-10 rows ~200 KB)
  // instead of eagerly fetching 21+ MB of the entire month's photos in one blocking payload.
  useEffect(() => {
    if (mode !== 'log' || activeLogRecords.length === 0) return;
    const totalEntries = activeLogRecords.length;
    const safePage = Math.min(logCurrentPage, Math.max(1, Math.ceil(totalEntries / logPageSize)));
    const pageStart = (safePage - 1) * logPageSize;
    const visibleSlice =
      totalEntries > logPageSize
        ? activeLogRecords.slice(pageStart, pageStart + logPageSize)
        : activeLogRecords;

    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const missingIds = visibleSlice
      .map((r: any) => String(r?.id || '').trim())
      .filter((id) => uuidRe.test(id) && !fetchedPhotoIdsRef.current.has(id));

    if (missingIds.length === 0) return;
    missingIds.forEach((id) => fetchedPhotoIdsRef.current.add(id));

    let cancelled = false;
    supabaseDirect.getAttendancePhotosByIds(missingIds).then((rows) => {
      if (cancelled || !Array.isArray(rows)) return;
      const nextMap: Record<string, { checkInPhoto?: string; checkOutPhoto?: string }> = {};
      rows.forEach((r) => {
        if (r?.id && (r.check_in_photo || r.check_out_photo)) {
          nextMap[r.id] = {
            checkInPhoto: normalizeImageDataUri(r.check_in_photo),
            checkOutPhoto: normalizeImageDataUri(r.check_out_photo),
          };
        }
      });
      if (Object.keys(nextMap).length > 0) {
        setMonthPhotosMap((prev) => ({ ...prev, ...nextMap }));
      }
    }).catch(() => {
      missingIds.forEach((id) => fetchedPhotoIdsRef.current.delete(id));
    });

    return () => {
      cancelled = true;
    };
  }, [mode, activeLogRecords, logCurrentPage, logPageSize]);

  const activeSummaryStats = useMemo(() => {
    // When viewing an individual employee ("My Attendance" or single filtered employee), use the authoritative shared calendar summary directly
    if (!showAllEmployeesView) {
      return {
        totalRecords: myMonthlyCalendar.calendarDaysElapsed,
        calendarDaysElapsed: myMonthlyCalendar.calendarDaysElapsed,
        scheduledWorkingDays: myMonthlyCalendar.scheduledWorkingDays,
        fullPresentDays: myMonthlyCalendar.fullPresentDays,
        presentCount: myMonthlyCalendar.fullPresentDays,
        workedDays: myMonthlyCalendar.workedDays,
        lateCount: myMonthlyCalendar.lateDays,
        halfDayCount: myMonthlyCalendar.halfDays,
        paidLeaveCount: myMonthlyCalendar.paidLeaveDays,
        holidaysCount: myMonthlyCalendar.holidaysCount,
        paidDays: myMonthlyCalendar.paidDays,
        confirmedPaidDays: myMonthlyCalendar.confirmedPaidDays,
        provisionalInProgressDays: myMonthlyCalendar.provisionalInProgressDays,
      };
    }

    let fullPresentDays = 0;
    let lateCount = 0;
    let halfDayCount = 0;
    let paidLeaveCount = 0;
    let holidaysCount = 0;
    let scheduledWorkingDays = 0;
    let workedDays = 0;
    let paidDays = 0;
    let provisionalInProgressDays = 0;

    activeLogRecords.forEach(r => {
      const effStatus = resolveEffectiveRecordStatus(r);
      if (effStatus === 'Holiday') {
        holidaysCount += 1;
        paidDays += 1;
      } else {
        scheduledWorkingDays += 1;
        if (effStatus === 'Half Day') {
          halfDayCount += 1;
          workedDays += 0.5;
          paidDays += Number(r.paidDayEquivalent ?? 0.5);
        } else if (effStatus === 'Paid Leave') {
          paidLeaveCount += 1;
          paidDays += 1;
        } else if (effStatus === 'Late') {
          fullPresentDays += 1;
          lateCount += 1;
          workedDays += 1;
          paidDays += 1;
        } else if (effStatus === 'Present') {
          fullPresentDays += 1;
          workedDays += 1;
          paidDays += 1;
        }
        if (r.isInProgress) {
          provisionalInProgressDays += 1;
        }
      }
    });

    workedDays = Math.round(workedDays * 100) / 100;
    paidDays = Math.round(paidDays * 100) / 100;

    return {
      totalRecords: activeLogRecords.length,
      calendarDaysElapsed: activeLogRecords.length,
      scheduledWorkingDays,
      fullPresentDays,
      presentCount: fullPresentDays,
      workedDays,
      lateCount,
      halfDayCount,
      paidLeaveCount,
      holidaysCount,
      paidDays,
      confirmedPaidDays: Math.max(0, Math.round((paidDays - provisionalInProgressDays) * 100) / 100),
      provisionalInProgressDays,
    };
  }, [showAllEmployeesView, myMonthlyCalendar, activeLogRecords]);

  const draftFilterEmployees = useMemo(() => {
    return employees
      .filter(e => !isOwnerOrCEO(e))
      .filter(e => draftDeptFilter === 'all' || String(e.department || '').trim().toLowerCase() === draftDeptFilter.toLowerCase())
      .sort((a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`));
  }, [employees, draftDeptFilter]);

  const activeMobileFilterCount = useMemo(() => {
    let c = 0;
    if (selectedDeptFilter !== 'all') c++;
    if (selectedEmpFilter !== 'all') c++;
    if (selectedStatusFilter !== 'all') c++;
    return c;
  }, [selectedDeptFilter, selectedEmpFilter, selectedStatusFilter]);

  const getStatusPillStyle = (statusStr: string): { dot: string; bg: string; color: string; border: string } => {
    if (statusStr === 'Present') {
      return { dot: '#16a34a', bg: '#f0fdf4', color: '#15803d', border: '#bbf7d0' };
    }
    if (statusStr === 'Late' || statusStr === 'Half Day' || statusStr === 'Unpaid Leave' || statusStr === 'Pending Leave' || statusStr === 'MU' || statusStr === 'Missed Punch-Out' || statusStr === 'Missing Punch') {
      return { dot: '#d97706', bg: '#fffbeb', color: '#b45309', border: '#fde68a' };
    }
    if (statusStr === 'Paid Leave') {
      return { dot: '#7c3aed', bg: '#f5f3ff', color: '#6d28d9', border: '#ddd6fe' };
    }
    if (statusStr === 'Holiday') {
      return { dot: '#2563eb', bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' };
    }
    return { dot: '#dc2626', bg: '#fef2f2', color: '#b91c1c', border: '#fecaca' };
  };

  const renderPlainStatus = (statusStr: string) => {
    const label = statusStr || 'Absent';
    const pill = getStatusPillStyle(label);
    return (
      <span
        data-testid="record-status"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          fontSize: '0.74rem',
          fontWeight: 700,
          color: pill.color,
          backgroundColor: pill.bg,
          border: `1px solid ${pill.border}`,
          padding: '3px 10px',
          borderRadius: '9999px',
          whiteSpace: 'nowrap'
        }}
      >
        <span
          style={{
            width: '6px',
            height: '6px',
            borderRadius: '50%',
            backgroundColor: pill.dot,
            display: 'inline-block',
            flexShrink: 0
          }}
        />
        <span>{label}</span>
      </span>
    );
  };

  const getWeekdayShort = (dateRaw?: string) => {
    const ymd = normalizeToYYYYMMDD(dateRaw);
    if (!ymd) return '';
    const [y, m, d] = ymd.split('-').map(Number);
    if (!y || !m || !d) return '';
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short' });
  };

  const formatShortHumanDate = (dateRaw?: string) => {
    const ymd = normalizeToYYYYMMDD(dateRaw);
    if (!ymd) return formatDateDDMMYYYY(dateRaw);
    const [y, m, d] = ymd.split('-').map(Number);
    if (!y || !m || !d) return formatDateDDMMYYYY(dateRaw);
    return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  const renderDesktopPunchInline = (
    type: 'Check-In' | 'Check-Out',
    timeVal: string | undefined,
    photoUrl: string | null,
    personName: string,
    recDate: string,
    hasCheckIn?: boolean,
    locationText?: string | null
  ) => {
    const isCheckIn = type === 'Check-In';
    const hasTime = Boolean(timeVal && timeVal !== '--:--' && String(timeVal).trim() !== '');
    if (!hasTime && !isCheckIn && hasCheckIn) {
      return (
        <span
          data-testid="record-checkout-time"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            fontSize: '0.82rem',
            fontWeight: 500,
            color: '#64748b'
          }}
        >
          <Clock size={14} color="#64748b" />
          <span>In Progress</span>
        </span>
      );
    }

    if (!hasTime) {
      return (
        <span
          data-testid={isCheckIn ? 'record-checkin-time' : 'record-checkout-time'}
          style={{ fontSize: '0.82rem', color: '#94a3b8', fontWeight: 500 }}
        >
          —
        </span>
      );
    }

    const formatted = formatAttendanceTime(timeVal!);
    const compactLoc = formatCompactLocation(locationText);

    return (
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
        {photoUrl ? (
          <button
            type="button"
            data-testid={isCheckIn ? 'checkin-photo-thumb' : 'checkout-photo-thumb'}
            onClick={(e) => {
              e.stopPropagation();
              setPreviewPhoto({
                url: photoUrl,
                title: `${personName} – ${type} Photo`,
                subtitle: formatDateDDMMYYYY(recDate),
                time: formatted,
                location: compactLoc || locationText || undefined
              });
            }}
            title={`View ${type} Photo`}
            style={{
              cursor: 'pointer',
              width: '32px',
              height: '32px',
              padding: 0,
              borderRadius: '6px',
              overflow: 'hidden',
              border: '1px solid #e2e8f0',
              backgroundColor: '#f8fafc',
              flexShrink: 0
            }}
          >
            <img src={photoUrl} alt={type} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
          </button>
        ) : null}
        <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', minWidth: 0 }}>
          <span
            data-testid={isCheckIn ? 'record-checkin-time' : 'record-checkout-time'}
            style={{
              fontSize: '0.82rem',
              fontWeight: 600,
              color: '#0f172a',
              whiteSpace: 'nowrap',
              lineHeight: 1.2
            }}
          >
            {formatted}
          </span>
          {compactLoc ? (
            <div
              data-testid={isCheckIn ? 'record-checkin-location' : 'record-checkout-location'}
              title={locationText || compactLoc}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '3px',
                fontSize: '0.7rem',
                color: '#64748b',
                marginTop: '2px',
                maxWidth: '170px',
                lineHeight: 1.2
              }}
            >
              <MapPin size={10} color="#64748b" style={{ flexShrink: 0 }} />
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap'
                }}
              >
                {compactLoc}
              </span>
            </div>
          ) : null}
        </div>
      </div>
    );
  };

  const renderRecordsResponsiveView = (records: any[], showEmployeeCol: boolean) => {
    if (records.length === 0) {
      return (
        <div
          data-testid="attendance-log-empty"
          style={{
            padding: '44px 16px',
            textAlign: 'center',
            backgroundColor: '#ffffff',
            borderRadius: '12px',
            border: '1px solid #e2e8f0'
          }}
        >
          <Calendar size={26} color="#94a3b8" style={{ margin: '0 auto 8px', display: 'block' }} />
          <div style={{ fontSize: '0.9rem', fontWeight: 600, color: '#0f172a', marginBottom: '4px' }}>
            No attendance records for {formatMonthDisplay(selectedMonth)}
          </div>
          <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
            {showEmployeeCol
              ? 'No employee punch records match your selected filters for this month.'
              : 'Punch in using Face Attendance to see your daily verified records and photos.'}
          </div>
        </div>
      );
    }

    // Paginate large log lists cleanly so thousands of DOM rows never block typing/clearing
    const totalLogEntries = records.length;
    const safePage = Math.min(logCurrentPage, Math.max(1, Math.ceil(totalLogEntries / logPageSize)));
    const pageStart = (safePage - 1) * logPageSize;
    const visibleRecords =
      totalLogEntries > logPageSize
        ? records.slice(pageStart, pageStart + logPageSize)
        : records;

    // Single-pass daily OT calculation (reused for both totals and visible rows — eliminates 3× redundant calls)
    const dailyOtByVisibleIdx: { otHrs: number; otAmount: number }[] = new Array(visibleRecords.length);
    let totalViewOtHoursRaw = 0;
    let totalViewOtAmountRaw = 0;
    for (let i = 0; i < records.length; i++) {
      const ot = getCachedRecordDailyOt(records[i]);
      totalViewOtHoursRaw += ot.otHrs;
      totalViewOtAmountRaw += ot.otAmount;
      if (i >= pageStart && i < pageStart + visibleRecords.length) {
        dailyOtByVisibleIdx[i - pageStart] = ot;
      }
    }
    const totalViewOtHours = Math.round(totalViewOtHoursRaw * 100) / 100;
    const totalViewOtAmount = Math.round(totalViewOtAmountRaw * 100) / 100;

    if (isMobileViewport) {
      return (
        <div
          data-testid="attendance-log-records-list"
          style={{
            backgroundColor: '#ffffff',
            borderRadius: '12px',
            border: '1px solid #e2e8f0',
            overflow: 'hidden'
          }}
        >
          {visibleRecords.map((rec, idx) => {
            const recDate = rec.date || rec.shiftDate;
            const recordKey = rec.id || `${rec.employeeId}_${recDate}`;
            const isExpanded = expandedRecordId === recordKey;
            const inPhoto = getRecordPhoto(rec, 'Check-In');
            const outPhoto = getRecordPhoto(rec, 'Check-Out');
            const inLocation = getRecordLocation(rec, 'Check-In');
            const outLocation = getRecordLocation(rec, 'Check-Out');
            const inLocCompact = formatCompactLocation(inLocation);
            const outLocCompact = formatCompactLocation(outLocation);
            const effStatus = resolveEffectiveRecordStatus(rec);
            const personName = showEmployeeCol ? (rec.employeeName || 'Employee') : (currentUser.name || 'You');
            const hasIn = Boolean(rec.checkIn && rec.checkIn !== '--:--' && String(rec.checkIn).trim() !== '');
            const hasOut = Boolean(rec.checkOut && rec.checkOut !== '--:--' && String(rec.checkOut).trim() !== '');
            const checkInDisplay = hasIn ? formatAttendanceTime(rec.checkIn) : '—';
            const checkOutDisplay = hasOut ? formatAttendanceTime(rec.checkOut) : (hasIn ? 'In Progress' : '—');
            const recDurations = formatRecordWorkingAndOtDurations(rec, { overtimePolicy });
            const workHrsDisplay = recDurations.workingMinutes > 0 ? recDurations.workingDuration : (hasIn && !hasOut ? 'In Progress' : '—');
            const dailyOt = dailyOtByVisibleIdx[idx] || { otHrs: 0, otAmount: 0 };

            return (
              <div
                key={recordKey}
                data-testid="attendance-log-record"
                onClick={() => setExpandedRecordId(prev => (prev === recordKey ? null : recordKey))}
                style={{
                  padding: '13px 14px',
                  borderBottom: idx < records.length - 1 ? '1px solid #f1f5f9' : 'none',
                  backgroundColor: '#ffffff',
                  cursor: 'pointer'
                }}
              >
                {/* Top Line: Primary Title & Expand Chevron */}
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
                  <div style={{ minWidth: 0 }}>
                    {showEmployeeCol ? (
                      <>
                        <div style={{ fontWeight: 700, fontSize: '0.9rem', color: '#0f172a', lineHeight: 1.3 }}>
                          {rec.employeeName}
                        </div>
                        <div style={{ fontSize: '0.76rem', color: '#64748b', marginTop: '1px' }}>
                          {rec.employeeId} · {rec.department || 'General'}
                        </div>
                      </>
                    ) : (
                      <div data-testid="record-date" style={{ fontWeight: 700, fontSize: '0.9rem', color: '#0f172a', lineHeight: 1.3 }}>
                        {formatShortHumanDate(recDate)} ({getWeekdayShort(recDate)})
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                    {!showEmployeeCol && renderPlainStatus(effStatus)}
                    <ChevronRight
                      size={16}
                      color="#94a3b8"
                      style={{
                        transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
                        transition: 'transform 0.15s ease'
                      }}
                    />
                  </div>
                </div>

                {/* Date & Status Line for All Employees Mobile View */}
                {showEmployeeCol && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px', fontSize: '0.78rem', color: '#334155' }}>
                    <span data-testid="record-date" style={{ fontWeight: 500, color: '#475569' }}>
                      {formatShortHumanDate(recDate)}
                    </span>
                    <span style={{ color: '#cbd5e1' }}>·</span>
                    {renderPlainStatus(effStatus)}
                  </div>
                )}

                {/* Compact Times & Working Hours Summary */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '4px 12px',
                    marginTop: '8px',
                    fontSize: '0.78rem',
                    color: '#475569'
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div>
                      <span style={{ color: '#64748b' }}>Check-in: </span>
                      <span data-testid="record-checkin-time" style={{ fontWeight: 600, color: '#0f172a' }}>
                        {checkInDisplay}
                      </span>
                    </div>
                    {inLocCompact ? (
                      <div
                        data-testid="record-checkin-location"
                        title={inLocation || inLocCompact}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '3px',
                          fontSize: '0.68rem',
                          color: '#64748b',
                          marginTop: '2px',
                          minWidth: 0
                        }}
                      >
                        <MapPin size={10} color="#64748b" style={{ flexShrink: 0 }} />
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap'
                          }}
                        >
                          {inLocCompact}
                        </span>
                      </div>
                    ) : null}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div>
                      <span style={{ color: '#64748b' }}>Check-out: </span>
                      <span
                        data-testid="record-checkout-time"
                        style={{
                          fontWeight: 600,
                          color: hasOut ? '#0f172a' : '#64748b',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                      >
                        {!hasOut && hasIn && <Clock size={12} color="#64748b" />}
                        {checkOutDisplay}
                      </span>
                    </div>
                    {outLocCompact ? (
                      <div
                        data-testid="record-checkout-location"
                        title={outLocation || outLocCompact}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '3px',
                          fontSize: '0.68rem',
                          color: '#64748b',
                          marginTop: '2px',
                          minWidth: 0
                        }}
                      >
                        <MapPin size={10} color="#64748b" style={{ flexShrink: 0 }} />
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap'
                          }}
                        >
                          {outLocCompact}
                        </span>
                      </div>
                    ) : null}
                  </div>
                  <div style={{ gridColumn: '1 / -1', marginTop: '2px' }}>
                    <span style={{ color: '#64748b' }}>Working Hours: </span>
                    <span data-testid="record-working-hours" style={{ fontWeight: 600, color: '#0f172a' }}>
                      {workHrsDisplay}
                    </span>
                  </div>
                </div>

                {/* Expandable Details on Tap */}
                {isExpanded && (
                  <div
                    data-testid="attendance-log-expanded-details"
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      marginTop: '10px',
                      paddingTop: '10px',
                      borderTop: '1px solid #f1f5f9',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px'
                    }}
                  >
                    {/* Photos Row */}
                    {(inPhoto || outPhoto) && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        {inPhoto && (
                          <button
                            type="button"
                            data-testid="checkin-photo-thumb"
                            onClick={() =>
                              setPreviewPhoto({
                                url: inPhoto,
                                title: `${personName} – Check-In Photo`,
                                subtitle: formatDateDDMMYYYY(recDate),
                                time: hasIn ? formatAttendanceTime(rec.checkIn) : undefined,
                                location: inLocCompact || inLocation || undefined
                              })
                            }
                            style={{
                              minHeight: '44px',
                              padding: '5px 10px 5px 6px',
                              borderRadius: '8px',
                              border: '1px solid #e2e8f0',
                              backgroundColor: '#f8fafc',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '8px',
                              cursor: 'pointer'
                            }}
                          >
                            <img
                              src={inPhoto}
                              alt="Check-In"
                              style={{ width: '32px', height: '32px', borderRadius: '6px', objectFit: 'cover' }}
                            />
                            <span style={{ fontSize: '0.76rem', fontWeight: 600, color: '#0f172a' }}>
                              Check-In Photo
                            </span>
                          </button>
                        )}
                        {outPhoto && (
                          <button
                            type="button"
                            data-testid="checkout-photo-thumb"
                            onClick={() =>
                              setPreviewPhoto({
                                url: outPhoto,
                                title: `${personName} – Check-Out Photo`,
                                subtitle: formatDateDDMMYYYY(recDate),
                                time: hasOut ? formatAttendanceTime(rec.checkOut) : undefined,
                                location: outLocCompact || outLocation || undefined
                              })
                            }
                            style={{
                              minHeight: '44px',
                              padding: '5px 10px 5px 6px',
                              borderRadius: '8px',
                              border: '1px solid #e2e8f0',
                              backgroundColor: '#f8fafc',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '8px',
                              cursor: 'pointer'
                            }}
                          >
                            <img
                              src={outPhoto}
                              alt="Check-Out"
                              style={{ width: '32px', height: '32px', borderRadius: '6px', objectFit: 'cover' }}
                            />
                            <span style={{ fontSize: '0.76rem', fontWeight: 600, color: '#0f172a' }}>
                              Check-Out Photo
                            </span>
                          </button>
                        )}
                      </div>
                    )}

                    {/* Expanded Metrics Grid */}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr',
                        gap: '6px 12px',
                        fontSize: '0.76rem',
                        color: '#475569'
                      }}
                    >
                      <div>
                        <span style={{ color: '#64748b' }}>Working Hours: </span>
                        <span style={{ fontWeight: 600, color: '#0f172a' }}>{workHrsDisplay}</span>
                      </div>
                      <div>
                        <span style={{ color: '#64748b' }}>OT Hours: </span>
                        <span style={{ fontWeight: 600, color: '#0f172a' }}>{dailyOt.otHrs > 0 ? formatHoursAndMinutes(dailyOt.otHrs) : '0h 00m'}</span>
                      </div>
                      <div>
                        <span style={{ color: '#64748b' }}>OT Amount: </span>
                        <span style={{ fontWeight: 600, color: '#0f172a' }}>{formatCurrency(dailyOt.otAmount)}</span>
                      </div>
                      <div>
                        <span style={{ color: '#64748b' }}>Method: </span>
                        <span data-testid="record-attendance-method" style={{ fontWeight: 700, color: '#0E7490' }}>
                          {(() => {
                            const empMatch = employees.find(e => e.employeeId === rec.employeeId || e.id === rec.employeeId);
                            const rawM = (rec as any).attendanceMethod || empMatch?.attendanceMethod || rec.method || 'Face Attendance';
                            if (rawM === 'Face Scan' || rawM === 'Face Recognition') return 'Face Attendance';
                            if (rawM === 'Biometric' || rawM === 'Biometric Device') return 'Biometric Fingerprint';
                            return rawM;
                          })()}
                        </span>
                      </div>
                      {(() => {
                        const recDateNorm = normalizeToYYYYMMDD(recDate) || recDate;
                        const matchedTrip = tripSessions.find(
                          t =>
                            ((rec as any).trackingSessionId && t.id === (rec as any).trackingSessionId) ||
                            (t.attendanceRecordId && t.attendanceRecordId === rec.id) ||
                            (String(t.employeeId || '').toLowerCase() === String(rec.employeeId || '').toLowerCase() &&
                              String(t.tripStartTime || '').slice(0, 10) === recDateNorm)
                        );
                        const empMatch = employees.find(e => e.employeeId === rec.employeeId || e.id === rec.employeeId);
                        const isTrackRow =
                          String((rec as any).attendanceMethod || empMatch?.attendanceMethod || '').toLowerCase() === 'tracking field' ||
                          Boolean(matchedTrip);
                        if (!isTrackRow) return null;
                        const kmVal = typeof (rec as any).travelKm === 'number'
                          ? (rec as any).travelKm
                          : (typeof matchedTrip?.totalKm === 'number' ? matchedTrip.totalKm : 0);
                        const trackStatus = (rec as any).trackingSessionStatus || matchedTrip?.status || (hasIn && !hasOut ? 'Active' : 'Completed');
                        const qualityVal = (rec as any).gpsQuality || matchedTrip?.gpsQuality || 'Partial GPS Data';
                        return (
                          <div
                            data-testid="mobile-tracking-field-summary"
                            style={{
                              gridColumn: '1 / -1',
                              marginTop: '4px',
                              padding: '8px 10px',
                              borderRadius: '10px',
                              backgroundColor: '#ECFEFF',
                              border: '1px solid #A5F3FC',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '6px'
                            }}
                          >
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', justifyContent: 'space-between' }}>
                              <span style={{ fontWeight: 700, color: '#0E7490', fontSize: '0.74rem' }}>
                                Travel: {kmVal.toFixed(2)} km • {trackStatus}
                              </span>
                              <span style={{ fontSize: '0.7rem', color: '#475569', fontWeight: 600 }}>
                                {qualityVal}
                              </span>
                            </div>
                            <button
                              type="button"
                              data-testid="attendance-log-view-route-btn"
                              onClick={() => {
                                const synthAssign: FieldAssignment = {
                                  id: matchedTrip?.id || rec.id,
                                  employeeId: rec.employeeId,
                                  employeeName: personName,
                                  department: rec.department || empMatch?.department || 'Operations',
                                  dutyType: 'Permanent Field',
                                  scheduleType: 'One Day',
                                  startDate: recDateNorm,
                                  endDate: recDateNorm,
                                  startTime: '09:00',
                                  endTime: '18:00',
                                  customerSiteName: matchedTrip?.customerSiteName || 'Tracking Field Duty',
                                  siteAddress: inLocation || matchedTrip?.startAddress || 'Punch In Location',
                                  purpose: 'Tracking Field Attendance Session',
                                  trackingRequired: true,
                                  travelKmRequired: true,
                                  attendanceType: 'Flexible Field Check-in',
                                  allowedRadiusMeters: 200,
                                  isPermanentField: true,
                                  status: trackStatus === 'Completed' ? 'Completed' : 'Active',
                                  createdAt: matchedTrip?.createdAt || new Date().toISOString(),
                                  updatedAt: matchedTrip?.updatedAt || new Date().toISOString(),
                                };
                                setInspectingRouteModal({ assignment: synthAssign, trip: matchedTrip });
                              }}
                              style={{
                                alignSelf: 'flex-start',
                                padding: '6px 12px',
                                borderRadius: '8px',
                                border: '1px solid #0E7490',
                                backgroundColor: '#FFFFFF',
                                color: '#0E7490',
                                fontSize: '0.74rem',
                                fontWeight: 700,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px'
                              }}
                            >
                              <Route size={13} />
                              <span>View Route</span>
                            </button>
                          </div>
                        );
                      })()}
                      {inLocation ? (
                        <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'flex-start', gap: '4px' }}>
                          <MapPin size={12} color="#64748b" style={{ flexShrink: 0, marginTop: '2px' }} />
                          <span>
                            <span style={{ color: '#64748b' }}>Punch-In Location: </span>
                            <span style={{ fontWeight: 600, color: '#0f172a' }}>{inLocCompact || inLocation}</span>
                          </span>
                        </div>
                      ) : null}
                      {outLocation ? (
                        <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'flex-start', gap: '4px' }}>
                          <MapPin size={12} color="#64748b" style={{ flexShrink: 0, marginTop: '2px' }} />
                          <span>
                            <span style={{ color: '#64748b' }}>Punch-Out Location: </span>
                            <span style={{ fontWeight: 600, color: '#0f172a' }}>{outLocCompact || outLocation}</span>
                          </span>
                        </div>
                      ) : null}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      );
    }

    // Desktop / Laptop Clean Apple-Style Table View
    return (
      <div
        data-testid="attendance-log-records-list"
        style={{
          border: '1px solid #e7ecf3',
          borderRadius: '14px',
          overflow: 'hidden',
          backgroundColor: '#ffffff',
          boxShadow: '0 1px 3px rgba(15, 23, 42, 0.04)'
        }}
      >
        <div style={{ overflowX: 'auto' }}>
          <table className="attendance-log-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
            <thead>
              <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left' }}>
                <th style={{ padding: '12px 14px', fontWeight: 700, color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap' }}>Date</th>
                {showEmployeeCol && (
                  <>
                    <th style={{ padding: '12px 14px', fontWeight: 700, color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap' }}>Employee</th>
                    <th style={{ padding: '12px 14px', fontWeight: 700, color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap' }}>Department</th>
                  </>
                )}
                <th style={{ padding: '12px 14px', fontWeight: 700, color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap' }}>Method</th>
                <th style={{ padding: '12px 14px', fontWeight: 700, color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap' }}>Check-In</th>
                <th style={{ padding: '12px 14px', fontWeight: 700, color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap' }}>Check-Out</th>
                <th style={{ padding: '12px 14px', fontWeight: 700, color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap', textAlign: 'right' }}>Working Hrs</th>
                <th style={{ padding: '12px 14px', fontWeight: 700, color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap', textAlign: 'right' }}>OT Hrs</th>
                <th style={{ padding: '12px 14px', fontWeight: 700, color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap', textAlign: 'right' }}>OT Amount</th>
                <th style={{ padding: '12px 14px', fontWeight: 700, color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap', minWidth: '250px' }}>Field Tracking</th>
                <th style={{ padding: '12px 14px', fontWeight: 700, color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap', textAlign: 'left' }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {visibleRecords.map((rec, idx) => {
                const recDate = rec.date || rec.shiftDate;
                const inPhoto = getRecordPhoto(rec, 'Check-In');
                const outPhoto = getRecordPhoto(rec, 'Check-Out');
                const inLocation = getRecordLocation(rec, 'Check-In');
                const outLocation = getRecordLocation(rec, 'Check-Out');
                const effStatus = resolveEffectiveRecordStatus(rec);
                const personName = showEmployeeCol ? (rec.employeeName || 'Employee') : (currentUser.name || 'You');
                const hasIn = Boolean(rec.checkIn && rec.checkIn !== '--:--' && String(rec.checkIn).trim() !== '');
                const dailyOt = dailyOtByVisibleIdx[idx] || { otHrs: 0, otAmount: 0 };

                return (
                  <tr
                    key={rec.id || `${rec.employeeId}_${recDate}`}
                    data-testid="attendance-log-record"
                    style={{
                      borderBottom: '1px solid #f1f5f9',
                      backgroundColor: '#ffffff'
                    }}
                  >
                    {/* Date */}
                    <td style={{ padding: '11px 16px', whiteSpace: 'nowrap' }}>
                      <div data-testid="record-date" style={{ fontWeight: 600, color: '#0f172a', fontSize: '0.84rem' }}>
                        {formatDateDDMMYYYY(recDate)}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '1px' }}>
                        {getWeekdayShort(recDate)}
                      </div>
                    </td>

                    {/* Employee & Department */}
                    {showEmployeeCol && (
                      <>
                        <td style={{ padding: '11px 16px', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                            <div
                              style={{
                                width: '32px',
                                height: '32px',
                                borderRadius: '50%',
                                backgroundColor: '#f1f5f9',
                                border: '1px solid #e2e8f0',
                                color: '#334155',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontWeight: 600,
                                fontSize: '0.72rem',
                                flexShrink: 0
                              }}
                            >
                              {(rec.employeeName || 'EM').substring(0, 2).toUpperCase()}
                            </div>
                            <div>
                              <div style={{ fontWeight: 600, color: '#0f172a', fontSize: '0.84rem' }}>
                                {rec.employeeName}
                              </div>
                              <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '1px' }}>
                                {rec.employeeId}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td style={{ padding: '11px 16px', whiteSpace: 'nowrap', color: '#334155', fontSize: '0.8rem', fontWeight: 500 }}>
                          {rec.department || 'General'}
                        </td>
                      </>
                    )}

                    {/* Attendance Method */}
                    <td style={{ padding: '11px 14px', whiteSpace: 'nowrap' }}>
                      {(() => {
                        const empMatch = employees.find(e => e.employeeId === rec.employeeId || e.id === rec.employeeId);
                        const rawMethod = (rec as any).attendanceMethod || empMatch?.attendanceMethod || rec.method || 'Face Attendance';
                        const normalizedLabel =
                          rawMethod === 'Face Scan' || rawMethod === 'Face Recognition'
                            ? 'Face Attendance'
                            : rawMethod === 'Biometric' || rawMethod === 'Biometric Device'
                              ? 'Biometric Fingerprint'
                              : rawMethod;
                        const isTrack = normalizedLabel === 'Tracking Field';
                        const isFlex = normalizedLabel === 'Flexible';
                        return (
                          <span
                            data-testid="record-attendance-method"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              padding: '3px 9px',
                              borderRadius: '9999px',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              backgroundColor: isTrack ? '#ECFEFF' : isFlex ? '#EEF2FF' : '#F8FAFC',
                              color: isTrack ? '#0E7490' : isFlex ? '#4338CA' : '#475569',
                              border: `1px solid ${isTrack ? '#A5F3FC' : isFlex ? '#C7D2FE' : '#E2E8F0'}`,
                            }}
                          >
                            {normalizedLabel}
                          </span>
                        );
                      })()}
                    </td>

                    {/* Check-In */}
                    <td style={{ padding: '11px 16px', whiteSpace: 'nowrap' }}>
                      {renderDesktopPunchInline('Check-In', rec.checkIn, inPhoto, personName, recDate, hasIn, inLocation)}
                    </td>

                    {/* Check-Out */}
                    <td style={{ padding: '11px 16px', whiteSpace: 'nowrap' }}>
                      {renderDesktopPunchInline('Check-Out', rec.checkOut, outPhoto, personName, recDate, hasIn, outLocation)}
                    </td>

                    {/* Working Hours */}
                    <td
                      data-testid="record-working-hours"
                      title={formatRecordWorkingAndOtDurations(rec).workingDuration}
                      style={{ padding: '11px 14px', whiteSpace: 'nowrap', color: '#334155', fontWeight: 600, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
                    >
                      {formatRecordWorkingAndOtDurations(rec).workingDuration}
                    </td>

                    {/* Daily OT Hours */}
                    <td
                      title={dailyOt.otHrs > 0 ? formatHoursAndMinutes(dailyOt.otHrs) : undefined}
                      style={{ padding: '11px 14px', whiteSpace: 'nowrap', fontWeight: 500, color: dailyOt.otHrs > 0 ? '#0E7490' : '#64748b', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
                    >
                      {dailyOt.otHrs > 0 ? formatHoursAndMinutes(dailyOt.otHrs) : '0h 00m'}
                    </td>

                    {/* Daily OT Amount */}
                    <td style={{ padding: '11px 14px', whiteSpace: 'nowrap', fontWeight: 600, color: dailyOt.otAmount > 0 ? '#0f172a' : '#64748b', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                      {formatCurrency(dailyOt.otAmount)}
                    </td>

                    {/* Field Tracking (Tracking Field rows only) */}
                    <td style={{ padding: '11px 14px', whiteSpace: 'nowrap', minWidth: '250px' }}>
                      {(() => {
                        const recDateNorm = normalizeToYYYYMMDD(recDate) || recDate;
                        const matchedTrip = tripSessions.find(
                          t =>
                            ((rec as any).trackingSessionId && t.id === (rec as any).trackingSessionId) ||
                            (t.attendanceRecordId && t.attendanceRecordId === rec.id) ||
                            (String(t.employeeId || '').toLowerCase() === String(rec.employeeId || '').toLowerCase() &&
                              String(t.tripStartTime || '').slice(0, 10) === recDateNorm)
                        );
                        const empMatch = employees.find(e => e.employeeId === rec.employeeId || e.id === rec.employeeId);
                        const isTrackRow =
                          String((rec as any).attendanceMethod || empMatch?.attendanceMethod || '').toLowerCase() === 'tracking field' ||
                          Boolean(matchedTrip);
                        if (!isTrackRow) {
                          return <span style={{ color: '#cbd5e1', fontSize: '0.8rem' }}>—</span>;
                        }
                        const kmVal = typeof (rec as any).travelKm === 'number'
                          ? (rec as any).travelKm
                          : (typeof matchedTrip?.totalKm === 'number' ? matchedTrip.totalKm : 0);
                        const trackStatus = (rec as any).trackingSessionStatus || matchedTrip?.status || (hasIn && !rec.checkOut ? 'Active' : 'Completed');
                        const qualityVal = (rec as any).gpsQuality || matchedTrip?.gpsQuality || 'Partial GPS Data';
                        return (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: '12px',
                              width: '100%'
                            }}
                          >
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div
                                data-testid="record-travel-km"
                                style={{
                                  fontWeight: 700,
                                  color: '#0f172a',
                                  fontSize: '0.80rem',
                                  fontVariantNumeric: 'tabular-nums',
                                  lineHeight: 1.25
                                }}
                              >
                                {kmVal.toFixed(2)} km
                              </div>
                              <div
                                title={`${trackStatus} • ${qualityVal}`}
                                style={{
                                  fontSize: '0.69rem',
                                  color: '#64748b',
                                  marginTop: '2px',
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  maxWidth: '150px'
                                }}
                              >
                                {trackStatus} • {qualityVal}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="attendance-route-btn"
                              data-testid="attendance-log-view-route-btn"
                              onClick={() => {
                                const synthAssign: FieldAssignment = {
                                  id: matchedTrip?.id || rec.id,
                                  employeeId: rec.employeeId,
                                  employeeName: personName,
                                  department: rec.department || empMatch?.department || 'Operations',
                                  dutyType: 'Permanent Field',
                                  scheduleType: 'One Day',
                                  startDate: recDateNorm,
                                  endDate: recDateNorm,
                                  startTime: '09:00',
                                  endTime: '18:00',
                                  customerSiteName: matchedTrip?.customerSiteName || 'Tracking Field Duty',
                                  siteAddress: inLocation || matchedTrip?.startAddress || 'Punch In Location',
                                  purpose: 'Tracking Field Attendance Session',
                                  trackingRequired: true,
                                  travelKmRequired: true,
                                  attendanceType: 'Flexible Field Check-in',
                                  allowedRadiusMeters: 200,
                                  isPermanentField: true,
                                  status: trackStatus === 'Completed' ? 'Completed' : 'Active',
                                  createdAt: matchedTrip?.createdAt || new Date().toISOString(),
                                  updatedAt: matchedTrip?.updatedAt || new Date().toISOString(),
                                };
                                setInspectingRouteModal({ assignment: synthAssign, trip: matchedTrip });
                              }}
                              style={{
                                height: '30px',
                                padding: '0 10px',
                                borderRadius: '8px',
                                border: '1px solid #A5F3FC',
                                backgroundColor: '#ECFEFF',
                                color: '#0E7490',
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '5px',
                                flexShrink: 0,
                                whiteSpace: 'nowrap'
                              }}
                            >
                              <Route size={12} />
                              <span>View Route</span>
                            </button>
                          </div>
                        );
                      })()}
                    </td>

                    {/* Status (Plain text + tiny indicator dot) */}
                    <td style={{ padding: '11px 16px', whiteSpace: 'nowrap' }}>
                      {renderPlainStatus(effStatus)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr style={{ backgroundColor: '#f8fafc', borderTop: '1px solid #e2e8f0' }}>
                <td colSpan={showEmployeeCol ? 7 : 5} style={{ padding: '10px 16px', fontWeight: 600, color: '#334155', fontSize: '0.78rem' }}>
                  Total OT Hours: {formatHoursAndMinutes(totalViewOtHours)}
                </td>
                <td colSpan={4} style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 600, color: '#0f172a', fontSize: '0.8rem' }}>
                  Total OT Amount: {formatCurrency(totalViewOtAmount)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        {totalLogEntries > 25 && (
          <StandardTablePagination
            currentPage={safePage}
            totalEntries={totalLogEntries}
            pageSize={logPageSize}
            onPageChange={setLogCurrentPage}
            onPageSizeChange={setLogPageSize}
            pageSizeOptions={[10, 25, 50]}
          />
        )}
      </div>
    );
  };

  const renderMonthlyActivityCard = (isDedicatedLogPage: boolean) => (
    <div
      data-testid={isDedicatedLogPage ? 'attendance-log-card' : 'monthly-activity-card'}
      className={isDedicatedLogPage ? 'attendance-log-card' : 'face-attendance-activity-card'}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: isMobileViewport ? '12px' : '16px'
      }}
    >
      {/* Top Bar: Month Picker + Employee Scope Switcher */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            data-testid="month-prev-btn"
            onClick={handlePrevMonth}
            title="Previous Month"
            aria-label="Previous Month"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              minWidth: isMobileViewport ? '44px' : '36px',
              minHeight: isMobileViewport ? '44px' : '36px',
              borderRadius: '8px',
              border: '1px solid #e2e8f0',
              backgroundColor: '#ffffff',
              color: '#334155',
              cursor: 'pointer'
            }}
          >
            <ChevronLeft size={16} />
          </button>

          <div
            data-testid="month-display"
            style={{
              minHeight: isMobileViewport ? '44px' : '36px',
              padding: '0 14px',
              borderRadius: '8px',
              backgroundColor: '#ffffff',
              border: '1px solid #e2e8f0',
              color: '#0f172a',
              fontSize: '0.84rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: '7px'
            }}
          >
            <Calendar size={14} color="#64748b" />
            <span>{formatMonthDisplay(selectedMonth)}</span>
          </div>

          <button
            type="button"
            data-testid="month-next-btn"
            onClick={handleNextMonth}
            title="Next Month"
            aria-label="Next Month"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              minWidth: isMobileViewport ? '44px' : '36px',
              minHeight: isMobileViewport ? '44px' : '36px',
              borderRadius: '8px',
              border: '1px solid #e2e8f0',
              backgroundColor: '#ffffff',
              color: '#334155',
              cursor: 'pointer'
            }}
          >
            <ChevronRight size={16} />
          </button>
        </div>

        {(isHrOrAdmin || isCEO) ? (
          isCEO ? (
            <div
              style={{
                minHeight: isMobileViewport ? '44px' : '36px',
                padding: '0 14px',
                borderRadius: '8px',
                border: '1px solid #e2e8f0',
                backgroundColor: '#ffffff',
                color: '#0f172a',
                fontSize: '0.8rem',
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <Users size={14} color="#64748b" />
              <span>All Employees ({totalScopeEmployees})</span>
            </div>
          ) : (
            <div
              style={{
                display: 'inline-flex',
                backgroundColor: '#f1f5f9',
                padding: '3px',
                borderRadius: '10px',
                border: '1px solid #e2e8f0'
              }}
            >
              <button
                type="button"
                onClick={() => setActivityViewTab('all')}
                style={{
                  minHeight: isMobileViewport ? '38px' : '30px',
                  padding: '0 12px',
                  borderRadius: '7px',
                  border: 'none',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                  backgroundColor: activityViewTab === 'all' ? '#ffffff' : 'transparent',
                  color: activityViewTab === 'all' ? '#0f172a' : '#64748b',
                  boxShadow: activityViewTab === 'all' ? '0 1px 2px rgba(0,0,0,0.06)' : 'none'
                }}
              >
                <Users size={13} />
                <span>All Employees ({totalScopeEmployees})</span>
              </button>
              <button
                type="button"
                onClick={() => setActivityViewTab('my')}
                style={{
                  minHeight: isMobileViewport ? '38px' : '30px',
                  padding: '0 12px',
                  borderRadius: '7px',
                  border: 'none',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                  backgroundColor: activityViewTab === 'my' ? '#ffffff' : 'transparent',
                  color: activityViewTab === 'my' ? '#0f172a' : '#64748b',
                  boxShadow: activityViewTab === 'my' ? '0 1px 2px rgba(0,0,0,0.06)' : 'none'
                }}
              >
                <User size={13} />
                <span>My Attendance ({myMonthlyRecords.length})</span>
              </button>
            </div>
          )
        ) : (
          <span
            data-testid="attendance-log-count-badge"
            style={{
              backgroundColor: '#ffffff',
              color: '#334155',
              padding: '6px 12px',
              borderRadius: '8px',
              fontSize: '0.78rem',
              fontWeight: 600,
              border: '1px solid #e2e8f0'
            }}
          >
            {myMonthlyRecords.length} {myMonthlyRecords.length === 1 ? 'Record' : 'Records'}
          </span>
        )}
      </div>

      {/* Unified Summary Section (6 Unambiguous Metrics on Desktop, 2x3 Grid on Mobile) */}
      <div
        data-testid="attendance-log-summary"
        style={{
          display: 'grid',
          gridTemplateColumns: isMobileViewport ? 'repeat(2, 1fr)' : 'repeat(6, 1fr)',
          backgroundColor: '#ffffff',
          borderRadius: '12px',
          border: '1px solid #e2e8f0',
          overflow: 'hidden'
        }}
      >
        {/* 1. Scheduled Working Days & Calendar Days */}
        <div
          style={{
            padding: isMobileViewport ? '12px 14px' : '14px 16px',
            borderRight: '1px solid #f1f5f9',
            borderBottom: isMobileViewport ? '1px solid #f1f5f9' : 'none',
            display: 'flex',
            alignItems: 'center',
            gap: '10px'
          }}
        >
          {!isMobileViewport && <Calendar size={18} color="#64748b" />}
          <div>
            <div style={{ fontSize: '0.72rem', fontWeight: 600, color: '#64748b' }}>Scheduled Working Days</div>
            <div
              data-testid="summary-scheduled-working-days"
              style={{ fontSize: isMobileViewport ? '1.15rem' : '1.3rem', fontWeight: 700, color: '#0f172a', marginTop: '2px' }}
            >
              {activeSummaryStats.scheduledWorkingDays}
            </div>
            <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '1px' }}>
              Calendar Days: <strong data-testid="summary-total-records">{activeSummaryStats.calendarDaysElapsed}</strong>
            </div>
          </div>
        </div>

        {/* 2. Full Present Days & Half Day */}
        <div
          style={{
            padding: isMobileViewport ? '12px 14px' : '14px 16px',
            borderRight: isMobileViewport ? 'none' : '1px solid #f1f5f9',
            borderBottom: isMobileViewport ? '1px solid #f1f5f9' : 'none',
            display: 'flex',
            alignItems: 'center',
            gap: '10px'
          }}
        >
          {!isMobileViewport && <CheckCircle2 size={18} color="#64748b" />}
          <div>
            <div style={{ fontSize: '0.72rem', fontWeight: 600, color: '#64748b' }}>Full Present Days</div>
            <div
              data-testid="summary-present"
              style={{ fontSize: isMobileViewport ? '1.15rem' : '1.3rem', fontWeight: 700, color: '#0f172a', marginTop: '2px' }}
            >
              {activeSummaryStats.fullPresentDays}
            </div>
            <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '1px' }}>
              Half Day: <strong data-testid="summary-halfday">{activeSummaryStats.halfDayCount}</strong>
              {activeSummaryStats.lateCount > 0 && (
                <span> · Late: <strong data-testid="summary-late">{activeSummaryStats.lateCount}</strong></span>
              )}
            </div>
          </div>
        </div>

        {/* 3. Worked Days (Worked-day equivalent) */}
        <div
          style={{
            padding: isMobileViewport ? '12px 14px' : '14px 16px',
            borderRight: '1px solid #f1f5f9',
            borderBottom: isMobileViewport ? '1px solid #f1f5f9' : 'none',
            display: 'flex',
            alignItems: 'center',
            gap: '10px'
          }}
        >
          {!isMobileViewport && <Clock size={18} color="#64748b" />}
          <div>
            <div style={{ fontSize: '0.72rem', fontWeight: 600, color: '#64748b' }}>Worked Days</div>
            <div
              data-testid="summary-worked-days"
              style={{ fontSize: isMobileViewport ? '1.15rem' : '1.3rem', fontWeight: 700, color: '#0f172a', marginTop: '2px' }}
            >
              {activeSummaryStats.workedDays} <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#64748b' }}>/ {activeSummaryStats.scheduledWorkingDays}</span>
            </div>
            <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '1px' }}>
              {activeSummaryStats.fullPresentDays} Full + {activeSummaryStats.halfDayCount * 0.5} Half
            </div>
          </div>
        </div>

        {/* 4. Paid Leave */}
        <div
          style={{
            padding: isMobileViewport ? '12px 14px' : '14px 16px',
            borderRight: isMobileViewport ? 'none' : '1px solid #f1f5f9',
            borderBottom: isMobileViewport ? '1px solid #f1f5f9' : 'none',
            display: 'flex',
            alignItems: 'center',
            gap: '10px'
          }}
        >
          {!isMobileViewport && <Calendar size={18} color="#64748b" />}
          <div>
            <div style={{ fontSize: '0.72rem', fontWeight: 600, color: '#64748b' }}>Paid Leave</div>
            <div
              data-testid="summary-paid-leave"
              style={{ fontSize: isMobileViewport ? '1.15rem' : '1.3rem', fontWeight: 700, color: '#0f172a', marginTop: '2px' }}
            >
              {activeSummaryStats.paidLeaveCount}
            </div>
            <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '1px' }}>
              Approved Leave
            </div>
          </div>
        </div>

        {/* 5. Holidays */}
        <div
          style={{
            padding: isMobileViewport ? '12px 14px' : '14px 16px',
            borderRight: '1px solid #f1f5f9',
            display: 'flex',
            alignItems: 'center',
            gap: '10px'
          }}
        >
          {!isMobileViewport && <Calendar size={18} color="#64748b" />}
          <div>
            <div style={{ fontSize: '0.72rem', fontWeight: 600, color: '#64748b' }}>Holidays</div>
            <div
              data-testid="summary-holidays"
              style={{ fontSize: isMobileViewport ? '1.15rem' : '1.3rem', fontWeight: 700, color: '#0f172a', marginTop: '2px' }}
            >
              {activeSummaryStats.holidaysCount}
            </div>
            <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '1px' }}>
              Week Off &amp; Holidays
            </div>
          </div>
        </div>

        {/* 6. Paid Days */}
        <div
          style={{
            padding: isMobileViewport ? '12px 14px' : '14px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px'
          }}
        >
          {!isMobileViewport && <Users size={18} color="#64748b" />}
          <div>
            <div style={{ fontSize: '0.72rem', fontWeight: 600, color: '#64748b' }}>Paid Days</div>
            <div
              data-testid="summary-paid-days"
              style={{ fontSize: isMobileViewport ? '1.15rem' : '1.3rem', fontWeight: 700, color: '#0f172a', marginTop: '2px' }}
            >
              {activeSummaryStats.paidDays} <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#64748b' }}>/ {activeSummaryStats.calendarDaysElapsed}</span>
            </div>
            <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '1px' }}>
              {activeSummaryStats.provisionalInProgressDays > 0 ? 'Provisional (In Progress)' : 'Eligible Paid Days'}
            </div>
          </div>
        </div>
      </div>

      {/* Search & Filters Section */}
      {showAllEmployeesView && (
        isMobileViewport ? (
          /* Mobile: Full-width search + Compact Filters button opening bottom sheet */
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
              <Search size={15} color="#94a3b8" style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }} />
              <input
                type="text"
                placeholder="Search employee, ID, or dept..."
                value={staffSearchQuery}
                onChange={(e) => setStaffSearchQuery(e.target.value)}
                style={{
                  width: '100%',
                  minHeight: '44px',
                  padding: '0 12px 0 36px',
                  borderRadius: '10px',
                  border: '1px solid #e2e8f0',
                  backgroundColor: '#ffffff',
                  fontSize: '0.84rem',
                  color: '#0f172a',
                  outline: 'none',
                  boxSizing: 'border-box'
                }}
              />
            </div>

            <button
              type="button"
              data-testid="mobile-filters-btn"
              onClick={() => {
                setDraftDeptFilter(selectedDeptFilter);
                setDraftEmpFilter(selectedEmpFilter);
                setDraftStatusFilter(selectedStatusFilter);
                setIsMobileFilterSheetOpen(true);
              }}
              style={{
                minHeight: '44px',
                padding: '0 14px',
                borderRadius: '10px',
                border: '1px solid #e2e8f0',
                backgroundColor: '#ffffff',
                color: '#0f172a',
                fontSize: '0.82rem',
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                cursor: 'pointer',
                flexShrink: 0
              }}
            >
              <SlidersHorizontal size={15} color="#475569" />
              <span>Filters</span>
              {activeMobileFilterCount > 0 && (
                <span
                  style={{
                    width: '18px',
                    height: '18px',
                    borderRadius: '50%',
                    backgroundColor: '#0e7490',
                    color: '#ffffff',
                    fontSize: '0.68rem',
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                >
                  {activeMobileFilterCount}
                </span>
              )}
            </button>
          </div>
        ) : (
          /* Desktop: Clean 4-column inline filter row */
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1.5fr 1fr 1fr 0.8fr',
              gap: '10px'
            }}
          >
            <div style={{ position: 'relative' }}>
              <Search size={15} color="#94a3b8" style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }} />
              <input
                type="text"
                placeholder="Search employee name, ID, or department..."
                value={staffSearchQuery}
                onChange={(e) => setStaffSearchQuery(e.target.value)}
                style={{
                  width: '100%',
                  height: '38px',
                  padding: '0 12px 0 36px',
                  borderRadius: '8px',
                  border: '1px solid #e2e8f0',
                  backgroundColor: '#ffffff',
                  fontSize: '0.8rem',
                  color: '#0f172a',
                  outline: 'none',
                  boxSizing: 'border-box'
                }}
              />
            </div>

            <select
              value={selectedDeptFilter}
              onChange={(e) => {
                setSelectedDeptFilter(e.target.value);
                setSelectedEmpFilter('all');
              }}
              style={{
                width: '100%',
                height: '38px',
                padding: '0 10px',
                borderRadius: '8px',
                border: '1px solid #e2e8f0',
                backgroundColor: '#ffffff',
                fontSize: '0.8rem',
                fontWeight: 500,
                color: '#0f172a',
                outline: 'none'
              }}
            >
              <option value="all">All Departments</option>
              {availableDepartments.map(dept => (
                <option key={dept} value={dept}>{dept}</option>
              ))}
            </select>

            <select
              value={selectedEmpFilter}
              onChange={(e) => setSelectedEmpFilter(e.target.value)}
              style={{
                width: '100%',
                height: '38px',
                padding: '0 10px',
                borderRadius: '8px',
                border: '1px solid #e2e8f0',
                backgroundColor: '#ffffff',
                fontSize: '0.8rem',
                fontWeight: 500,
                color: '#0f172a',
                outline: 'none'
              }}
            >
              <option value="all">All Employees ({totalScopeEmployees})</option>
              {availableFilterEmployees.map(emp => (
                <option key={emp.employeeId} value={emp.employeeId}>
                  {emp.firstName} {emp.lastName} ({emp.employeeId})
                </option>
              ))}
            </select>

            <select
              value={selectedStatusFilter}
              onChange={(e) => setSelectedStatusFilter(e.target.value)}
              style={{
                width: '100%',
                height: '38px',
                padding: '0 10px',
                borderRadius: '8px',
                border: '1px solid #e2e8f0',
                backgroundColor: '#ffffff',
                fontSize: '0.8rem',
                fontWeight: 500,
                color: '#0f172a',
                outline: 'none'
              }}
            >
              <option value="all">All Status</option>
              <option value="Present">Present</option>
              <option value="Half Day">Half Day</option>
              <option value="Paid Leave">Paid Leave</option>
              <option value="Late">Late</option>
              <option value="Holiday">Holiday</option>
              <option value="Absent">Absent</option>
            </select>
          </div>
        )
      )}

      {/* Attendance Log Records (Table on Desktop/Laptop, Compact Expandable Rows on Mobile) */}
      {showAllEmployeesView
        ? renderRecordsResponsiveView(filteredAllStaffMonthlyRecords, true)
        : renderRecordsResponsiveView(myMonthlyRecords, false)}

      {/* Mobile Filter Bottom Sheet */}
      {isMobileFilterSheetOpen && (
        <div
          data-testid="mobile-filter-sheet-overlay"
          onClick={() => setIsMobileFilterSheetOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 99998,
            backgroundColor: 'rgba(15, 23, 42, 0.4)',
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center'
          }}
        >
          <div
            data-testid="mobile-filter-sheet"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '500px',
              backgroundColor: '#ffffff',
              borderTopLeftRadius: '18px',
              borderTopRightRadius: '18px',
              padding: '16px 16px calc(18px + env(safe-area-inset-bottom, 0px))',
              boxShadow: '0 -10px 25px rgba(15, 23, 42, 0.12)',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: '0.95rem', fontWeight: 700, color: '#0f172a' }}>Filter Attendance</span>
              <button
                type="button"
                onClick={() => setIsMobileFilterSheetOpen(false)}
                aria-label="Close filters"
                style={{
                  width: '44px',
                  height: '44px',
                  marginRight: '-8px',
                  border: 'none',
                  background: 'transparent',
                  color: '#64748b',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer'
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <label style={{ fontSize: '0.76rem', fontWeight: 600, color: '#475569' }}>Department</label>
              <select
                value={draftDeptFilter}
                onChange={(e) => {
                  setDraftDeptFilter(e.target.value);
                  setDraftEmpFilter('all');
                }}
                style={{
                  width: '100%',
                  minHeight: '44px',
                  padding: '0 12px',
                  borderRadius: '10px',
                  border: '1px solid #e2e8f0',
                  backgroundColor: '#ffffff',
                  fontSize: '0.84rem',
                  color: '#0f172a',
                  outline: 'none'
                }}
              >
                <option value="all">All Departments</option>
                {availableDepartments.map(dept => (
                  <option key={dept} value={dept}>{dept}</option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <label style={{ fontSize: '0.76rem', fontWeight: 600, color: '#475569' }}>Employee</label>
              <select
                value={draftEmpFilter}
                onChange={(e) => setDraftEmpFilter(e.target.value)}
                style={{
                  width: '100%',
                  minHeight: '44px',
                  padding: '0 12px',
                  borderRadius: '10px',
                  border: '1px solid #e2e8f0',
                  backgroundColor: '#ffffff',
                  fontSize: '0.84rem',
                  color: '#0f172a',
                  outline: 'none'
                }}
              >
                <option value="all">All Employees ({draftFilterEmployees.length})</option>
                {draftFilterEmployees.map(emp => (
                  <option key={emp.employeeId} value={emp.employeeId}>
                    {emp.firstName} {emp.lastName} ({emp.employeeId})
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <label style={{ fontSize: '0.76rem', fontWeight: 600, color: '#475569' }}>Status</label>
              <select
                value={draftStatusFilter}
                onChange={(e) => setDraftStatusFilter(e.target.value)}
                style={{
                  width: '100%',
                  minHeight: '44px',
                  padding: '0 12px',
                  borderRadius: '10px',
                  border: '1px solid #e2e8f0',
                  backgroundColor: '#ffffff',
                  fontSize: '0.84rem',
                  color: '#0f172a',
                  outline: 'none'
                }}
              >
                <option value="all">All Status</option>
                <option value="Present">Present</option>
                <option value="Half Day">Half Day</option>
                <option value="Paid Leave">Paid Leave</option>
                <option value="Late">Late</option>
                <option value="Holiday">Holiday</option>
                <option value="Absent">Absent</option>
              </select>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginTop: '4px' }}>
              <button
                type="button"
                data-testid="mobile-filter-clear-btn"
                onClick={() => {
                  setSelectedDeptFilter('all');
                  setSelectedEmpFilter('all');
                  setSelectedStatusFilter('all');
                  setDraftDeptFilter('all');
                  setDraftEmpFilter('all');
                  setDraftStatusFilter('all');
                  setIsMobileFilterSheetOpen(false);
                }}
                style={{
                  minHeight: '44px',
                  borderRadius: '10px',
                  border: '1px solid #e2e8f0',
                  backgroundColor: '#ffffff',
                  color: '#334155',
                  fontSize: '0.84rem',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Clear
              </button>
              <button
                type="button"
                data-testid="mobile-filter-apply-btn"
                onClick={() => {
                  setSelectedDeptFilter(draftDeptFilter);
                  setSelectedEmpFilter(draftEmpFilter);
                  setSelectedStatusFilter(draftStatusFilter);
                  setIsMobileFilterSheetOpen(false);
                }}
                style={{
                  minHeight: '44px',
                  borderRadius: '10px',
                  border: 'none',
                  backgroundColor: '#0e7490',
                  color: '#ffffff',
                  fontSize: '0.84rem',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Apply
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div data-testid={mode === 'log' ? 'attendance-log-page' : 'daily-attendance-page'}>
      {/* Minimal Header */}
      <div className="page-header face-attendance-minimal-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: isMobileViewport ? '10px' : '14px' }}>
        <div className="page-title-group" style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          {mode === 'log' && !isMobileViewport && (
            <div
              style={{
                width: '38px',
                height: '38px',
                borderRadius: '10px',
                backgroundColor: '#f8fafc',
                border: '1px solid #e2e8f0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#0e7490',
                flexShrink: 0
              }}
            >
              <Calendar size={18} />
            </div>
          )}
          <div>
            <h1 style={{ fontSize: isMobileViewport ? '1.1rem' : '1.25rem', fontWeight: 700, color: '#0f172a', margin: 0, letterSpacing: '-0.02em' }}>
              {mode === 'log' ? 'Attendance Log' : 'Face Attendance'}
            </h1>
            {mode === 'log' && (
              <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '2px' }}>
                Employee check-in and check-out records
              </div>
            )}
          </div>
        </div>
      </div>

      {mode === 'log' ? (
        /* SEPARATE ATTENDANCE LOG PAGE */
        renderMonthlyActivityCard(true)
      ) : (
        /* DAILY ATTENDANCE PAGE — APPLE-INSPIRED MINIMAL CAMERA-FIRST EXPERIENCE */
        <div
          className="face-attendance-grid"
          style={{
            display: 'flex',
            justifyContent: 'center',
            width: '100%',
            paddingBottom: isMobileViewport ? '24px' : '16px'
          }}
        >
          <div
            className="face-attendance-scanner-card"
            style={{
              width: '100%',
              maxWidth: '440px',
              margin: '0 auto',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px'
            }}
          >
            {committedPunchSummary ? (
              /* ATTENDANCE SUCCESS SCREEN (Punch In Successful / Punch Out Successful) */
              <div
                data-testid="one-click-punch-success-card"
                style={{
                  backgroundColor: '#FFFFFF',
                  borderRadius: '18px',
                  border: '1px solid #E5E7EB',
                  boxShadow: '0 2px 8px rgba(23, 33, 44, 0.04)',
                  padding: isMobileViewport ? '18px 16px' : '22px 20px'
                }}
              >
                <div
                  style={{
                    backgroundColor: '#F0FDF4',
                    border: '1px solid #DCFCE7',
                    borderRadius: '16px',
                    padding: isMobileViewport ? '20px 14px 16px' : '24px 18px 18px',
                    textAlign: 'center'
                  }}
                >
                  <div
                    style={{
                      width: '54px',
                      height: '54px',
                      borderRadius: '50%',
                      backgroundColor: '#DCFCE7',
                      color: '#16A34A',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      margin: '0 auto 12px'
                    }}
                  >
                    <CheckCircle2 size={28} />
                  </div>

                  <h2
                    style={{
                      margin: 0,
                      fontSize: '1.22rem',
                      fontWeight: 700,
                      color: '#15803D',
                      letterSpacing: '-0.01em'
                    }}
                  >
                    {committedPunchSummary.punchType === 'Check-In'
                      ? 'Punch In Successful'
                      : 'Punch Out Successful'}
                  </h2>
                  <p
                    style={{
                      margin: '6px 0 0',
                      fontSize: '0.84rem',
                      color: '#667085',
                      lineHeight: 1.4
                    }}
                  >
                    Your attendance has been marked successfully.
                  </p>

                  {/* Summary Details Table */}
                  <div
                    style={{
                      marginTop: '18px',
                      backgroundColor: '#FFFFFF',
                      borderRadius: '14px',
                      border: '1px solid #E5E7EB',
                      padding: '4px 14px',
                      textAlign: 'left'
                    }}
                  >
                    {committedPunchSummary.punchType === 'Check-In' ? (
                      <>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '12px',
                            padding: '11px 0',
                            borderBottom: '1px solid #F1F5F9',
                            fontSize: '0.84rem'
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: '#667085', fontWeight: 500 }}>
                            <Clock size={15} style={{ color: '#667085', flexShrink: 0 }} />
                            <span>Time</span>
                          </span>
                          <span style={{ fontWeight: 700, color: '#17212C' }}>
                            {committedPunchSummary.checkInTime || committedPunchSummary.savedTime}
                          </span>
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '12px',
                            padding: '11px 0',
                            borderBottom: '1px solid #F1F5F9',
                            fontSize: '0.84rem'
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: '#667085', fontWeight: 500 }}>
                            <Calendar size={15} style={{ color: '#667085', flexShrink: 0 }} />
                            <span>Date</span>
                          </span>
                          <span style={{ fontWeight: 600, color: '#17212C' }}>
                            {committedPunchSummary.dateDisplay}
                          </span>
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            justifyContent: 'space-between',
                            gap: '12px',
                            padding: '11px 0',
                            borderBottom: '1px solid #F1F5F9',
                            fontSize: '0.84rem'
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: '#667085', fontWeight: 500, flexShrink: 0 }}>
                            <MapPin size={15} style={{ color: '#667085', flexShrink: 0 }} />
                            <span>Location</span>
                          </span>
                          <span
                            data-testid="success-punch-in-location"
                            style={{
                              fontWeight: 600,
                              color: '#17212C',
                              textAlign: 'right',
                              lineHeight: 1.35,
                              maxWidth: '230px'
                            }}
                          >
                            {committedPunchSummary.checkInLocation || 'Location pending'}
                          </span>
                        </div>
                      </>
                    ) : (
                      <>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '12px',
                            padding: '11px 0',
                            borderBottom: '1px solid #F1F5F9',
                            fontSize: '0.84rem'
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: '#667085', fontWeight: 500 }}>
                            <Clock size={15} style={{ color: '#667085', flexShrink: 0 }} />
                            <span>Punch In</span>
                          </span>
                          <span style={{ fontWeight: 700, color: '#17212C' }}>
                            {committedPunchSummary.checkInTime}
                          </span>
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '12px',
                            padding: '11px 0',
                            borderBottom: '1px solid #F1F5F9',
                            fontSize: '0.84rem'
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: '#667085', fontWeight: 500 }}>
                            <Clock size={15} style={{ color: '#667085', flexShrink: 0 }} />
                            <span>Punch Out</span>
                          </span>
                          <span style={{ fontWeight: 700, color: '#17212C' }}>
                            {committedPunchSummary.checkOutTime || committedPunchSummary.savedTime}
                          </span>
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            justifyContent: 'space-between',
                            gap: '12px',
                            padding: '11px 0',
                            borderBottom: '1px solid #F1F5F9',
                            fontSize: '0.84rem'
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: '#667085', fontWeight: 500, flexShrink: 0 }}>
                            <MapPin size={15} style={{ color: '#667085', flexShrink: 0 }} />
                            <span>Punch In Location</span>
                          </span>
                          <span
                            data-testid="success-punch-in-location"
                            style={{
                              fontWeight: 600,
                              color: '#17212C',
                              textAlign: 'right',
                              lineHeight: 1.35,
                              maxWidth: '220px'
                            }}
                          >
                            {committedPunchSummary.checkInLocation || 'Location pending'}
                          </span>
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            justifyContent: 'space-between',
                            gap: '12px',
                            padding: '11px 0',
                            borderBottom: '1px solid #F1F5F9',
                            fontSize: '0.84rem'
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: '#667085', fontWeight: 500, flexShrink: 0 }}>
                            <MapPin size={15} style={{ color: '#667085', flexShrink: 0 }} />
                            <span>Punch Out Location</span>
                          </span>
                          <span
                            data-testid="success-punch-out-location"
                            style={{
                              fontWeight: 600,
                              color: '#17212C',
                              textAlign: 'right',
                              lineHeight: 1.35,
                              maxWidth: '220px'
                            }}
                          >
                            {committedPunchSummary.checkOutLocation || 'Location pending'}
                          </span>
                        </div>
                      </>
                    )}

                    {committedPunchSummary.attendanceMethod && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '12px',
                          padding: '11px 0',
                          borderBottom: '1px solid #F1F5F9',
                          fontSize: '0.84rem'
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: '#667085', fontWeight: 500 }}>
                          <Navigation size={15} style={{ color: '#667085', flexShrink: 0 }} />
                          <span>Method</span>
                        </span>
                        <span data-testid="success-attendance-method" style={{ fontWeight: 700, color: '#0E7490' }}>
                          {committedPunchSummary.attendanceMethod}
                        </span>
                      </div>
                    )}

                    {typeof committedPunchSummary.travelKm === 'number' && committedPunchSummary.attendanceMethod === 'Tracking Field' && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '12px',
                          padding: '11px 0',
                          borderBottom: '1px solid #F1F5F9',
                          fontSize: '0.84rem'
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: '#667085', fontWeight: 500 }}>
                          <Route size={15} style={{ color: '#667085', flexShrink: 0 }} />
                          <span>Travel Distance</span>
                        </span>
                        <span data-testid="success-travel-km" style={{ fontWeight: 700, color: '#17212C' }}>
                          {committedPunchSummary.travelKm.toFixed(2)} km
                        </span>
                      </div>
                    )}

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                        padding: '11px 0',
                        fontSize: '0.84rem'
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: '#667085', fontWeight: 500 }}>
                        <MapPin size={15} style={{ color: '#667085', flexShrink: 0 }} />
                        <span>GPS</span>
                      </span>
                      <span
                        data-testid="committed-punch-policy-status"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          fontWeight: 700,
                          color: '#16A34A'
                        }}
                      >
                        <span>Verified</span>
                        <CheckCircle2 size={16} />
                      </span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  data-testid="attendance-success-done-btn"
                  onClick={() => setCommittedPunchSummary(null)}
                  style={{
                    width: '100%',
                    minHeight: '48px',
                    marginTop: '16px',
                    padding: '12px 20px',
                    borderRadius: '12px',
                    backgroundColor: '#087F92',
                    color: '#FFFFFF',
                    fontSize: '0.95rem',
                    fontWeight: 700,
                    border: 'none',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                >
                  Done
                </button>
              </div>
            ) : (
              /* MAIN FACE ATTENDANCE VIEW */
              <>
                {/* CARD 1: TODAY'S ATTENDANCE STATUS */}
                <div
                  data-testid={isCompletedToday ? 'today-attendance-completed' : 'today-punch-in-summary'}
                  style={{
                    backgroundColor: isCompletedToday ? '#F0FDF4' : isCheckedIn ? '#ECFDF5' : '#FFFFFF',
                    border: isCompletedToday
                      ? '1px solid #BBF7D0'
                      : isCheckedIn
                        ? '1px solid #D1FAE5'
                        : '1px solid #E5E7EB',
                    borderRadius: '16px',
                    padding: '16px 18px',
                    boxShadow: '0 1px 3px rgba(23, 33, 44, 0.03)'
                  }}
                >
                  {isCheckingServerStatus && !isCheckedIn ? (
                    <div
                      data-testid="attendance-sync-loading"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        color: '#667085',
                        fontSize: '0.86rem',
                        fontWeight: 600,
                        padding: '4px 0'
                      }}
                    >
                      <RefreshCw size={16} className="animate-spin" style={{ color: '#087F92', flexShrink: 0 }} />
                      <span>Checking today&apos;s attendance...</span>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px' }}>
                      <div
                        style={{
                          width: '40px',
                          height: '40px',
                          borderRadius: '12px',
                          backgroundColor: isCompletedToday ? '#DCFCE7' : '#E6F4F7',
                          color: isCompletedToday ? '#16A34A' : '#087F92',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0
                        }}
                      >
                        {isCompletedToday ? <CheckCircle2 size={20} /> : <Calendar size={20} />}
                      </div>

                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: '0.82rem',
                            fontWeight: 700,
                            color: isCompletedToday ? '#15803D' : '#17212C',
                            marginBottom: '6px'
                          }}
                        >
                          {isCompletedToday ? "Today's Attendance Completed" : "Today's Attendance"}
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '4px',
                            fontSize: '0.88rem',
                            color: '#17212C'
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                            <span style={{ color: '#667085', fontWeight: 500 }}>Punch In:</span>
                            <span style={{ fontWeight: 700, color: isCheckedIn ? '#17212C' : '#667085' }}>
                              {isCheckedIn ? (myCheckInTime || todayAttendance?.checkIn) : 'Not yet marked'}
                            </span>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                            <span style={{ color: '#667085', fontWeight: 500 }}>Punch Out:</span>
                            <span style={{ fontWeight: 700, color: isCheckedOut ? '#17212C' : '#667085' }}>
                              {isCheckedOut ? (myCheckOutTime || todayAttendance?.checkOut) : 'Not yet marked'}
                            </span>
                          </div>
                        </div>

                        {!isCompletedToday && (
                          <div
                            data-testid="next-attendance-action-label"
                            style={{
                              marginTop: '8px',
                              paddingTop: '8px',
                              borderTop: isCheckedIn ? '1px solid rgba(16, 185, 129, 0.2)' : '1px solid #F1F5F9',
                              fontSize: '0.8rem',
                              color: '#667085',
                              fontWeight: 500,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between'
                            }}
                          >
                            <span>Next action:</span>
                            <strong style={{ color: '#087F92', fontWeight: 700 }}>
                              {hasActiveCheckIn ? 'Punch Out' : 'Punch In'}
                            </strong>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* CARD 2: SINGLE CAMERA-FIRST ACTION CARD */}
                <div
                  style={{
                    backgroundColor: '#FFFFFF',
                    borderRadius: '16px',
                    border: '1px solid #E5E7EB',
                    boxShadow: '0 1px 3px rgba(23, 33, 44, 0.03)',
                    padding: isMobileViewport ? '22px 18px' : '26px 22px',
                    textAlign: 'center',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center'
                  }}
                >
                  <div
                    style={{
                      width: '60px',
                      height: '60px',
                      borderRadius: '18px',
                      backgroundColor: isCompletedToday ? '#F0FDF4' : '#E6F4F7',
                      color: isCompletedToday ? '#16A34A' : '#087F92',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      marginBottom: '14px'
                    }}
                  >
                    {isCompletedToday ? <CheckCircle2 size={28} /> : <Camera size={28} />}
                  </div>

                  <h2
                    style={{
                      margin: 0,
                      fontSize: '1.12rem',
                      fontWeight: 700,
                      color: '#17212C',
                      letterSpacing: '-0.01em'
                    }}
                  >
                    {isCompletedToday
                      ? "Today's Attendance Completed"
                      : hasActiveCheckIn
                        ? 'Ready for Punch Out'
                        : 'Mark Attendance'}
                  </h2>

                  <p
                    style={{
                      margin: '6px 0 12px',
                      fontSize: '0.84rem',
                      color: '#667085',
                      lineHeight: 1.45,
                      maxWidth: '300px'
                    }}
                  >
                    {isCompletedToday
                      ? 'Your Punch In and Punch Out have both been recorded for today.'
                      : effectiveAttendanceMethodInfo.isTrackingField
                        ? 'Punch in from any valid GPS location. Duty GPS tracking runs while on duty and stops automatically at Punch Out.'
                        : effectiveAttendanceMethodInfo.isFlexible
                          ? 'Flexible Attendance enabled — punch in and punch out from any valid GPS location without continuous tracking.'
                          : 'Open camera to mark your attendance (Punch In / Punch Out).'}
                  </p>

                  {/* Active Attendance Method Pill */}
                  <div
                    data-testid="attendance-method-pill"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '5px 12px',
                      borderRadius: '9999px',
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      marginBottom: '14px',
                      maxWidth: '100%',
                      backgroundColor: effectiveAttendanceMethodInfo.isTrackingField
                        ? '#ECFEFF'
                        : effectiveAttendanceMethodInfo.isFlexible
                          ? '#EEF2FF'
                          : '#F8FAFC',
                      color: effectiveAttendanceMethodInfo.isTrackingField
                        ? '#0E7490'
                        : effectiveAttendanceMethodInfo.isFlexible
                          ? '#4338CA'
                          : '#475569',
                      border: `1px solid ${effectiveAttendanceMethodInfo.isTrackingField
                          ? '#A5F3FC'
                          : effectiveAttendanceMethodInfo.isFlexible
                            ? '#C7D2FE'
                            : '#E2E8F0'
                        }`
                    }}
                  >
                    <Navigation size={13} style={{ flexShrink: 0 }} />
                    <span>
                      {effectiveAttendanceMethodInfo.label}
                      {effectiveAttendanceMethodInfo.isTrackingField
                        ? ' • Any Valid GPS + Duty Tracking'
                        : effectiveAttendanceMethodInfo.isFlexible
                          ? ' • Any Valid GPS'
                          : ' • Office Geofence'}
                    </span>
                  </div>

                  {/* Truthful Duty Tracking Status Banner (STRICTLY for Tracking Field while Checked In) */}
                  {effectiveAttendanceMethodInfo.isTrackingField && hasActiveCheckIn && !isCompletedToday && (
                    <div
                      data-testid="duty-tracking-status-banner"
                      style={{
                        width: '100%',
                        boxSizing: 'border-box',
                        padding: '10px 12px',
                        borderRadius: '12px',
                        marginBottom: '14px',
                        textAlign: 'left',
                        backgroundColor:
                          liveTrackingRuntimeState.status === 'active'
                            ? '#ECFEFF'
                            : liveTrackingRuntimeState.status === 'paused_background'
                              ? '#FFFBEB'
                              : '#FEF2F2',
                        border: `1px solid ${liveTrackingRuntimeState.status === 'active'
                            ? '#A5F3FC'
                            : liveTrackingRuntimeState.status === 'paused_background'
                              ? '#FDE68A'
                              : '#FECACA'
                          }`,
                        color:
                          liveTrackingRuntimeState.status === 'active'
                            ? '#0E7490'
                            : liveTrackingRuntimeState.status === 'paused_background'
                              ? '#B45309'
                              : '#B91C1C',
                        fontSize: '0.76rem',
                        lineHeight: 1.4
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700 }}>
                        {liveTrackingRuntimeState.status === 'active' ? (
                          <Navigation size={14} style={{ flexShrink: 0 }} />
                        ) : (
                          <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                        )}
                        <span>
                          {liveTrackingRuntimeState.status === 'active'
                            ? 'Duty Tracking Active (Foreground)'
                            : liveTrackingRuntimeState.status === 'paused_background'
                              ? 'Tracking Paused (Tab Backgrounded)'
                              : liveTrackingRuntimeState.status === 'gps_interrupted'
                                ? 'GPS Interrupted — Tracking Gap Recorded'
                                : 'Tracking Inactive — Waiting for GPS Fix'}
                        </span>
                      </div>
                      <div style={{ marginTop: '4px', opacity: 0.9, fontSize: '0.72rem' }}>
                        {liveTrackingRuntimeState.reason ||
                          'Location updates are recorded while this browser tab stays open during your duty session and stop automatically at Punch Out.'}
                      </div>
                    </div>
                  )}

                  {/* ONE PRIMARY BUTTON: Open Camera */}
                  {(() => {
                    const isNextPunchOut = hasActiveCheckIn;
                    const isActionAllowed = !isCheckingServerStatus &&
                      !isCompletedToday &&
                      !isScanning &&
                      !isRequestingPermissions &&
                      (isNextPunchOut
                        ? (!oneHourCooldown.isCooldownActive && shiftEval.canCheckOut)
                        : shiftEval.canCheckIn);

                    return (
                      <button
                        type="button"
                        data-testid="open-camera-btn"
                        disabled={!isActionAllowed}
                        onClick={handleOpenCameraForNextPunch}
                        style={{
                          width: '100%',
                          minHeight: '48px',
                          padding: '12px 20px',
                          borderRadius: '12px',
                          backgroundColor: isActionAllowed ? '#087F92' : '#E5E7EB',
                          color: isActionAllowed ? '#FFFFFF' : '#94A3B8',
                          fontSize: '0.95rem',
                          fontWeight: 700,
                          border: 'none',
                          cursor: isActionAllowed ? 'pointer' : 'not-allowed',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '8px',
                          transition: 'background-color 0.15s ease'
                        }}
                      >
                        <Camera size={19} />
                        <span>Open Camera</span>
                      </button>
                    );
                  })()}

                  {/* SIMPLE STATUS & GPS INFORMATION BELOW BUTTON */}
                  <div
                    data-testid="face-attendance-status"
                    style={{
                      width: '100%',
                      marginTop: '14px',
                      paddingTop: '12px',
                      borderTop: '1px solid #F1F5F9',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '6px',
                      fontSize: '0.8rem',
                      fontWeight: 500,
                      color: scanResult.status === 'error'
                        ? '#DC2626'
                        : scanResult.status === 'success'
                          ? '#16A34A'
                          : '#667085'
                    }}
                  >
                    {isScanning || isRequestingPermissions || isRetryingLocation ? (
                      <span style={{ color: '#087F92', fontWeight: 600 }}>
                        {gpsProgressMsg || 'Getting GPS Location...'}
                      </span>
                    ) : scanResult.status === 'error' && scanResult.message ? (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px' }}>
                        <span>{scanResult.message}</span>
                        {uncertainContext && (
                          <button
                            type="button"
                            onClick={handleRequestHrCorrection}
                            style={{
                              padding: '4px 12px',
                              borderRadius: '8px',
                              border: '1px solid #D97706',
                              backgroundColor: '#FFFBEB',
                              color: '#B45309',
                              fontSize: '0.75rem',
                              fontWeight: 600,
                              cursor: 'pointer'
                            }}
                          >
                            Request HR Review
                          </button>
                        )}
                      </div>
                    ) : (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexWrap: 'wrap',
                          gap: '8px',
                          color: '#667085'
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                          <MapPin size={14} style={{ color: gpsStatusDetails.verified ? '#16A34A' : '#087F92' }} />
                          <span>
                            {activePunchGps?.address && !isGenericPlaceholderAddress(activePunchGps.address)
                              ? activePunchGps.address
                              : gpsStatusDetails.verified
                                ? 'GPS Verified'
                                : 'GPS Ready on Camera Open'}
                          </span>
                        </span>
                        <span>•</span>
                        <span style={{ fontWeight: 600, color: '#17212C' }}>
                          {isCompletedToday
                            ? 'Completed for today'
                            : isCheckedIn && !isCheckedOut && oneHourCooldown.isCooldownActive
                              ? `Punch Out available in ${oneHourCooldown.remainingMinutes} min`
                              : hasActiveCheckIn
                                ? 'Next: Punch Out'
                                : !shiftEval.canCheckIn
                                  ? shiftEval.statusBadge
                                  : shiftEval.isLateCheckIn
                                    ? 'Late Check-In Allowed'
                                    : 'Ready to Punch In'}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}

            {/* FULL-SCREEN CAMERA INTERFACE (NO OVAL GUIDE, NO FACE-COVERING TEXT) */}
            {isFullScreenCameraOpen && (
              <div
                data-testid="fullscreen-face-camera-modal"
                style={{
                  position: 'fixed',
                  inset: 0,
                  width: '100vw',
                  height: '100dvh',
                  zIndex: 100000,
                  backgroundColor: '#0B131E',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  overflow: 'hidden'
                }}
              >
                {/* Top Overlay Controls: Small Close Button, Compact Status Pill & Camera Flip */}
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    zIndex: 30,
                    padding: 'max(14px, env(safe-area-inset-top)) 16px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    background: 'linear-gradient(180deg, rgba(11, 19, 30, 0.65) 0%, rgba(11, 19, 30, 0) 100%)'
                  }}
                >
                  <button
                    type="button"
                    data-testid="fullscreen-close-btn"
                    disabled={isScanning}
                    onClick={handleCloseFullScreenCamera}
                    aria-label="Close full-screen camera"
                    style={{
                      width: '42px',
                      height: '42px',
                      borderRadius: '50%',
                      border: '1px solid rgba(255, 255, 255, 0.2)',
                      backgroundColor: 'rgba(23, 33, 44, 0.6)',
                      backdropFilter: 'blur(8px)',
                      color: '#FFFFFF',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: isScanning ? 'not-allowed' : 'pointer',
                      flexShrink: 0
                    }}
                  >
                    <X size={20} />
                  </button>

                  <span
                    data-testid="fullscreen-gps-status-pill"
                    style={{
                      padding: '6px 12px',
                      borderRadius: '9999px',
                      fontSize: '0.74rem',
                      fontWeight: 600,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      minWidth: 0,
                      maxWidth: 'calc(100% - 104px)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      backgroundColor: 'rgba(23, 33, 44, 0.72)',
                      backdropFilter: 'blur(8px)',
                      border: '1px solid rgba(255, 255, 255, 0.18)',
                      color: '#FFFFFF'
                    }}
                  >
                    <span
                      style={{
                        width: '7px',
                        height: '7px',
                        borderRadius: '50%',
                        flexShrink: 0,
                        backgroundColor: gpsStatusDetails.verified
                          ? '#22C55E'
                          : lastGpsErrorCode && lastGpsErrorCode !== 'NONE'
                            ? '#EF4444'
                            : '#38BDF8'
                      }}
                    />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {effectiveAttendanceMethodInfo.isTrackingField
                        ? 'Tracking Field'
                        : effectiveAttendanceMethodInfo.isFlexible
                          ? 'Flexible'
                          : (punchType === 'Check-In' ? 'Punch In' : 'Punch Out')}
                      {' • '}
                      {gpsStatusDetails.verified
                        ? 'GPS Verified'
                        : gpsProgressMsg
                          ? gpsProgressMsg
                          : lastGpsErrorCode && lastGpsErrorCode !== 'NONE'
                            ? 'GPS Retry Needed'
                            : 'Acquiring GPS...'}
                    </span>
                  </span>

                  {fullScreenStep === 'CAMERA' && isCameraActive ? (
                    <button
                      type="button"
                      onClick={() => {
                        setIsMirrored(prev => {
                          const next = !prev;
                          try { localStorage.setItem('vrm_hrms_camera_mirrored', String(next)); } catch { }
                          return next;
                        });
                      }}
                      aria-label="Flip camera preview"
                      style={{
                        width: '42px',
                        height: '42px',
                        borderRadius: '50%',
                        border: '1px solid rgba(255, 255, 255, 0.2)',
                        backgroundColor: 'rgba(23, 33, 44, 0.6)',
                        backdropFilter: 'blur(8px)',
                        color: '#FFFFFF',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        flexShrink: 0
                      }}
                    >
                      <FlipHorizontal size={18} />
                    </button>
                  ) : (
                    <div style={{ width: '42px', height: '42px', flexShrink: 0 }} />
                  )}
                </div>

                {/* Center Viewport: Unobstructed Natural Live Camera Feed or Captured Photo */}
                <div
                  style={{
                    flex: 1,
                    width: '100%',
                    height: '100%',
                    position: 'relative',
                    backgroundColor: '#0B131E',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    overflow: 'hidden'
                  }}
                >
                  {fullScreenStep === 'CAMERA' ? (
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                        transform: isMirrored ? 'scaleX(-1)' : 'scaleX(1)'
                      }}
                    />
                  ) : (
                    <div
                      data-testid="fullscreen-captured-photo-preview"
                      style={{
                        width: '100%',
                        height: '100%',
                        position: 'relative',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: '#0B131E'
                      }}
                    >
                      {capturedFullScreenPhoto && (
                        <img
                          src={capturedFullScreenPhoto}
                          alt="Captured Attendance Selfie"
                          style={{
                            width: '100%',
                            height: '100%',
                            objectFit: 'cover'
                          }}
                        />
                      )}
                    </div>
                  )}
                </div>

                {/* Bottom Overlay Bar: Capture Photo or Confirm Action */}
                <div
                  style={{
                    position: 'absolute',
                    bottom: 0,
                    left: 0,
                    right: 0,
                    zIndex: 30,
                    padding: '20px 20px max(24px, env(safe-area-inset-bottom))',
                    background: 'linear-gradient(0deg, rgba(11, 19, 30, 0.85) 0%, rgba(11, 19, 30, 0.45) 70%, rgba(11, 19, 30, 0) 100%)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '12px'
                  }}
                >
                  {(fullScreenError || (!gpsStatusDetails.verified && lastGpsErrorCode && lastGpsErrorCode !== 'NONE')) && (
                    <div
                      data-testid="fullscreen-error-banner"
                      style={{
                        width: '100%',
                        maxWidth: '400px',
                        boxSizing: 'border-box',
                        padding: '10px 14px',
                        borderRadius: '12px',
                        backgroundColor: 'rgba(254, 242, 242, 0.96)',
                        border: '1px solid #FECACA',
                        color: '#B91C1C',
                        fontSize: '0.8rem',
                        fontWeight: 600,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '10px',
                        flexWrap: 'wrap'
                      }}
                    >
                      <span style={{ flex: 1, minWidth: '150px' }}>
                        {fullScreenError || gpsStatusDetails.message || 'Location could not be verified. Please enable GPS and tap Retry GPS.'}
                      </span>
                      <button
                        type="button"
                        data-testid="fullscreen-retry-location-btn"
                        disabled={isRetryingLocation || isScanning}
                        onClick={() => {
                          setFullScreenError(null);
                          void handleRetryLocation({ silentOnStart: true });
                        }}
                        style={{
                          padding: '6px 12px',
                          borderRadius: '8px',
                          border: '1px solid #0E7490',
                          backgroundColor: '#FFFFFF',
                          color: '#0E7490',
                          fontSize: '0.75rem',
                          fontWeight: 700,
                          cursor: isRetryingLocation || isScanning ? 'not-allowed' : 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          flexShrink: 0
                        }}
                      >
                        <RefreshCw size={13} />
                        <span>{isRetryingLocation ? 'Checking GPS...' : 'Retry GPS'}</span>
                      </button>
                    </div>
                  )}

                  {fullScreenStep === 'CAMERA' ? (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: '8px',
                        width: '100%',
                        maxWidth: '360px'
                      }}
                    >
                      <button
                        type="button"
                        data-testid="fullscreen-capture-photo-btn"
                        disabled={!isCameraActive || cameraAccessDenied}
                        onClick={handleCaptureFullScreenPhoto}
                        aria-label="Capture Photo"
                        style={{
                          width: '74px',
                          height: '74px',
                          borderRadius: '50%',
                          padding: '5px',
                          backgroundColor: 'transparent',
                          border: '4px solid #FFFFFF',
                          cursor: isCameraActive && !cameraAccessDenied ? 'pointer' : 'not-allowed',
                          opacity: isCameraActive && !cameraAccessDenied ? 1 : 0.45,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          transition: 'transform 0.12s ease'
                        }}
                      >
                        <span
                          style={{
                            width: '100%',
                            height: '100%',
                            borderRadius: '50%',
                            backgroundColor: '#FFFFFF',
                            display: 'block'
                          }}
                        />
                      </button>
                      <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'rgba(255, 255, 255, 0.88)' }}>
                        Capture Photo
                      </span>
                    </div>
                  ) : (
                    <div
                      style={{
                        width: '100%',
                        maxWidth: '400px',
                        display: 'grid',
                        gridTemplateColumns: '1fr 1.6fr',
                        gap: '10px'
                      }}
                    >
                      <button
                        type="button"
                        data-testid="fullscreen-retake-photo-btn"
                        disabled={isScanning || isRetryingLocation}
                        onClick={() => void handleRetakeFullScreenPhoto()}
                        style={{
                          minHeight: '50px',
                          padding: '12px 16px',
                          borderRadius: '12px',
                          backgroundColor: 'rgba(255, 255, 255, 0.16)',
                          backdropFilter: 'blur(8px)',
                          color: '#FFFFFF',
                          fontSize: '0.9rem',
                          fontWeight: 600,
                          border: '1px solid rgba(255, 255, 255, 0.24)',
                          cursor: isScanning || isRetryingLocation ? 'not-allowed' : 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center'
                        }}
                      >
                        Retake
                      </button>

                      <button
                        type="button"
                        data-testid="fullscreen-confirm-punch-btn"
                        disabled={isScanning || isRetryingLocation}
                        onClick={() => void handleConfirmFullScreenPunch()}
                        style={{
                          minHeight: '50px',
                          padding: '12px 18px',
                          borderRadius: '12px',
                          backgroundColor: '#087F92',
                          color: '#FFFFFF',
                          fontSize: '0.95rem',
                          fontWeight: 700,
                          border: 'none',
                          cursor: isScanning || isRetryingLocation ? 'wait' : 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '8px'
                        }}
                      >
                        <CheckCircle2 size={18} />
                        <span>
                          {isScanning
                            ? (gpsProgressMsg || 'Saving...')
                            : 'Confirm'}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* GPS CLOCK-IN MODAL DIALOG */}
      {showGpsModal && (
        <div className="modal-overlay" onClick={() => setShowGpsModal(false)}>
          <div
            className="modal-content"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: '520px', borderRadius: '16px', overflow: 'hidden' }}
          >
            <div className="modal-header" style={{ padding: '18px 24px', borderBottom: '1px solid #e2e8f0', backgroundColor: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{
                  width: '40px',
                  height: '40px',
                  borderRadius: '12px',
                  backgroundColor: '#ecfeff',
                  color: '#0e7490',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}>
                  <MapPin size={22} />
                </div>
                <div>
                  <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#0f172a' }}>
                    {hasActiveCheckIn ? 'GPS Geofence Clock-Out' : 'GPS Geofence Clock-In'}
                  </h2>
                  <span style={{ fontSize: '0.78rem', color: '#64748b' }}>
                    Live GPS Geolocation Attendance Verification
                  </span>
                </div>
              </div>
              <button
                onClick={() => setShowGpsModal(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b' }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="modal-body" style={{ padding: '24px', backgroundColor: '#ffffff', display: 'flex', flexDirection: 'column', gap: '18px' }}>

              {/* Active Employee Selected */}
              <div style={{
                padding: '12px 16px',
                backgroundColor: '#f8fafc',
                borderRadius: '12px',
                border: '1px solid #e2e8f0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between'
              }}>
                <div>
                  <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Active Account</div>
                  <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#0f172a', marginTop: '2px' }}>
                    {employees.find(e => e.employeeId === selectedEmpId)?.firstName} {employees.find(e => e.employeeId === selectedEmpId)?.lastName} ({selectedEmpId})
                  </div>
                </div>
                <span className="status-pill present" style={{ fontSize: '0.72rem' }}>Verified</span>
              </div>

              {/* Geofence & Location Status Card */}
              {gpsError ? (
                <div style={{
                  padding: '16px',
                  borderRadius: '14px',
                  border: '1.5px solid #fca5a5',
                  backgroundColor: '#fef2f2',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{
                        width: '10px',
                        height: '10px',
                        borderRadius: '50%',
                        backgroundColor: '#ef4444',
                        display: 'inline-block'
                      }} />
                      <span style={{ fontSize: '0.84rem', fontWeight: 800, color: '#b91c1c' }}>
                        LOCATION / GPS OFF OR UNAVAILABLE
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={fetchGpsStatus}
                      disabled={gpsLoading}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#b91c1c', fontSize: '0.75rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '4px' }}
                    >
                      <RefreshCw size={13} className={gpsLoading ? 'spin' : ''} /> Retry
                    </button>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#7f1d1d', fontWeight: 600 }}>
                    {gpsError}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                    Turn ON location/GPS on your device (phone/PC) and click Retry to verify geofence.
                  </div>
                </div>
              ) : (
                <div style={{
                  padding: '18px',
                  borderRadius: '14px',
                  border: '1.5px solid',
                  backgroundColor: gpsData?.classification === 'INSIDE' ? '#f0fdf4' : gpsData?.classification === 'UNCERTAIN' ? '#fffbeb' : '#fef2f2',
                  borderColor: gpsData?.classification === 'INSIDE' ? '#86efac' : gpsData?.classification === 'UNCERTAIN' ? '#fde68a' : '#fca5a5'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{
                        width: '10px',
                        height: '10px',
                        borderRadius: '50%',
                        backgroundColor: gpsData?.classification === 'INSIDE' ? '#22c55e' : gpsData?.classification === 'UNCERTAIN' ? '#f59e0b' : '#ef4444',
                        display: 'inline-block',
                        boxShadow: gpsData?.classification === 'INSIDE' ? '0 0 8px #22c55e' : 'none'
                      }} />
                      <span style={{
                        fontSize: '0.84rem',
                        fontWeight: 800,
                        color: gpsData?.classification === 'INSIDE' ? '#15803d' : gpsData?.classification === 'UNCERTAIN' ? '#b45309' : '#b91c1c'
                      }}>
                        {gpsLoading ? 'Acquiring High-Accuracy GPS...' :
                          gpsData?.classification === 'INSIDE' ? 'INSIDE GEOFENCE BOUNDARY' :
                            gpsData?.classification === 'UNCERTAIN' ? 'GPS ACCURACY INSUFFICIENT' :
                              'OUTSIDE GEOFENCE BOUNDARY'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={fetchGpsStatus}
                      disabled={gpsLoading}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#0891b2', fontSize: '0.75rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '4px' }}
                    >
                      <RefreshCw size={13} className={gpsLoading ? 'spin' : ''} /> {gpsLoading ? 'Reading...' : 'Refresh'}
                    </button>
                  </div>

                  <div style={{ fontSize: '0.78rem', color: '#334155', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div><strong>Designated Office:</strong> {geofenceConfig.officeName || 'VRM Structures India Pvt Ltd'}</div>
                    <div><strong>Allowed Zone Radius:</strong> {geofenceConfig.radiusMeters} meters</div>
                    <div><strong>Detected Distance:</strong> {gpsData ? `${gpsData.distance}m away` : 'Calculating...'}</div>
                    <div><strong>GPS Accuracy Radius:</strong> {gpsData ? `±${gpsData.accuracy}m` : 'Calculating...'}</div>
                    <div><strong>Current Coordinates:</strong> {gpsData ? `${gpsData.lat.toFixed(6)}, ${gpsData.lng.toFixed(6)}` : 'Waiting for GPS...'}</div>
                  </div>

                  {gpsData && gpsData.classification === 'OUTSIDE' && (
                    <div style={{ marginTop: '10px', padding: '10px 12px', backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', color: '#b91c1c', fontSize: '0.75rem', fontWeight: 700, lineHeight: 1.4 }}>
                      ⚠️ Punch Blocked: You are {gpsData.distance}m away (Allowed radius: {geofenceConfig.radiusMeters}m). Attendance cannot be punched outside {geofenceConfig.officeName || 'the office'}.
                    </div>
                  )}

                  {gpsData && gpsData.classification === 'UNCERTAIN' && (
                    <div style={{ marginTop: '10px', padding: '10px 12px', backgroundColor: '#fefce8', border: '1px solid #fef08a', borderRadius: '8px', color: '#854d0e', fontSize: '0.75rem', fontWeight: 700, lineHeight: 1.4 }}>
                      ⚠️ GPS Accuracy Insufficient: Measured accuracy is ±{gpsData.accuracy}m (Distance: {gpsData.distance}m, Allowed: {geofenceConfig.radiusMeters}m). Please move to an open area with a clear sky view and tap Refresh.
                    </div>
                  )}
                </div>
              )}

              {/* Smart GPS Punch Button */}
              {(() => {
                const activeEmpModal = employees.find(e => e.employeeId === selectedEmpId || e.id === selectedEmpId);
                const isEmpCeo = isOwnerOrCEO(activeEmpModal) || isOwnerOrCEO(currentUser);
                const isAllowedByGeofence = Boolean(gpsData && gpsData.canPunch && !isEmpCeo);

                return (
                  <div style={{ marginTop: '6px' }}>
                    {isCompletedToday ? (
                      <button
                        type="button"
                        disabled
                        style={{
                          width: '100%',
                          padding: '13px 20px',
                          borderRadius: '10px',
                          backgroundColor: '#e2e8f0',
                          color: '#64748b',
                          fontWeight: 800,
                          fontSize: '0.9rem',
                          border: 'none',
                          cursor: 'not-allowed',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '8px'
                        }}
                      >
                        <CheckCircle2 size={18} /> Today's GPS Attendance Completed
                      </button>
                    ) : hasActiveCheckIn ? (
                      <button
                        type="button"
                        disabled={gpsLoading || isCheckedOut || !shiftEval.canCheckOut || !isAllowedByGeofence}
                        onClick={() => handleGpsPunch('Check-Out')}
                        style={{
                          width: '100%',
                          padding: '13px 20px',
                          borderRadius: '10px',
                          backgroundColor: (!isCheckedOut && shiftEval.canCheckOut && isAllowedByGeofence) ? '#0e7490' : '#cbd5e1',
                          color: '#ffffff',
                          fontWeight: 800,
                          fontSize: '0.9rem',
                          border: 'none',
                          cursor: (!isCheckedOut && shiftEval.canCheckOut && isAllowedByGeofence && !gpsLoading) ? 'pointer' : 'not-allowed',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '8px',
                          boxShadow: (!isCheckedOut && shiftEval.canCheckOut && isAllowedByGeofence) ? '0 4px 14px rgba(14, 116, 144, 0.35)' : 'none'
                        }}
                      >
                        <Clock size={18} /> Confirm GPS Clock-Out
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={gpsLoading || !shiftEval.canCheckIn || !isAllowedByGeofence}
                        onClick={() => handleGpsPunch('Check-In')}
                        style={{
                          width: '100%',
                          padding: '13px 20px',
                          borderRadius: '10px',
                          backgroundColor: (shiftEval.canCheckIn && isAllowedByGeofence) ? '#10b981' : '#cbd5e1',
                          color: '#ffffff',
                          fontWeight: 800,
                          fontSize: '0.9rem',
                          border: 'none',
                          cursor: (shiftEval.canCheckIn && isAllowedByGeofence && !gpsLoading) ? 'pointer' : 'not-allowed',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '8px',
                          boxShadow: (shiftEval.canCheckIn && isAllowedByGeofence) ? '0 4px 14px rgba(16, 185, 129, 0.35)' : 'none'
                        }}
                      >
                        <CheckCircle2 size={18} /> Confirm GPS Clock-In
                      </button>
                    )}
                  </div>
                );
              })()}

              {/* Portal link */}
              <div style={{ textAlign: 'center', marginTop: '4px' }}>
                <button
                  type="button"
                  onClick={() => {
                    setShowGpsModal(false);
                    setActiveModule('gps_geofence');
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    color: '#0891b2',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    textDecoration: 'underline'
                  }}
                >
                  Open Full GPS Geofence & Location Portal →
                </button>
              </div>

            </div>
          </div>
        </div>
      )}

      {/* PHOTO PREVIEW LIGHTBOX MODAL (CLEAN APPLE-STYLE WHITE MODAL) */}
      {previewPhoto && (
        <div
          className="modal-overlay"
          data-testid="photo-preview-modal"
          onClick={() => setPreviewPhoto(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 99999,
            backgroundColor: 'rgba(15, 23, 42, 0.45)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            overflowY: 'auto'
          }}
        >
          <div
            className="modal-content"
            onClick={e => e.stopPropagation()}
            style={{
              maxWidth: '400px',
              width: '100%',
              backgroundColor: '#ffffff',
              borderRadius: '18px',
              overflow: 'hidden',
              boxShadow: '0 20px 25px -5px rgba(15, 23, 42, 0.14)',
              border: '1px solid #e2e8f0'
            }}
          >
            {/* Header */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '14px 16px 12px',
              backgroundColor: '#ffffff'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                <Camera size={18} color="#334155" style={{ flexShrink: 0 }} />
                <span style={{ fontWeight: 700, fontSize: '0.92rem', color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {previewPhoto.title}
                </span>
              </div>
              <button
                type="button"
                aria-label="Close photo preview"
                onClick={() => setPreviewPhoto(null)}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  color: '#64748b',
                  width: '44px',
                  height: '44px',
                  margin: '-10px -10px -10px 0',
                  borderRadius: '8px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Clean Photo Preview Container (No dark box) */}
            <div style={{
              padding: '0 16px',
              backgroundColor: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}>
              <img
                src={previewPhoto.url}
                alt={previewPhoto.title}
                style={{
                  width: '100%',
                  maxHeight: '58vh',
                  borderRadius: '12px',
                  objectFit: 'cover',
                  backgroundColor: '#f8fafc',
                  border: '1px solid #f1f5f9',
                  display: 'block'
                }}
              />
            </div>

            {/* Footer with verification metadata */}
            <div style={{
              padding: '14px 16px 16px',
              backgroundColor: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px'
            }}>
              <div>
                <div style={{ fontSize: '0.86rem', fontWeight: 700, color: '#0f172a' }}>
                  {previewPhoto.subtitle}
                </div>
                {previewPhoto.time && (
                  <div style={{ fontSize: '0.76rem', color: '#64748b', marginTop: '2px' }}>
                    Punch Time: {previewPhoto.time}
                  </div>
                )}
                {previewPhoto.location && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.74rem', color: '#64748b', marginTop: '2px' }}>
                    <MapPin size={11} color="#64748b" style={{ flexShrink: 0 }} />
                    <span>{previewPhoto.location}</span>
                  </div>
                )}
              </div>
              <span style={{
                padding: '5px 10px',
                borderRadius: '9999px',
                fontSize: '0.74rem',
                fontWeight: 600,
                backgroundColor: '#f0f9ff',
                color: '#0284c7',
                border: '1px solid #bae6fd',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                flexShrink: 0
              }}>
                <CheckCircle2 size={13} />
                <span>Face Verified</span>
              </span>
            </div>
          </div>
        </div>
      )}

      {inspectingRouteModal && (
        <EmployeeFieldActivityModal
          assignment={inspectingRouteModal.assignment}
          trip={inspectingRouteModal.trip}
          onClose={() => setInspectingRouteModal(null)}
        />
      )}
    </div>
  );
};
