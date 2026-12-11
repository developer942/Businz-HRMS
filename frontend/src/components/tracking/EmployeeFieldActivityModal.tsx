import React, { useEffect, useState, useMemo } from 'react';
import { X, Clock, MapPin, Activity, HelpCircle, Building2, CheckCircle2, AlertTriangle, Navigation } from 'lucide-react';
import { useHRMS } from '../../context/HRMSContext';
import { FieldAssignment, FieldTripSession } from '../../types/tracking';
import { TrackingMap, MapMarkerItem } from './TrackingMap';
import {
  formatKm,
  formatTimeAmPm,
  calculateSequentialRouteMetrics,
  matchTripSegmentsToRoads,
  resolveTripTelemetry,
  RouteMetricsSummary,
} from '../../services/trackingEngine';
import { getAttendanceDayDateStr } from '../../services/attendanceDayEngine';
import { calculateHaversineMeters } from '../../services/gpsAcquisitionService';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import {
  getBestKnownAddress,
  getCachedLocationAddress,
  isValidCoordinate,
  resolveLocationAddress,
} from '../../services/trackingGeocodeService';

export interface EmployeeFieldActivityModalProps {
  assignment: FieldAssignment;
  trip?: FieldTripSession;
  onClose: () => void;
}

function formatDurationMinutes(seconds: number): string {
  if (!seconds || seconds <= 0) return '0m';
  const totalMins = Math.max(1, Math.round(seconds / 60));
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m`;
}

export const EmployeeFieldActivityModal: React.FC<EmployeeFieldActivityModalProps> = ({
  assignment,
  trip,
  onClose,
}) => {
  const { attendanceRecords, attendanceConfig } = useHRMS();
  const dayStartTime = attendanceConfig?.attendanceDayStartTime || '05:00';
  const attendanceTimeZone = attendanceConfig?.attendanceTimezone || 'Asia/Kolkata';
  const [matchedMetrics, setMatchedMetrics] = useState<RouteMetricsSummary | null>(null);
  const [showTechnicalDetails, setShowTechnicalDetails] = useState<boolean>(false);
  const [focusMarkerId, setFocusMarkerId] = useState<string | null>(null);
  const [focusRequestSeq, setFocusRequestSeq] = useState<number>(0);

  const handleFocusPin = (markerId: string) => {
    setFocusMarkerId(markerId);
    setFocusRequestSeq((prev) => prev + 1);
  };

  const baseMetrics = useMemo(() => {
    return calculateSequentialRouteMetrics(
      trip?.locationPoints || [],
      trip?.segments,
      trip?.tripEndTime || trip?.checkOutTime
    );
  }, [trip]);

  useEffect(() => {
    let cancelled = false;
    if (trip?.locationPoints && trip.locationPoints.length >= 2) {
      matchTripSegmentsToRoads(
        trip.locationPoints,
        trip.tripEndTime || trip.checkOutTime
      )
        .then((res) => {
          if (!cancelled) setMatchedMetrics(res);
        })
        .catch(() => {});
    } else {
      setMatchedMetrics(null);
    }
    return () => {
      cancelled = true;
    };
  }, [trip?.id, trip?.locationPoints?.length, trip?.tripEndTime, trip?.checkOutTime]);

  // Keep OSRM road-snapped segments for visual map rendering while locking headline KM strictly to canonical confirmedKm
  const metrics = matchedMetrics || baseMetrics;

  const isPermanent = Boolean(
    assignment.isPermanentField ||
    trip?.isPermanentField ||
    assignment.dutyType === 'Permanent Field'
  );

  const tripDate = trip?.tripStartTime
    ? getAttendanceDayDateStr(new Date(trip.tripStartTime), dayStartTime, attendanceTimeZone)
    : trip?.createdAt
      ? getAttendanceDayDateStr(new Date(trip.createdAt), dayStartTime, attendanceTimeZone)
      : (assignment.startDate || '').substring(0, 10);
  const todayStr = getAttendanceDayDateStr(new Date(), dayStartTime, attendanceTimeZone);
  const isPastDate = tripDate !== '' && tripDate < todayStr;
  const isToday = tripDate === todayStr;

  // Cross-enrich with linked Attendance Record so Permanent Field punch-in/out locations always appear
  const linkedAttendance = useMemo(() => {
    const empKey = String(trip?.employeeId || assignment.employeeId || '').trim().toLowerCase();
    return (attendanceRecords || []).find((a) => {
      if (trip?.attendanceRecordId && a.id === trip.attendanceRecordId) return true;
      if (trip?.id && a.trackingSessionId === trip.id) return true;
      const aEmp = String(a.employeeId || '').trim().toLowerCase();
      const recDate = (a.date || a.shiftDate || '').substring(0, 10);
      return Boolean(empKey && aEmp === empKey && tripDate && recDate === tripDate);
    });
  }, [attendanceRecords, trip?.attendanceRecordId, trip?.id, trip?.employeeId, assignment.employeeId, tripDate]);

  const telemetry = useMemo(
    () => resolveTripTelemetry(trip, linkedAttendance),
    [trip, linkedAttendance]
  );

  // Authoritative capture-time-sorted accepted GPS coordinates
  const acceptedPoints = telemetry.validPoints;

  const routePoints: [number, number][] = useMemo(
    () => acceptedPoints.map((pt) => [pt.latitude, pt.longitude]),
    [acceptedPoints]
  );

  const pointCount = telemetry.validFixCount;
  const firstPoint = acceptedPoints.length > 0 ? acceptedPoints[0] : null;
  const lastPoint = telemetry.latestValidFix;

  // Accurate Status & Punch Out detection
  const effectiveCheckOutRaw = trip?.checkOutTime || (linkedAttendance?.checkOut && linkedAttendance.checkOut !== '--:--' ? linkedAttendance.checkOut : undefined);
  const hasActualPunchOut = Boolean(effectiveCheckOutRaw);
  const isAutoClosed = trip?.status === 'Auto Closed' || (isPastDate && trip?.status === 'Active');
  const isMissPunchOut = !hasActualPunchOut && isPastDate;

  let sessionStatusLabel: string = trip?.status || assignment.status || 'Active';
  if (hasActualPunchOut) {
    sessionStatusLabel = 'Completed';
  } else if (isMissPunchOut) {
    sessionStatusLabel = 'Miss Punch Out';
  } else if (trip?.status === 'Auto Closed') {
    sessionStatusLabel = 'Auto Closed (No Punch Out)';
  } else if (trip?.status === 'Completed') {
    sessionStatusLabel = 'Completed';
  } else if (trip?.status === 'Active') {
    sessionStatusLabel = isToday ? 'Active Now' : 'Auto Closed (No Punch Out)';
  }

  // Authoritative Timestamps
  const formatTimeDisplay = (val?: string | null) => {
    if (!val) return '';
    if (val.includes('T') || val.includes('-')) {
      const d = new Date(val);
      if (!Number.isNaN(d.getTime())) {
        return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
      }
    }
    return val;
  };

  const punchInTime =
    formatTimeDisplay(trip?.checkInTime || trip?.tripStartTime || linkedAttendance?.checkIn) || 'Not Recorded';

  const punchOutTimeDisplay = hasActualPunchOut
    ? formatTimeDisplay(effectiveCheckOutRaw) || 'Recorded'
    : isMissPunchOut || isAutoClosed
      ? 'Miss Punch Out'
      : isToday && trip?.status === 'Active'
        ? 'Active Now'
        : 'Not Recorded';

  // Authoritative Coordinates for Punch In, Punch Out, and Latest Point
  const startLat = isValidCoordinate(trip?.startLat, trip?.startLng)
    ? trip!.startLat
    : isValidCoordinate(linkedAttendance?.checkInLat, linkedAttendance?.checkInLng)
      ? linkedAttendance!.checkInLat!
      : firstPoint?.latitude || assignment.siteLat;
  const startLng = isValidCoordinate(trip?.startLat, trip?.startLng)
    ? trip!.startLng
    : isValidCoordinate(linkedAttendance?.checkInLat, linkedAttendance?.checkInLng)
      ? linkedAttendance!.checkInLng!
      : firstPoint?.longitude || assignment.siteLng;

  const endLat = hasActualPunchOut
    ? isValidCoordinate(trip?.endLat, trip?.endLng)
      ? trip!.endLat
      : isValidCoordinate(linkedAttendance?.checkOutLat, linkedAttendance?.checkOutLng)
        ? linkedAttendance!.checkOutLat
        : lastPoint?.latitude
    : undefined;
  const endLng = hasActualPunchOut
    ? isValidCoordinate(trip?.endLat, trip?.endLng)
      ? trip!.endLng
      : isValidCoordinate(linkedAttendance?.checkOutLat, linkedAttendance?.checkOutLng)
        ? linkedAttendance!.checkOutLng
        : lastPoint?.longitude
    : undefined;

  const knownStartAddr = getBestKnownAddress(
    trip?.startAddress,
    linkedAttendance?.checkInLocation,
    assignment.siteAddress
  );
  const knownEndAddr = getBestKnownAddress(
    trip?.endAddress,
    linkedAttendance?.checkOutLocation
  );

  const [resolvedStartAddr, setResolvedStartAddr] = useState<string | null>(
    () => knownStartAddr || getCachedLocationAddress(startLat, startLng)
  );
  const [resolvedEndAddr, setResolvedEndAddr] = useState<string | null>(
    () => knownEndAddr || getCachedLocationAddress(endLat, endLng)
  );
  const [resolvedLastAddr, setResolvedLastAddr] = useState<string | null>(
    () => getCachedLocationAddress(lastPoint?.latitude, lastPoint?.longitude) || knownStartAddr
  );

  useEffect(() => {
    let cancelled = false;
    const initStart = knownStartAddr || getCachedLocationAddress(startLat, startLng);
    setResolvedStartAddr(initStart);
    if (!initStart && isValidCoordinate(startLat, startLng)) {
      resolveLocationAddress(startLat, startLng).then((addr) => {
        if (!cancelled && addr) setResolvedStartAddr(addr);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [knownStartAddr, startLat, startLng]);

  useEffect(() => {
    let cancelled = false;
    const initEnd = knownEndAddr || getCachedLocationAddress(endLat, endLng);
    setResolvedEndAddr(initEnd);
    if (!initEnd && hasActualPunchOut && isValidCoordinate(endLat, endLng)) {
      resolveLocationAddress(endLat, endLng).then((addr) => {
        if (!cancelled && addr) setResolvedEndAddr(addr);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [knownEndAddr, hasActualPunchOut, endLat, endLng]);

  useEffect(() => {
    let cancelled = false;
    if (!lastPoint || !isValidCoordinate(lastPoint.latitude, lastPoint.longitude)) {
      setResolvedLastAddr(resolvedStartAddr);
      return;
    }
    const isNearStart =
      isValidCoordinate(startLat, startLng) &&
      calculateHaversineMeters(startLat!, startLng!, lastPoint.latitude, lastPoint.longitude) < 35;
    if (isNearStart && resolvedStartAddr) {
      setResolvedLastAddr(resolvedStartAddr);
      return;
    }
    const cached = getCachedLocationAddress(lastPoint.latitude, lastPoint.longitude);
    if (cached) {
      setResolvedLastAddr(cached);
      return;
    }
    resolveLocationAddress(lastPoint.latitude, lastPoint.longitude).then((addr) => {
      if (!cancelled && addr) setResolvedLastAddr(addr);
    });
    return () => {
      cancelled = true;
    };
  }, [lastPoint?.latitude, lastPoint?.longitude, startLat, startLng, resolvedStartAddr]);

  // Honestly calculated duty duration
  const dutyDuration = useMemo(() => {
    if (!trip?.tripStartTime && !trip?.checkInTime) return '—';
    const startMs = new Date(trip.checkInTime || trip.tripStartTime).getTime();
    if (hasActualPunchOut && effectiveCheckOutRaw && (effectiveCheckOutRaw.includes('T') || effectiveCheckOutRaw.includes('-'))) {
      const endMs = new Date(effectiveCheckOutRaw).getTime();
      if (!Number.isNaN(endMs)) {
        return formatDurationMinutes(Math.max(0, Math.round((endMs - startMs) / 1000)));
      }
    }
    if (isToday && trip?.status === 'Active') {
      return formatDurationMinutes(Math.max(0, Math.round((Date.now() - startMs) / 1000)));
    }
    if (trip?.lastGpsUpdate || lastPoint?.recordedAt) {
      const endMs = new Date(trip?.lastGpsUpdate || lastPoint!.recordedAt).getTime();
      const diffSec = Math.max(0, Math.round((endMs - startMs) / 1000));
      if (diffSec >= 60) {
        return `${formatDurationMinutes(diffSec)} (cutoff)`;
      }
    }
    return 'Cutoff Reached';
  }, [trip, lastPoint, hasActualPunchOut, effectiveCheckOutRaw, isToday]);

  // GPS Quality determination adhering strictly to requirement 4.B
  const gpsQuality = useMemo(() => {
    if (pointCount === 0) return 'No GPS Data';
    if (pointCount === 1) return 'Insufficient GPS Data';
    if (metrics.missingIntervalsCount > 0 || (trip?.unverifiedDistanceMeters || 0) > 0) return 'GPS Gaps Detected';
    if (pointCount >= 5) return 'Good GPS Data';
    return 'Partial GPS Data';
  }, [pointCount, metrics.missingIntervalsCount, trip?.unverifiedDistanceMeters]);

  // Center coordinate
  const centerLat = lastPoint?.latitude || startLat || 13.0827;
  const centerLng = lastPoint?.longitude || startLng || 80.2707;

  // --------------------------------------------------------------------------
  // MARKERS GENERATION (Strictly deduplicated — NEVER 2 pins at 1 point!)
  // --------------------------------------------------------------------------
  const { markers, punchInPinId, punchOutPinId } = useMemo(() => {
    const list: MapMarkerItem[] = [];
    let resolvedPunchInId = 'marker-punch-in';
    let resolvedPunchOutId = 'marker-punch-out';

    const hasStart = isValidCoordinate(startLat, startLng);
    const hasEnd = hasActualPunchOut && isValidCoordinate(endLat, endLng);
    const isSameStartEnd =
      hasStart &&
      hasEnd &&
      calculateHaversineMeters(startLat!, startLng!, endLat!, endLng!) < 35;

    const isActiveLiveToday = !hasActualPunchOut && isToday && trip?.status === 'Active';
    const liveLat = lastPoint?.latitude || startLat;
    const liveLng = lastPoint?.longitude || startLng;
    const hasLive = isActiveLiveToday && isValidCoordinate(liveLat, liveLng);
    const isLiveAtStart =
      hasStart &&
      hasLive &&
      calculateHaversineMeters(startLat!, startLng!, liveLat!, liveLng!) < 35;

    if (isSameStartEnd) {
      // Completed trip where Punch In and Punch Out occurred at the same spot -> ONE combined A·B pin
      resolvedPunchInId = 'marker-punch-in-out';
      resolvedPunchOutId = 'marker-punch-in-out';
      list.push({
        id: 'marker-punch-in-out',
        lat: startLat!,
        lng: startLng!,
        title: `${assignment.employeeName} · Punch In & Out`,
        locationLabel: 'Punch In & Out (A·B)',
        badge: isPermanent ? 'Permanent Field' : assignment.dutyType,
        address: resolvedStartAddr || resolvedEndAddr || undefined,
        punchInTime,
        punchInAddress: resolvedStartAddr || undefined,
        punchOutTime: punchOutTimeDisplay,
        punchOutAddress: resolvedEndAddr || resolvedStartAddr || undefined,
        iconType: 'start_end',
        details: [
          { label: 'Travel KM', value: telemetry.distanceLabel, color: '#0E7490' },
          { label: 'Duty Duration', value: dutyDuration },
        ],
      });
    } else if (isLiveAtStart && hasLive) {
      // Active duty still at Punch In point -> ONE single pin with Punch In + Live/Punch-in-only label
      resolvedPunchInId = 'marker-live-employee';
      resolvedPunchOutId = 'marker-live-employee';
      const speedKmh = telemetry.speedKmh;
      list.push({
        id: 'marker-live-employee',
        lat: liveLat!,
        lng: liveLng!,
        title: assignment.employeeName,
        locationLabel: telemetry.isPunchInOnly ? 'Punch-in location' : telemetry.isStale ? 'Last known' : 'Punch-in & Live location',
        badge: isPermanent ? 'Permanent Field' : assignment.dutyType,
        address: resolvedLastAddr || resolvedStartAddr || undefined,
        punchInTime,
        punchInAddress: resolvedStartAddr || undefined,
        recordedAt: telemetry.latestFixAt
          ? `${telemetry.isStale ? 'Last known' : 'Last Fix'}: ${new Date(telemetry.latestFixAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })}`
          : `Punch In: ${punchInTime}`,
        avatar: assignment.employeeAvatar,
        iconType: telemetry.isStale ? 'stale' : 'employee',
        speed: speedKmh,
        heading: speedKmh >= 3 ? lastPoint?.heading : undefined,
        accuracy: telemetry.latestAccuracyMeters ?? 15,
        pulse: !telemetry.isStale && !telemetry.isPunchInOnly,
        details: [
          { label: 'Status', value: telemetry.isPunchInOnly ? 'Punch-in location' : telemetry.isStale ? 'Last known' : 'Active Now (At Punch In)', color: telemetry.isStale ? '#B45309' : '#0E7490' },
          { label: 'Travel KM', value: telemetry.distanceLabel, color: '#0E7490' },
          { label: 'Duty Duration', value: dutyDuration },
        ],
      });
    } else {
      // Distinct locations -> Render separate Punch In (A), Site Visits, and Punch Out (B) / Live / Last Known
      if (hasStart) {
        resolvedPunchInId = 'marker-punch-in';
        list.push({
          id: 'marker-punch-in',
          lat: startLat!,
          lng: startLng!,
          title: `${assignment.employeeName} · Punch In`,
          locationLabel: 'Punch-in location (A)',
          badge: isPermanent ? 'Permanent Field' : assignment.dutyType,
          address: resolvedStartAddr || undefined,
          recordedAt: `Punch In Time: ${punchInTime}`,
          iconType: 'start',
          details: [
            { label: 'Department', value: assignment.department || 'Operations' },
            { label: 'Date', value: formatDateDDMMYYYY(tripDate || assignment.startDate) },
          ],
        });
      }

      if (hasEnd) {
        resolvedPunchOutId = 'marker-punch-out';
        list.push({
          id: 'marker-punch-out',
          lat: endLat!,
          lng: endLng!,
          title: `${assignment.employeeName} · Punch Out`,
          locationLabel: 'Punch Out (B)',
          badge: isPermanent ? 'Permanent Field' : assignment.dutyType,
          address: resolvedEndAddr || undefined,
          recordedAt: `Punch Out Time: ${punchOutTimeDisplay}`,
          iconType: 'end',
          details: [
            { label: 'Travel KM', value: telemetry.distanceLabel, color: '#0E7490' },
            { label: 'Duty Duration', value: dutyDuration },
          ],
        });
      } else if (hasLive) {
        resolvedPunchOutId = 'marker-live-employee';
        const speedKmh = telemetry.speedKmh;
        const lastUpdatedLabel = telemetry.latestFixAt
          ? new Date(telemetry.latestFixAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
          : undefined;
        list.push({
          id: 'marker-live-employee',
          lat: liveLat!,
          lng: liveLng!,
          title: assignment.employeeName,
          locationLabel: telemetry.isStale ? 'Last known' : 'Live location',
          badge: isPermanent ? 'Permanent Field' : assignment.dutyType,
          address: resolvedLastAddr || undefined,
          recordedAt: lastUpdatedLabel ? `${telemetry.isStale ? 'Last known' : 'Last GPS Fix'}: ${lastUpdatedLabel}` : undefined,
          avatar: assignment.employeeAvatar,
          iconType: telemetry.isStale ? 'stale' : 'employee',
          speed: speedKmh,
          heading: speedKmh >= 3 ? lastPoint?.heading : undefined,
          accuracy: telemetry.latestAccuracyMeters ?? 15,
          pulse: !telemetry.isStale,
          details: [
            { label: 'Travel KM', value: telemetry.distanceLabel, color: '#0E7490' },
            { label: 'Speed', value: `${speedKmh} km/h` },
            { label: 'Duty Duration', value: dutyDuration },
          ],
        });
      } else if ((isMissPunchOut || isAutoClosed) && lastPoint && isValidCoordinate(lastPoint.latitude, lastPoint.longitude)) {
        const distFromStart = hasStart
          ? calculateHaversineMeters(startLat!, startLng!, lastPoint.latitude, lastPoint.longitude)
          : 999;

        if (distFromStart > 35) {
          resolvedPunchOutId = 'marker-miss-punch-out';
          const lastFixTime = lastPoint.recordedAt
            ? new Date(lastPoint.recordedAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
            : undefined;
          list.push({
            id: 'marker-miss-punch-out',
            lat: lastPoint.latitude,
            lng: lastPoint.longitude,
            title: `${assignment.employeeName} · Last known`,
            locationLabel: 'Last known',
            address: resolvedLastAddr || undefined,
            recordedAt: lastFixTime ? `Last GPS Fix: ${lastFixTime}` : 'No punch out logged after shift ended',
            iconType: 'stale',
            details: [
              { label: 'Status', value: 'Miss Punch Out', color: '#B45309' },
              { label: 'Travel KM', value: telemetry.distanceLabel, color: '#0E7490' },
            ],
          });
        } else {
          resolvedPunchOutId = resolvedPunchInId;
        }
      }
    }

    // Orange Marker: Customer / Site Visits (deduplicated against all placed pins)
    const childVisits: any[] = [
      ...((trip?.childVisits as any[]) || []),
      ...(assignment.customerSiteName && assignment.customerSiteName !== 'Regular Field Duty' && !isPermanent
        ? [{
            id: assignment.id,
            customerSiteName: assignment.customerSiteName,
            siteAddress: assignment.siteAddress,
            siteLat: assignment.siteLat,
            siteLng: assignment.siteLng,
            purpose: assignment.purpose,
          }]
        : [])
    ];

    childVisits.forEach((visit: any, idx: number) => {
      const vLat = visit.siteLat;
      const vLng = visit.siteLng;
      if (isValidCoordinate(vLat, vLng)) {
        const collidesExisting = list.some(
          (existing) => calculateHaversineMeters(existing.lat, existing.lng, vLat, vLng) < 35
        );
        if (!collidesExisting) {
          list.push({
            id: `marker-visit-${visit.id || idx}`,
            lat: vLat,
            lng: vLng,
            title: visit.customerSiteName || `Client Visit #${idx + 1}`,
            locationLabel: `Site Visit #${idx + 1}`,
            address: getBestKnownAddress(visit.siteAddress, visit.customerSiteName) || undefined,
            iconType: 'site',
            details: visit.purpose ? [{ label: 'Purpose', value: visit.purpose }] : undefined,
          });
        }
      }
    });

    return {
      markers: list,
      punchInPinId: resolvedPunchInId,
      punchOutPinId: resolvedPunchOutId,
    };
  }, [
    trip,
    lastPoint,
    assignment,
    pointCount,
    hasActualPunchOut,
    isToday,
    isMissPunchOut,
    isAutoClosed,
    isPermanent,
    startLat,
    startLng,
    endLat,
    endLng,
    resolvedStartAddr,
    resolvedEndAddr,
    resolvedLastAddr,
    punchInTime,
    punchOutTimeDisplay,
    telemetry,
    dutyDuration,
    tripDate,
  ]);

  // Clean geofence circle only if explicitly required
  const circleConfig =
    assignment.attendanceType === 'Site Geofence' && assignment.siteLat && assignment.siteLng
      ? {
          lat: assignment.siteLat,
          lng: assignment.siteLng,
          radiusMeters: assignment.allowedRadiusMeters || 200,
          color: '#0E7490',
          fillColor: '#CFFAFE',
        }
      : undefined;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.70)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 9999,
        padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '20px',
          width: '100%',
          maxWidth: '1060px',
          maxHeight: '94vh',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
          overflow: 'hidden',
          border: '1px solid #E2E8F0',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* ================================================================= */}
        {/* 1. MINIMAL CLEAN HEADER (Strictly required fields only)           */}
        {/* ================================================================= */}
        <div
          style={{
            padding: '16px 24px',
            borderBottom: '1px solid #F1F5F9',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            backgroundColor: '#FFFFFF',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <h2 style={{ fontSize: '1.20rem', fontWeight: 800, color: '#0F172A', margin: 0 }}>
                {assignment.employeeName}
              </h2>
              <span style={{ fontSize: '0.84rem', color: '#64748B', fontWeight: 600 }}>
                {assignment.employeeId} • {assignment.department || 'Operations'}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              {/* Field Type Badge */}
              <span
                style={{
                  backgroundColor: isPermanent ? '#ECFEFF' : '#FEF3C7',
                  color: isPermanent ? '#0E7490' : '#B45309',
                  border: isPermanent ? '1px solid #A5F3FC' : '1px solid #FDE68A',
                  fontWeight: 750,
                  fontSize: '0.72rem',
                  padding: '2px 9px',
                  borderRadius: '9999px',
                }}
              >
                {isPermanent ? 'Permanent Field' : 'Temporary Field'}
              </span>

              {/* Date Badge */}
              <span
                style={{
                  backgroundColor: '#F8FAFC',
                  color: '#475569',
                  border: '1px solid #E2E8F0',
                  fontWeight: 700,
                  fontSize: '0.72rem',
                  padding: '2px 9px',
                  borderRadius: '9999px',
                }}
              >
                {formatDateDDMMYYYY(assignment.startDate)}
              </span>

              {/* Session Status Badge */}
              <span
                style={{
                  backgroundColor:
                    sessionStatusLabel === 'Completed' ? '#DCFCE7' :
                    sessionStatusLabel === 'Active Now' ? '#ECFEFF' :
                    sessionStatusLabel === 'Miss Punch Out' ? '#FEF3C7' : '#F1F5F9',
                  color:
                    sessionStatusLabel === 'Completed' ? '#16A34A' :
                    sessionStatusLabel === 'Active Now' ? '#0E7490' :
                    sessionStatusLabel === 'Miss Punch Out' ? '#B45309' : '#475569',
                  border:
                    sessionStatusLabel === 'Miss Punch Out' ? '1px solid #FDE68A' :
                    sessionStatusLabel === 'Active Now' ? '1px solid #A5F3FC' : '1px solid #E2E8F0',
                  fontWeight: 750,
                  fontSize: '0.72rem',
                  padding: '2px 10px',
                  borderRadius: '9999px',
                }}
              >
                {sessionStatusLabel}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            style={{
              background: '#F1F5F9',
              border: 'none',
              borderRadius: '50%',
              width: '36px',
              height: '36px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              color: '#475569',
              transition: 'background 0.15s ease',
            }}
            title="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* ================================================================= */}
        {/* 2. SUMMARY ROW (Strictly 5 Required Metrics)                      */}
        {/* ================================================================= */}
        <div
          style={{
            padding: '12px 24px',
            backgroundColor: '#FAFCFE',
            borderBottom: '1px solid #F1F5F9',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
            gap: '12px',
            alignItems: 'center',
          }}
        >
          {/* Metric 1: Travel KM (authoritative confirmed KM matching Mobile, Overview, Live Tracking & Travel History) */}
          <div>
            <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 750, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Travel KM
            </div>
            <div style={{ fontSize: '1.15rem', fontWeight: 800, color: telemetry.distancePending ? '#64748B' : '#0E7490', marginTop: '2px' }}>
              {telemetry.distanceLabel}
            </div>
          </div>

          {/* Metric 2: Punch In */}
          <div>
            <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 750, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Punch In
            </div>
            <div style={{ fontSize: '0.94rem', fontWeight: 750, color: '#1E293B', marginTop: '2px' }}>
              {punchInTime}
            </div>
          </div>

          {/* Metric 3: Punch Out / Miss Punch Out */}
          <div>
            <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 750, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Punch Out
            </div>
            <div style={{ marginTop: '2px' }}>
              {hasActualPunchOut ? (
                <span style={{ fontSize: '0.94rem', fontWeight: 750, color: '#1E293B' }}>
                  {punchOutTimeDisplay}
                </span>
              ) : isToday && trip?.status === 'Active' ? (
                <span
                  style={{
                    display: 'inline-block',
                    backgroundColor: '#ECFEFF',
                    color: '#0E7490',
                    fontSize: '0.74rem',
                    fontWeight: 750,
                    padding: '2px 8px',
                    borderRadius: '6px',
                    border: '1px solid #A5F3FC',
                  }}
                >
                  Active Duty (Pending Punch Out)
                </span>
              ) : (
                <span
                  style={{
                    display: 'inline-block',
                    backgroundColor: isMissPunchOut ? '#FEF3C7' : '#F1F5F9',
                    color: isMissPunchOut ? '#B45309' : '#475569',
                    fontSize: '0.74rem',
                    fontWeight: 750,
                    padding: '2px 8px',
                    borderRadius: '6px',
                    border: isMissPunchOut ? '1px solid #FDE68A' : '1px solid #E2E8F0',
                  }}
                >
                  {isMissPunchOut ? 'Miss Punch Out' : 'Auto Closed (No Punch Out)'}
                </span>
              )}
            </div>
          </div>

          {/* Metric 4: Duty Duration */}
          <div>
            <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 750, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Duty Duration
            </div>
            <div style={{ fontSize: '0.94rem', fontWeight: 750, color: '#1E293B', marginTop: '2px' }}>
              {dutyDuration}
            </div>
          </div>

          {/* Metric 5: GPS Quality */}
          <div>
            <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 750, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              GPS Quality
            </div>
            <div style={{ marginTop: '3px' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '0.76rem',
                  fontWeight: 750,
                  color:
                    gpsQuality === 'Good GPS Data' ? '#16A34A' :
                    gpsQuality === 'GPS Gaps Detected' ? '#EA580C' :
                    gpsQuality === 'Partial GPS Data' ? '#D97706' : '#64748B',
                }}
              >
                <span
                  style={{
                    width: '8px',
                    height: '8px',
                    borderRadius: '50%',
                    backgroundColor:
                      gpsQuality === 'Good GPS Data' ? '#16A34A' :
                      gpsQuality === 'GPS Gaps Detected' ? '#EA580C' :
                      gpsQuality === 'Partial GPS Data' ? '#D97706' : '#94A3B8',
                  }}
                />
                {gpsQuality}
              </span>
            </div>
          </div>
        </div>

        {/* ================================================================= */}
        {/* 3. MAIN FOCUS: LOCATIONS + MAP VIEW                                */}
        {/* ================================================================= */}
        <div style={{ padding: '16px 24px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* Punch In & Punch Out / Current Location Strip (Clickable to locate pin & address on map) */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: '10px',
            }}
          >
            {/* Punch In Location Card */}
            <button
              type="button"
              onClick={() => handleFocusPin(punchInPinId)}
              title="Click to locate Punch In pin on map"
              style={{
                textAlign: 'left',
                backgroundColor: '#FFFFFF',
                border: '1px solid #E2E8F0',
                borderLeft: '3.5px solid #16A34A',
                borderRadius: '11px',
                padding: '10px 13px',
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
                transition: 'border-color 0.15s ease, background-color 0.15s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = '#F0FDF4';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = '#FFFFFF';
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.7rem', fontWeight: 800, color: '#15803D', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#16A34A', display: 'inline-block' }} />
                  Punch In Location (A)
                </span>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#475569' }}>{punchInTime}</span>
              </div>
              <div style={{ fontSize: '0.8rem', fontWeight: 650, color: '#0F172A', lineHeight: 1.38 }}>
                {resolvedStartAddr || (isValidCoordinate(startLat, startLng) ? `${startLat!.toFixed(5)}, ${startLng!.toFixed(5)}` : 'Location not recorded')}
              </div>
            </button>

            {/* Punch Out or Current / Last Location Card */}
            <button
              type="button"
              onClick={() => handleFocusPin(punchOutPinId)}
              title="Click to locate pin on map"
              style={{
                textAlign: 'left',
                backgroundColor: '#FFFFFF',
                border: '1px solid #E2E8F0',
                borderLeft: `3.5px solid ${hasActualPunchOut ? '#DC2626' : isToday && trip?.status === 'Active' ? '#0E7490' : '#D97706'}`,
                borderRadius: '11px',
                padding: '10px 13px',
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
                transition: 'border-color 0.15s ease, background-color 0.15s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = hasActualPunchOut ? '#FEF2F2' : '#ECFEFF';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = '#FFFFFF';
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontSize: '0.7rem',
                    fontWeight: 800,
                    color: hasActualPunchOut ? '#B91C1C' : isToday && trip?.status === 'Active' ? '#0E7490' : '#B45309',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                  }}
                >
                  <span
                    style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      backgroundColor: hasActualPunchOut ? '#DC2626' : isToday && trip?.status === 'Active' ? '#0E7490' : '#D97706',
                      display: 'inline-block',
                    }}
                  />
                  {hasActualPunchOut
                    ? 'Punch Out Location (B)'
                    : telemetry.isPunchInOnly
                      ? 'Punch-in location'
                      : telemetry.isStale
                        ? 'Last known'
                        : isToday && trip?.status === 'Active'
                          ? 'Live location'
                          : 'Last known'}
                </span>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#475569' }}>
                  {hasActualPunchOut ? punchOutTimeDisplay : isToday && trip?.status === 'Active' ? 'Active Now' : 'No Punch Out'}
                </span>
              </div>
              <div style={{ fontSize: '0.8rem', fontWeight: 650, color: '#0F172A', lineHeight: 1.38 }}>
                {hasActualPunchOut
                  ? resolvedEndAddr || (isValidCoordinate(endLat, endLng) ? `${endLat!.toFixed(5)}, ${endLng!.toFixed(5)}` : 'Location not recorded')
                  : resolvedLastAddr || resolvedStartAddr || (isValidCoordinate(centerLat, centerLng) ? `${centerLat.toFixed(5)}, ${centerLng.toFixed(5)}` : 'Awaiting GPS fix')}
              </div>
            </button>
          </div>

          {/* Informative notice if route polyline is unavailable */}
          {pointCount < 2 && (
            <div
              style={{
                backgroundColor: '#F8FAFC',
                border: '1px solid #E2E8F0',
                borderRadius: '10px',
                padding: '8px 14px',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '0.78rem',
                color: '#64748B',
              }}
            >
              <HelpCircle size={15} color="#0E7490" style={{ flexShrink: 0 }} />
              <span>
                {pointCount === 0
                  ? 'No GPS points recorded for this session. Click the location pin to view its address.'
                  : '1 GPS point recorded. Click the location pin on the map to view full address details. Route polyline displays when 2+ points exist.'}
              </span>
            </div>
          )}

          {/* Leaflet Map with Google Maps style polyline & essential controls */}
          <div style={{ borderRadius: '16px', overflow: 'hidden', border: '1px solid #E2E8F0', position: 'relative' }}>
            <TrackingMap
              center={[centerLat, centerLng]}
              zoom={14}
              height="440px"
              markers={markers}
              routePoints={routePoints}
              detailedPoints={trip?.locationPoints || []}
              segments={metrics.segments}
              circle={circleConfig}
              focusMarkerId={focusMarkerId}
              focusRequestSeq={focusRequestSeq}
              showPlaybackControls={pointCount > 1}
              showControls={true}
              essentialControlsOnly={true}
              autoFitBounds={true}
            />
          </div>

          {/* =============================================================== */}
          {/* 4. CHILD CLIENT VISITS (If legitimate visits exist)             */}
          {/* =============================================================== */}
          {(trip?.childVisits && trip.childVisits.length > 0) && (
            <div
              style={{
                backgroundColor: '#FFFFFF',
                borderRadius: '12px',
                border: '1px solid #E2E8F0',
                padding: '12px 16px',
              }}
            >
              <div style={{ fontSize: '0.80rem', fontWeight: 800, color: '#0F172A', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Building2 size={14} color="#D97706" />
                <span>Client & Site Visits During Session ({trip.childVisits.length})</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '8px' }}>
                {trip.childVisits.map((visit: any, idx: number) => (
                  <div
                    key={visit.id || idx}
                    style={{
                      padding: '8px 12px',
                      backgroundColor: '#FAFCFE',
                      border: '1px solid #F1F5F9',
                      borderRadius: '8px',
                      fontSize: '0.76rem',
                    }}
                  >
                    <div style={{ fontWeight: 750, color: '#D97706' }}>
                      Visit #{idx + 1}: {visit.customerSiteName}
                    </div>
                    {visit.siteAddress && (
                      <div style={{ color: '#64748B', marginTop: '2px', fontSize: '0.72rem' }}>
                        {visit.siteAddress}
                      </div>
                    )}
                    {visit.purpose && (
                      <div style={{ color: '#475569', marginTop: '2px', fontSize: '0.72rem' }}>
                        Purpose: {visit.purpose}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* 5. COLLAPSIBLE GPS DIAGNOSTICS                                  */}
          {/* =============================================================== */}
          <div style={{ border: '1px solid #F1F5F9', borderRadius: '10px', overflow: 'hidden' }}>
            <button
              type="button"
              onClick={() => setShowTechnicalDetails(!showTechnicalDetails)}
              style={{
                width: '100%',
                padding: '8px 14px',
                backgroundColor: '#F8FAFC',
                border: 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: 'pointer',
                fontSize: '0.74rem',
                fontWeight: 700,
                color: '#64748B',
              }}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Activity size={13} color="#0E7490" />
                <span>GPS Telemetry Details ({pointCount} points)</span>
              </span>
              <span style={{ color: '#0E7490', fontSize: '0.72rem' }}>
                {showTechnicalDetails ? 'Hide' : 'View'}
              </span>
            </button>

            {showTechnicalDetails && (
              <div style={{ padding: '10px 14px', fontSize: '0.74rem', color: '#64748B', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px', backgroundColor: '#FFFFFF' }}>
                <div><strong>Raw GPS Points:</strong> {trip?.rawPointsCount || pointCount}</div>
                <div><strong>Accepted Points:</strong> {trip?.acceptedPointsCount || pointCount}</div>
                <div><strong>Filtered Drift:</strong> {trip?.rejectedPointsCount || 0}</div>
                <div><strong>GPS Gaps:</strong> {metrics.missingIntervalsCount > 0 ? `${metrics.missingIntervalsCount} (${formatKm(metrics.unverifiedGapKm)})` : 'None'}</div>
              </div>
            )}
          </div>
        </div>

        {/* Minimal Footer */}
        <div
          style={{
            padding: '12px 24px',
            borderTop: '1px solid #F1F5F9',
            display: 'flex',
            justifyContent: 'flex-end',
            backgroundColor: '#FFFFFF',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '8px 24px',
              borderRadius: '10px',
              backgroundColor: '#0E7490',
              color: '#FFFFFF',
              fontWeight: 700,
              fontSize: '0.84rem',
              border: 'none',
              cursor: 'pointer',
              boxShadow: '0 1px 3px rgba(14, 116, 144, 0.2)',
            }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
