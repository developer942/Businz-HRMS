import React, { useState, useMemo, useEffect } from 'react';
import {
  Navigation,
  Users,
  Search,
  MapPin,
  Gauge,
  ShieldAlert,
  CheckCircle2,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Eye,
  Filter,
  Clock,
  Compass,
  AlertTriangle,
  Layers,
  Minimize2,
  Maximize2
} from 'lucide-react';
import { useHRMS } from '../../context/HRMSContext';
import { FieldAssignment, FieldTripSession } from '../../types/tracking';
import { TrackingMap, MapMarkerItem } from './TrackingMap';
import {
  calculateSequentialRouteMetrics,
  calculateHaversineMeters,
  resolveTripTelemetry,
  ResolvedTripTelemetry,
} from '../../services/trackingEngine';
import { getAttendanceDayDateStr } from '../../services/attendanceDayEngine';
import {
  formatCompactAddress,
  getBestKnownAddress,
  getCachedLocationAddress,
  isValidCoordinate,
  resolveLocationAddress,
} from '../../services/trackingGeocodeService';
import { EmployeeFieldActivityModal } from './EmployeeFieldActivityModal';

export const LiveTrackingTab: React.FC = () => {
  const { fieldAssignments, tripSessions, departments, attendanceRecords, attendanceConfig } = useHRMS();

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedDept, setSelectedDept] = useState<string>('All');
  const [selectedDuty, setSelectedDuty] = useState<string>('All');
  const [selectedEmpId, setSelectedEmpId] = useState<string | null>(null);
  const [inspectingAssignment, setInspectingAssignment] = useState<FieldAssignment | null>(null);
  const [resolvedAddressMap, setResolvedAddressMap] = useState<Record<string, string>>({});

  // Responsive state for mobile map & 3-state bottom sheet
  const [isMobile, setIsMobile] = useState<boolean>(() => typeof window !== 'undefined' && window.innerWidth <= 768);
  const [bottomSheetState, setBottomSheetState] = useState<'collapsed' | 'half' | 'expanded'>('half');
  const [isDesktopCardCollapsed, setIsDesktopCardCollapsed] = useState<boolean>(false);

  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth <= 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Extract unique active trips (strictly 1 active trip session per employee, configured Attendance Day)
  const activeTripsWithAssignments = useMemo(() => {
    const dayStartTime = attendanceConfig?.attendanceDayStartTime || '05:00';
    const timeZone = attendanceConfig?.attendanceTimezone || 'Asia/Kolkata';
    const today = getAttendanceDayDateStr(new Date(), dayStartTime, timeZone);

    const seenEmpIds = new Set<string>();
    const result: Array<{
      trip: FieldTripSession;
      assignment: FieldAssignment;
      telemetry: ResolvedTripTelemetry;
      coordKey: string;
      lastPoint: any;
      currentLat: number;
      currentLng: number;
      punchInAddress: string | null;
      currentAddress: string | null;
      isStationary: boolean;
      speedKmh: number;
      accuracy: number;
      heading?: number;
    }> = [];

    tripSessions
      .filter((trip) => {
        if (trip.status !== 'Active') return false;
        const tripDay = trip.tripStartTime
          ? getAttendanceDayDateStr(new Date(trip.tripStartTime), dayStartTime, timeZone)
          : '';
        return tripDay === today;
      })
      .forEach((trip) => {
        const empKey = String(trip.employeeId || '').toLowerCase();
        if (seenEmpIds.has(empKey)) return;
        seenEmpIds.add(empKey);

        const assignment = fieldAssignments.find((a) => a.id === trip.assignmentId) || {
          id: trip.assignmentId || trip.id,
          employeeId: trip.employeeId,
          employeeName: trip.employeeName,
          department: trip.department,
          dutyType: trip.dutyType,
          customerSiteName: trip.customerSiteName,
          siteAddress: trip.startAddress || 'Assigned Site',
          startDate: today,
          endDate: today,
          status: 'Active',
          attendanceType: 'Flexible Field Check-in',
          allowedRadiusMeters: 200,
          trackingRequired: true,
          travelKmRequired: true,
          isPermanentField: trip.isPermanentField || trip.dutyType === 'Permanent Field',
        } as FieldAssignment;

        const linkedAtt = (attendanceRecords || []).find((a) => {
          if (trip.attendanceRecordId && a.id === trip.attendanceRecordId) return true;
          if (a.trackingSessionId && a.trackingSessionId === trip.id) return true;
          const aEmp = String(a.employeeId || '').trim().toLowerCase();
          const recDate = (a.date || a.shiftDate || '').substring(0, 10);
          return aEmp === empKey && recDate === today;
        });

        const telemetry = resolveTripTelemetry(trip, linkedAtt);
        const lastPoint = telemetry.latestValidFix;
        const currentLat = telemetry.latestLat ?? 13.0827;
        const currentLng = telemetry.latestLng ?? 80.2707;
        const coordKey = `${trip.id}:${currentLat.toFixed(4)},${currentLng.toFixed(4)}`;

        const speedKmh = telemetry.speedKmh;
        const accuracy = telemetry.latestAccuracyMeters ?? 15;
        const isStationary = speedKmh < 3;
        const heading =
          !isStationary && typeof lastPoint?.heading === 'number' && Number.isFinite(lastPoint.heading) && lastPoint.heading > 0
            ? lastPoint.heading
            : undefined;

        const punchInAddress = getBestKnownAddress(
          trip.startAddress,
          linkedAtt?.checkInLocation,
          assignment.siteAddress
        );
        const nearStart =
          isValidCoordinate(trip.startLat, trip.startLng) &&
          calculateHaversineMeters(trip.startLat, trip.startLng, currentLat, currentLng) < 35;
        const currentAddress =
          resolvedAddressMap[coordKey] ||
          getCachedLocationAddress(currentLat, currentLng) ||
          (nearStart ? punchInAddress : null) ||
          punchInAddress;

        result.push({
          trip,
          assignment,
          telemetry,
          coordKey,
          lastPoint,
          currentLat,
          currentLng,
          punchInAddress,
          currentAddress,
          isStationary,
          speedKmh,
          accuracy,
          heading,
        });
      });

    return result;
  }, [tripSessions, fieldAssignments, attendanceRecords, resolvedAddressMap, attendanceConfig]);

  // Background reverse-geocode any active employee whose latest coordinate key lacks a resolved street address
  useEffect(() => {
    let cancelled = false;
    activeTripsWithAssignments.forEach(({ trip, coordKey, currentLat, currentLng, punchInAddress }) => {
      if (!isValidCoordinate(currentLat, currentLng)) return;
      const nearStart =
        isValidCoordinate(trip.startLat, trip.startLng) &&
        calculateHaversineMeters(trip.startLat, trip.startLng, currentLat, currentLng) < 35;
      if (nearStart && punchInAddress) return;
      if (resolvedAddressMap[coordKey]) return;

      resolveLocationAddress(currentLat, currentLng).then((addr) => {
        if (!cancelled && addr) {
          setResolvedAddressMap((prev) => (prev[coordKey] === addr ? prev : { ...prev, [coordKey]: addr }));
        }
      });
    });
    return () => {
      cancelled = true;
    };
  }, [activeTripsWithAssignments, resolvedAddressMap]);

  // Filtered active list
  const filteredActiveList = useMemo(() => {
    return activeTripsWithAssignments.filter(({ trip, assignment }) => {
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        !q ||
        trip.employeeName.toLowerCase().includes(q) ||
        (trip.employeeId || '').toLowerCase().includes(q) ||
        (trip.customerSiteName || '').toLowerCase().includes(q) ||
        (trip.department || '').toLowerCase().includes(q);

      const matchesDept = selectedDept === 'All' || assignment.department === selectedDept;
      const matchesDuty =
        selectedDuty === 'All' ||
        (selectedDuty === 'Permanent Field'
          ? assignment.dutyType === 'Permanent Field' || (assignment as any).isPermanentField
          : assignment.dutyType === selectedDuty);

      return matchesSearch && matchesDept && matchesDuty;
    });
  }, [activeTripsWithAssignments, searchQuery, selectedDept, selectedDuty]);

  // Active focused employee
  const activeFocus = useMemo(() => {
    if (selectedEmpId) {
      return activeTripsWithAssignments.find((x) => x.trip.employeeId === selectedEmpId) || null;
    }
    return activeTripsWithAssignments[0] || null;
  }, [selectedEmpId, activeTripsWithAssignments]);

  const mapCenter: [number, number] = useMemo(() => {
    if (activeFocus) {
      return [activeFocus.currentLat, activeFocus.currentLng];
    }
    return [13.0827, 80.2707];
  }, [activeFocus]);

  // Route metrics for the selected active trip
  const selectedTripMetrics = useMemo(() => {
    if (!activeFocus?.trip) return null;
    return calculateSequentialRouteMetrics(
      activeFocus.trip.locationPoints || [],
      activeFocus.trip.segments || (activeFocus.trip as any).distanceSegments,
      activeFocus.trip.tripEndTime || activeFocus.trip.checkOutTime
    );
  }, [activeFocus]);

  // Map markers: strictly deduplicated (never stack A + employee pin at same point) with rich click-to-address popups
  const markers: MapMarkerItem[] = useMemo(() => {
    if (activeFocus && selectedEmpId) {
      const list: MapMarkerItem[] = [];
      const {
        trip,
        assignment,
        telemetry,
        currentLat,
        currentLng,
        punchInAddress,
        currentAddress,
        speedKmh,
        accuracy,
        heading,
      } = activeFocus;

      const punchInFormatted = (trip.checkInTime || trip.tripStartTime)
        ? new Date(trip.checkInTime || trip.tripStartTime).toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
          })
        : 'Recorded';

      const lastGpsFormatted = telemetry.latestFixAt
        ? new Date(telemetry.latestFixAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
        : 'Pending';

      const hasDistinctStart =
        isValidCoordinate(trip.startLat, trip.startLng) &&
        calculateHaversineMeters(trip.startLat, trip.startLng, currentLat, currentLng) > 35;

      // Only show separate Green A Start Marker when employee has moved > 35m from Punch In
      if (hasDistinctStart) {
        list.push({
          id: `start-${trip.id}`,
          lat: trip.startLat,
          lng: trip.startLng,
          title: `${assignment.employeeName} · Punch In`,
          locationLabel: 'Punch-in location (A)',
          badge: assignment.department,
          address: punchInAddress || undefined,
          recordedAt: `Punch In: ${punchInFormatted}`,
          iconType: 'start',
          details: [{ label: 'Duty Type', value: assignment.dutyType }],
        });
      }

      const locLabel = telemetry.isPunchInOnly
        ? 'Punch-in location'
        : telemetry.isStale
          ? 'Last known'
          : hasDistinctStart
            ? 'Live location'
            : 'Punch-in & Live location';

      list.push({
        id: trip.employeeId,
        lat: currentLat,
        lng: currentLng,
        title: assignment.employeeName,
        locationLabel: locLabel,
        badge: assignment.department,
        address: currentAddress || punchInAddress || undefined,
        punchInTime: punchInFormatted,
        punchInAddress: punchInAddress || undefined,
        recordedAt: telemetry.isStale ? `Last known: ${lastGpsFormatted}` : `Last Fix: ${lastGpsFormatted}`,
        avatar: assignment.employeeAvatar,
        iconType: telemetry.isStale ? 'stale' : 'employee',
        heading,
        speed: speedKmh,
        accuracy,
        pulse: !telemetry.isStale && !telemetry.isPunchInOnly,
        details: [
          { label: 'Duty Type', value: assignment.dutyType },
          { label: 'Travel KM', value: telemetry.distanceLabel, color: '#0E7490' },
          { label: 'Speed · Accuracy', value: `${speedKmh} km/h · ±${accuracy}m` },
          {
            label: 'GPS Status',
            value: `${trip.gpsStatus} (${trip.trackingStatus})`,
            color: !telemetry.isStale && !telemetry.isPunchInOnly ? '#16A34A' : '#D97706',
          },
        ],
      });

      return list;
    }

    // Default: show all active employees across the fleet (one crisp clickable pin per employee)
    return activeTripsWithAssignments.map(
      ({ trip, assignment, telemetry, currentLat, currentLng, punchInAddress, currentAddress, speedKmh, accuracy, heading }) => {
        const tripStartFormatted = new Date(trip.checkInTime || trip.tripStartTime).toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        });
        const lastGpsFormatted = telemetry.latestFixAt
          ? new Date(telemetry.latestFixAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
          : 'Pending';

        return {
          id: trip.employeeId,
          lat: currentLat,
          lng: currentLng,
          title: assignment.employeeName,
          locationLabel: telemetry.locationBadgeLabel,
          badge: assignment.department,
          address: currentAddress || punchInAddress || undefined,
          punchInTime: tripStartFormatted,
          punchInAddress: punchInAddress || undefined,
          recordedAt: telemetry.isStale ? `Last known: ${lastGpsFormatted}` : `Last Fix: ${lastGpsFormatted}`,
          avatar: assignment.employeeAvatar,
          iconType: telemetry.isStale ? 'stale' : 'employee',
          heading,
          speed: speedKmh,
          accuracy,
          pulse: !telemetry.isStale && !telemetry.isPunchInOnly,
          details: [
            { label: 'Duty Type', value: assignment.dutyType },
            { label: 'Travel KM', value: telemetry.distanceLabel, color: '#0E7490' },
            {
              label: 'GPS Status',
              value: `${trip.gpsStatus} (${trip.trackingStatus})`,
              color: !telemetry.isStale && !telemetry.isPunchInOnly ? '#16A34A' : '#D97706',
            },
          ],
        };
      }
    );
  }, [activeTripsWithAssignments, selectedEmpId, activeFocus]);

  const handleMapMarkerClick = (marker: MapMarkerItem) => {
    setIsDesktopCardCollapsed(true);
    if (marker.iconType === 'employee' || marker.iconType === 'stale') {
      const matched = activeTripsWithAssignments.find((x) => x.trip.employeeId === marker.id);
      if (matched) {
        setSelectedEmpId(matched.trip.employeeId);
      }
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Header Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h2 style={{ fontSize: '1.35rem', fontWeight: 800, color: '#0F172A', margin: 0 }}>
              Live Field Staff Tracking
            </h2>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '3px 10px',
                borderRadius: '9999px',
                backgroundColor: '#ECFDF5',
                border: '1px solid #A7F3D0',
                color: '#059669',
                fontSize: '0.72rem',
                fontWeight: 750,
              }}
            >
              <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#10B981', animation: 'ping 1.5s infinite' }} />
              Live Telemetry
            </span>
          </div>
          <p style={{ fontSize: '0.82rem', color: '#64748B', marginTop: '2px', marginBottom: 0 }}>
            Authoritative real-time GPS tracking showing verified movement, travelled road routes, and field visits.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div
            style={{
              padding: '6px 14px',
              borderRadius: '9999px',
              backgroundColor: '#ECFEFF',
              border: '1px solid #A5F3FC',
              color: '#0E7490',
              fontWeight: 750,
              fontSize: '0.82rem',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <Navigation size={14} />
            <span>{activeTripsWithAssignments.length} Active in Field</span>
          </div>
        </div>
      </div>

      {/* Main Layout: Desktop Split View vs Mobile Map-First with 3-State Bottom Sheet */}
      {isMobile ? (
        /* Mobile Map-First Experience */
        <div
          style={{
            position: 'relative',
            backgroundColor: '#FFFFFF',
            borderRadius: '16px',
            border: '1px solid #E2E8F0',
            overflow: 'hidden',
            height: '75vh',
            minHeight: '520px',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {/* Top Floating Staff Quick Switcher Pill */}
          <div
            style={{
              position: 'absolute',
              top: '12px',
              left: '12px',
              right: '12px',
              zIndex: 1000,
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <div
              style={{
                flex: 1,
                backgroundColor: 'rgba(255, 255, 255, 0.95)',
                backdropFilter: 'blur(8px)',
                borderRadius: '12px',
                border: '1px solid #CBD5E1',
                padding: '4px 10px',
                boxShadow: '0 4px 12px rgba(15, 23, 42, 0.1)',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <Users size={14} color="#0E7490" />
              <select
                value={selectedEmpId || (activeFocus?.trip.employeeId || '')}
                onChange={(e) => setSelectedEmpId(e.target.value)}
                style={{
                  border: 'none',
                  outline: 'none',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  backgroundColor: 'transparent',
                  color: '#0F172A',
                  width: '100%',
                }}
              >
                {activeTripsWithAssignments.map(({ trip, assignment, telemetry }) => (
                  <option key={trip.id} value={trip.employeeId}>
                    {assignment.employeeName} ({trip.trackingStatus} · {telemetry.distanceLabel})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Full Screen Map */}
          <div style={{ flex: 1, position: 'relative' }}>
            <TrackingMap
              center={mapCenter}
              zoom={selectedEmpId ? 14 : 12}
              height="100%"
              markers={markers}
              onMarkerClick={handleMapMarkerClick}
              detailedPoints={selectedEmpId ? activeFocus?.trip?.locationPoints || [] : []}
              segments={selectedEmpId ? selectedTripMetrics?.segments || activeFocus?.trip?.segments : []}
              stops={selectedEmpId ? activeFocus?.trip?.stops || [] : []}
              showPlaybackControls={Boolean(selectedEmpId && activeFocus?.trip?.locationPoints && activeFocus.trip.locationPoints.length > 1)}
              showControls={true}
            />
          </div>

          {/* 3-State Bottom Sheet for Selected Employee */}
          {activeFocus && (
            <div
              style={{
                position: 'absolute',
                bottom: 0,
                left: 0,
                right: 0,
                zIndex: 1000,
                backgroundColor: '#FFFFFF',
                borderTopLeftRadius: '20px',
                borderTopRightRadius: '20px',
                boxShadow: '0 -4px 20px rgba(15, 23, 42, 0.15)',
                border: '1px solid #E2E8F0',
                transition: 'height 0.25s ease-in-out',
                height:
                  bottomSheetState === 'collapsed'
                    ? '72px'
                    : bottomSheetState === 'half'
                    ? '240px'
                    : '70vh',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              }}
            >
              {/* Drag Handle & State Toggle Bar */}
              <div
                onClick={() => {
                  setBottomSheetState((prev) =>
                    prev === 'collapsed' ? 'half' : prev === 'half' ? 'expanded' : 'collapsed'
                  );
                }}
                style={{
                  padding: '8px 16px 4px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <div
                  style={{
                    width: '36px',
                    height: '4px',
                    borderRadius: '9999px',
                    backgroundColor: '#CBD5E1',
                    marginBottom: '6px',
                  }}
                />
              </div>

              {/* Collapsed State Summary Row (Always visible at top of sheet) */}
              <div
                style={{
                  padding: '0 16px 8px 16px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  borderBottom: bottomSheetState !== 'collapsed' ? '1px solid #F1F5F9' : 'none',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: '50%',
                      backgroundColor: '#0E7490',
                      color: '#FFFFFF',
                      fontWeight: 800,
                      fontSize: '13px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {activeFocus.assignment.employeeName.charAt(0)}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#0F172A', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {activeFocus.assignment.employeeName}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: '#64748B' }}>
                      {activeFocus.assignment.employeeId} · {activeFocus.assignment.department}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#0E7490' }}>
                      {activeFocus.telemetry.distanceLabel}
                    </div>
                    <div style={{ fontSize: '0.68rem', fontWeight: 700, color: activeFocus.speedKmh > 2 ? '#16A34A' : '#64748B' }}>
                      {activeFocus.speedKmh > 2 ? `Moving · ${activeFocus.speedKmh} km/h` : 'Stationary'}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setBottomSheetState((prev) =>
                        prev === 'collapsed' ? 'half' : prev === 'half' ? 'expanded' : 'collapsed'
                      );
                    }}
                    style={{
                      border: 'none',
                      background: '#F1F5F9',
                      borderRadius: '50%',
                      width: '28px',
                      height: '28px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      color: '#64748B',
                    }}
                  >
                    {bottomSheetState === 'collapsed' ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                  </button>
                </div>
              </div>

              {/* Half & Expanded Details Body */}
              {bottomSheetState !== 'collapsed' && (
                <div style={{ padding: '12px 16px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {/* Location & Duty Info */}
                  <div style={{ fontSize: '0.78rem', color: '#334155', backgroundColor: '#F8FAFC', padding: '10px 12px', borderRadius: '10px', border: '1px solid #E2E8F0' }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '5px', marginBottom: '4px' }}>
                      <MapPin size={13} color="#0E7490" style={{ flexShrink: 0, marginTop: '2px' }} />
                      <span style={{ lineHeight: 1.35 }}>
                        <strong>{activeFocus.telemetry.locationBadgeLabel}:</strong>{' '}
                        {activeFocus.currentAddress || activeFocus.punchInAddress || activeFocus.assignment.customerSiteName}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.72rem', color: '#64748B' }}>
                      <strong>Duty:</strong> {activeFocus.assignment.dutyType}
                    </div>
                  </div>

                  {/* Telemetry Metrics Grid */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', fontSize: '0.72rem' }}>
                    <div style={{ backgroundColor: '#F1F5F9', padding: '8px', borderRadius: '8px', textAlign: 'center' }}>
                      <div style={{ color: '#64748B', fontWeight: 600 }}>Speed</div>
                      <strong style={{ fontSize: '0.85rem', color: '#0F172A' }}>{activeFocus.speedKmh} km/h</strong>
                    </div>
                    <div style={{ backgroundColor: '#F1F5F9', padding: '8px', borderRadius: '8px', textAlign: 'center' }}>
                      <div style={{ color: '#64748B', fontWeight: 600 }}>Accuracy</div>
                      <strong style={{ fontSize: '0.85rem', color: '#0F172A' }}>±{activeFocus.accuracy}m</strong>
                    </div>
                    <div style={{ backgroundColor: '#F1F5F9', padding: '8px', borderRadius: '8px', textAlign: 'center' }}>
                      <div style={{ color: '#64748B', fontWeight: 600 }}>GPS Fix</div>
                      <strong style={{ fontSize: '0.82rem', color: activeFocus.trip.gpsStatus === 'GPS Active' ? '#16A34A' : '#EF4444' }}>
                        {activeFocus.trip.gpsStatus}
                      </strong>
                    </div>
                  </div>

                  {/* Expanded Only: Full inspection & switch personnel carousel */}
                  {bottomSheetState === 'expanded' && (
                    <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div style={{ fontSize: '0.74rem', color: '#64748B' }}>
                        <div><strong>Total Valid Fixes:</strong> {activeFocus.telemetry.validFixCount} GPS fixes</div>
                        <div>
                          <strong>{activeFocus.telemetry.isStale ? 'Last known:' : 'Last Fix:'}</strong>{' '}
                          {activeFocus.telemetry.latestFixAt ? new Date(activeFocus.telemetry.latestFixAt).toLocaleTimeString() : 'Pending'}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => setInspectingAssignment(activeFocus.assignment)}
                        style={{
                          marginTop: '6px',
                          padding: '10px',
                          borderRadius: '10px',
                          border: 'none',
                          backgroundColor: '#0E7490',
                          color: '#FFFFFF',
                          fontSize: '0.82rem',
                          fontWeight: 750,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '6px',
                        }}
                      >
                        <Eye size={15} />
                        <span>View Full Route Audit & Timeline</span>
                      </button>
                    </div>
                  )}

                  {bottomSheetState === 'half' && (
                    <button
                      type="button"
                      onClick={() => setInspectingAssignment(activeFocus.assignment)}
                      style={{
                        padding: '8px',
                        borderRadius: '8px',
                        border: '1px solid #0E7490',
                        backgroundColor: '#ECFEFF',
                        color: '#0E7490',
                        fontSize: '0.78rem',
                        fontWeight: 750,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px',
                      }}
                    >
                      <Eye size={13} />
                      <span>Full Route History</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        /* Desktop Split Layout: Left Staff List + Right Interactive Road Map */
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(300px, 340px) 1fr',
            gap: '16px',
            alignItems: 'stretch',
          }}
          className="live-tracking-split-view"
        >
          {/* Left Sidebar: Active Personnel List */}
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '16px',
              border: '1px solid #E2E8F0',
              boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              maxHeight: '660px',
            }}
          >
            {/* Search & Filter Header */}
            <div style={{ padding: '12px 14px', borderBottom: '1px solid #E2E8F0', backgroundColor: '#F8FAFC', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '6px 10px',
                  borderRadius: '9px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                }}
              >
                <Search size={14} color="#94A3B8" />
                <input
                  type="text"
                  placeholder="Search staff, ID, site..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{ border: 'none', outline: 'none', fontSize: '0.8rem', width: '100%', color: '#0F172A' }}
                />
              </div>

              {/* Filters Row */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                <select
                  value={selectedDept}
                  onChange={(e) => setSelectedDept(e.target.value)}
                  style={{
                    fontSize: '0.72rem',
                    fontWeight: 650,
                    padding: '5px 8px',
                    borderRadius: '7px',
                    border: '1px solid #CBD5E1',
                    backgroundColor: '#FFFFFF',
                    color: '#334155',
                  }}
                >
                  <option value="All">All Depts</option>
                  {departments.map((d) => (
                    <option key={d.id || d.name} value={d.name}>
                      {d.name}
                    </option>
                  ))}
                </select>

                <select
                  value={selectedDuty}
                  onChange={(e) => setSelectedDuty(e.target.value)}
                  style={{
                    fontSize: '0.72rem',
                    fontWeight: 650,
                    padding: '5px 8px',
                    borderRadius: '7px',
                    border: '1px solid #CBD5E1',
                    backgroundColor: '#FFFFFF',
                    color: '#334155',
                  }}
                >
                  <option value="All">All Duties</option>
                  <option value="Permanent Field">Permanent Field</option>
                  <option value="Site Visit">Site Visit</option>
                </select>
              </div>
            </div>

            {/* List Content */}
            <div style={{ overflowY: 'auto', flex: 1, padding: '10px' }}>
              {filteredActiveList.length === 0 ? (
                <div style={{ padding: '48px 16px', textAlign: 'center', color: '#94A3B8', fontSize: '0.82rem' }}>
                  <Users size={32} color="#CBD5E1" style={{ margin: '0 auto 8px auto', display: 'block' }} />
                  No active field personnel found matching filters.
                </div>
              ) : (
                filteredActiveList.map(({ trip, assignment, telemetry, isStationary, speedKmh, currentAddress, punchInAddress }) => {
                  const isSelected = selectedEmpId === trip.employeeId;
                  const isPermanent = assignment.dutyType === 'Permanent Field' || (assignment as any).isPermanentField;
                  const shortLoc = formatCompactAddress(currentAddress || punchInAddress, 3);

                  return (
                    <div
                      key={trip.id}
                      onClick={() => setSelectedEmpId(isSelected ? null : trip.employeeId)}
                      style={{
                        padding: '12px 14px',
                        borderRadius: '12px',
                        border: isSelected ? '2px solid #0E7490' : '1px solid #F1F5F9',
                        backgroundColor: isSelected ? '#ECFEFF' : '#FFFFFF',
                        marginBottom: '8px',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                        boxShadow: isSelected ? '0 4px 12px rgba(14, 116, 144, 0.12)' : 'none',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                          {assignment.employeeAvatar ? (
                            <img
                              src={assignment.employeeAvatar}
                              alt={assignment.employeeName}
                              style={{ width: '34px', height: '34px', borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
                            />
                          ) : (
                            <div
                              style={{
                                width: '34px',
                                height: '34px',
                                borderRadius: '50%',
                                backgroundColor: '#0E7490',
                                color: '#FFFFFF',
                                fontWeight: 800,
                                fontSize: '12px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                              }}
                            >
                              {assignment.employeeName.charAt(0)}
                            </div>
                          )}
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 800, fontSize: '0.86rem', color: '#0F172A', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {assignment.employeeName}
                            </div>
                            <div style={{ fontSize: '0.7rem', color: '#64748B' }}>
                              {assignment.employeeId} · {assignment.department}
                            </div>
                          </div>
                        </div>

                        <span
                          style={{
                            fontSize: '0.68rem',
                            fontWeight: 750,
                            padding: '2px 7px',
                            borderRadius: '9999px',
                            backgroundColor: isPermanent ? '#ECFEFF' : '#FEF3C7',
                            color: isPermanent ? '#0E7490' : '#B45309',
                            flexShrink: 0,
                          }}
                        >
                          {isPermanent ? 'Permanent' : 'Visit'}
                        </span>
                      </div>

                      {shortLoc && (
                        <div
                          title={currentAddress || punchInAddress || ''}
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: '5px',
                            fontSize: '0.72rem',
                            color: '#334155',
                            marginBottom: '6px',
                            lineHeight: 1.32,
                          }}
                        >
                          <MapPin size={12} color={telemetry.isStale ? '#D97706' : '#0E7490'} style={{ flexShrink: 0, marginTop: '2px' }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
                            {(telemetry.isPunchInOnly || telemetry.isStale) && (
                              <strong style={{ color: telemetry.isStale ? '#B45309' : '#0369A1', marginRight: '4px' }}>
                                [{telemetry.locationBadgeLabel}]
                              </strong>
                            )}
                            {shortLoc}
                          </span>
                        </div>
                      )}

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.74rem', marginTop: '6px', paddingTop: '6px', borderTop: '1px dashed #E2E8F0' }}>
                        <span style={{ color: telemetry.isStale ? '#B45309' : isStationary ? '#64748B' : '#0E7490', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: telemetry.isStale ? '#F59E0B' : isStationary ? '#94A3B8' : '#0E7490' }} />
                          {telemetry.isStale ? 'Last known' : isStationary ? 'Stationary' : `Travelling · ${speedKmh} km/h`}
                        </span>
                        <strong style={{ color: telemetry.distancePending ? '#64748B' : '#0E7490', fontSize: '0.8rem' }}>
                          {telemetry.distanceLabel}
                        </strong>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Section: Large Interactive Road Map */}
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '16px',
              border: '1px solid #E2E8F0',
              boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
              overflow: 'hidden',
              minHeight: '660px',
              position: 'relative',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <TrackingMap
              center={mapCenter}
              zoom={selectedEmpId ? 14 : 12}
              height="100%"
              markers={markers}
              onMarkerClick={handleMapMarkerClick}
              detailedPoints={selectedEmpId ? activeFocus?.trip?.locationPoints || [] : []}
              segments={selectedEmpId ? selectedTripMetrics?.segments || activeFocus?.trip?.segments : []}
              stops={selectedEmpId ? activeFocus?.trip?.stops || [] : []}
              showPlaybackControls={Boolean(selectedEmpId && activeFocus?.trip?.locationPoints && activeFocus.trip.locationPoints.length > 1)}
              showControls={true}
            />

            {/* Floating Selected Employee Detail Card (Collapsible) */}
            {activeFocus && (
              <div
                style={{
                  position: 'absolute',
                  top: '12px',
                  left: '12px',
                  zIndex: 500,
                  backgroundColor: 'rgba(255, 255, 255, 0.98)',
                  backdropFilter: 'blur(8px)',
                  borderRadius: '14px',
                  padding: isDesktopCardCollapsed ? '8px 14px' : '12px 16px',
                  border: '1px solid #CBD5E1',
                  boxShadow: '0 6px 18px rgba(15, 23, 42, 0.12)',
                  maxWidth: '370px',
                  transition: 'all 0.2s ease',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', marginBottom: isDesktopCardCollapsed ? 0 : '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <strong style={{ fontSize: '0.92rem', color: '#0F172A' }}>
                      {activeFocus.assignment.employeeName}
                    </strong>
                    <span style={{ fontSize: '0.7rem', color: '#64748B', fontWeight: 600 }}>
                      {activeFocus.assignment.employeeId}
                    </span>
                    {isDesktopCardCollapsed && (
                      <span style={{ fontSize: '0.74rem', color: '#0E7490', fontWeight: 750 }}>
                        · {activeFocus.telemetry.distanceLabel}
                      </span>
                    )}
                  </div>
                  
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <button
                      type="button"
                      onClick={() => setInspectingAssignment(activeFocus.assignment)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '3px 8px',
                        borderRadius: '6px',
                        border: '1px solid #0E7490',
                        backgroundColor: '#ECFEFF',
                        color: '#0E7490',
                        fontSize: '0.7rem',
                        fontWeight: 750,
                        cursor: 'pointer',
                      }}
                    >
                      <Eye size={12} />
                      <span>Audit</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setIsDesktopCardCollapsed(prev => !prev)}
                      title={isDesktopCardCollapsed ? 'Expand telemetry card' : 'Collapse telemetry card'}
                      style={{
                        border: 'none',
                        background: '#F1F5F9',
                        borderRadius: '6px',
                        width: '24px',
                        height: '24px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        color: '#64748B',
                      }}
                    >
                      {isDesktopCardCollapsed ? <Maximize2 size={12} /> : <Minimize2 size={12} />}
                    </button>
                  </div>
                </div>

                {!isDesktopCardCollapsed && (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', fontSize: '0.72rem' }}>
                      <div>
                        <div style={{ color: '#64748B', fontWeight: 600 }}>Travelled KM</div>
                        <strong style={{ color: '#0E7490', fontSize: '0.85rem' }}>
                          {activeFocus.telemetry.distanceLabel}
                        </strong>
                      </div>
                      <div>
                        <div style={{ color: '#64748B', fontWeight: 600 }}>Current Speed</div>
                        <strong style={{ color: '#0F172A', fontSize: '0.85rem' }}>
                          {activeFocus.speedKmh} km/h
                        </strong>
                      </div>
                      <div>
                        <div style={{ color: '#64748B', fontWeight: 600 }}>GPS Status</div>
                        <strong style={{ color: activeFocus.trip.gpsStatus === 'GPS Active' ? '#16A34A' : '#EF4444', fontSize: '0.82rem' }}>
                          ● {activeFocus.trip.gpsStatus}
                        </strong>
                      </div>
                    </div>

                    <div
                      style={{
                        marginTop: '8px',
                        paddingTop: '7px',
                        borderTop: '1px dashed #E2E8F0',
                        fontSize: '0.72rem',
                        color: '#334155',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '5px', lineHeight: 1.35 }}>
                        <MapPin size={13} color={activeFocus.telemetry.isStale ? '#D97706' : '#0E7490'} style={{ flexShrink: 0, marginTop: '1px' }} />
                        <span title={activeFocus.currentAddress || activeFocus.punchInAddress || ''}>
                          <strong style={{ color: activeFocus.telemetry.isStale ? '#B45309' : '#64748B' }}>
                            {activeFocus.telemetry.locationBadgeLabel}:
                          </strong>{' '}
                          <strong style={{ color: '#0F172A' }}>
                            {formatCompactAddress(activeFocus.currentAddress || activeFocus.punchInAddress, 4) ||
                              activeFocus.assignment.customerSiteName}
                          </strong>
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.69rem', color: '#64748B' }}>
                        <span>
                          Duty: <strong>{activeFocus.assignment.dutyType}</strong>
                        </span>
                        <span>
                          {activeFocus.telemetry.latestFixAt
                            ? `${activeFocus.telemetry.isStale ? 'Last known' : 'Fix'} ${new Date(activeFocus.telemetry.latestFixAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })}`
                            : 'Click map pin for details'}
                        </span>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Inspect Activity Modal */}
      {inspectingAssignment && (
        <EmployeeFieldActivityModal
          assignment={inspectingAssignment}
          trip={
            tripSessions.find((t) => t.id === inspectingAssignment.id) ||
            tripSessions.find((t) => t.assignmentId === inspectingAssignment.id) ||
            tripSessions.find(
              (t) =>
                t.employeeId === inspectingAssignment.employeeId &&
                t.status === 'Active'
            )
          }
          onClose={() => setInspectingAssignment(null)}
        />
      )}
    </div>
  );
};
