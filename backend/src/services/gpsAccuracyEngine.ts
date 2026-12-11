// ==============================================================================
// VRM Enterprise HRMS — GPS Accuracy Engine, Road Matching & Distance Classification
// ==============================================================================

import { LocationPoint, FieldVisitDistanceSegment, GpsStatus, TrackingStatus } from '../types/tracking.js';

const DEFAULT_OSRM_BASE_URL = process.env.OSRM_BASE_URL || 'https://router.project-osrm.org';

export interface PointValidationResult {
  accepted: boolean;
  rejectionReason?: string;
  distanceFromPrevMeters: number;
  timeDeltaSeconds: number;
  calculatedSpeedKmh: number;
  isStationary: boolean;
  isGap: boolean;
  gapDurationSeconds: number;
  qualityFlag: 'high' | 'moderate' | 'low_accuracy' | 'rejected';
}

/**
 * Calculates Great-Circle distance between two points in meters using Haversine formula.
 */
export function calculateHaversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371000; // Earth radius in meters
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

export function isTrackingGap(timeDeltaSeconds: number, distanceMeters: number): boolean {
  return (
    (timeDeltaSeconds >= 180 && distanceMeters >= 200) ||
    (timeDeltaSeconds >= 300 && distanceMeters >= 100)
  );
}

/**
 * Validates an incoming GPS point against the previous accepted point.
 * Enforces coordinate bounds, accuracy gates (<=100m with quality flags),
 * duplicate suppression, stationary drift suppression, and jump detection.
 */
export function validateLocationPoint(
  curr: {
    latitude: number;
    longitude: number;
    accuracy?: number;
    speed?: number;
    recordedAt?: string;
  },
  prevAccepted: LocationPoint | null
): PointValidationResult {
  // 1. Basic coordinate range checks
  if (
    typeof curr.latitude !== 'number' ||
    typeof curr.longitude !== 'number' ||
    isNaN(curr.latitude) ||
    isNaN(curr.longitude) ||
    curr.latitude < -90 ||
    curr.latitude > 90 ||
    curr.longitude < -180 ||
    curr.longitude > 180
  ) {
    return {
      accepted: false,
      rejectionReason: 'Invalid coordinate bounds',
      distanceFromPrevMeters: 0,
      timeDeltaSeconds: 0,
      calculatedSpeedKmh: 0,
      isStationary: false,
      isGap: false,
      gapDurationSeconds: 0,
      qualityFlag: 'rejected',
    };
  }

  // Null Island check (0.0, 0.0)
  if (Math.abs(curr.latitude) < 0.0001 && Math.abs(curr.longitude) < 0.0001) {
    return {
      accepted: false,
      rejectionReason: 'Null Island (0,0) coordinate rejected',
      distanceFromPrevMeters: 0,
      timeDeltaSeconds: 0,
      calculatedSpeedKmh: 0,
      isStationary: false,
      isGap: false,
      gapDurationSeconds: 0,
      qualityFlag: 'rejected',
    };
  }

  // 2. Accuracy Gate: Discard extreme low-accuracy fixes (> 100 meters), flag quality tiers
  const accuracy = typeof curr.accuracy === 'number' && !isNaN(curr.accuracy) ? curr.accuracy : 15;
  if (accuracy > 100) {
    return {
      accepted: false,
      rejectionReason: `Low GPS accuracy (${Math.round(accuracy)}m > 100m threshold)`,
      distanceFromPrevMeters: 0,
      timeDeltaSeconds: 0,
      calculatedSpeedKmh: 0,
      isStationary: false,
      isGap: false,
      gapDurationSeconds: 0,
      qualityFlag: 'rejected',
    };
  }

  const qualityFlag: 'high' | 'moderate' | 'low_accuracy' =
    accuracy <= 25 ? 'high' : accuracy <= 50 ? 'moderate' : 'low_accuracy';

  // If this is the first point of the trip
  if (!prevAccepted) {
    return {
      accepted: true,
      distanceFromPrevMeters: 0,
      timeDeltaSeconds: 0,
      calculatedSpeedKmh: 0,
      isStationary: false,
      isGap: false,
      gapDurationSeconds: 0,
      qualityFlag,
    };
  }

  // 3. Time delta check
  const currTime = curr.recordedAt ? new Date(curr.recordedAt).getTime() : Date.now();
  const prevTime = new Date(prevAccepted.recordedAt).getTime();
  const timeDeltaSeconds = Math.max(0, (currTime - prevTime) / 1000);

  // Reject out-of-order timestamps
  if (currTime < prevTime - 5000) {
    return {
      accepted: false,
      rejectionReason: 'Out-of-order timestamp',
      distanceFromPrevMeters: 0,
      timeDeltaSeconds,
      calculatedSpeedKmh: 0,
      isStationary: false,
      isGap: false,
      gapDurationSeconds: 0,
      qualityFlag: 'rejected',
    };
  }

  const distanceMeters = calculateHaversineMeters(
    prevAccepted.latitude,
    prevAccepted.longitude,
    curr.latitude,
    curr.longitude
  );

  // 4. Duplicate Point Filter
  if (distanceMeters < 1.5 && timeDeltaSeconds <= 3) {
    return {
      accepted: false,
      rejectionReason: 'Duplicate GPS fix',
      distanceFromPrevMeters: 0,
      timeDeltaSeconds,
      calculatedSpeedKmh: 0,
      isStationary: true,
      isGap: false,
      gapDurationSeconds: 0,
      qualityFlag: 'rejected',
    };
  }

  // 5. Stationary Drift Suppression
  // Suppress jitter < 8m (or < 14m when accuracy > 35m).
  // CRITICAL: Point IS ACCEPTED as a valid device heartbeat, but accumulates 0 meters.
  // This updates last_gps_update, reflects Stationary status, and prevents stale timeouts without false KM.
  const declaredSpeed = curr.speed ?? 0;
  const effectiveSpeedKmh =
    timeDeltaSeconds > 0 ? (distanceMeters / timeDeltaSeconds) * 3.6 : declaredSpeed;

  const minMovementMeters = accuracy > 35 ? Math.max(14, Math.min(25, accuracy * 0.35)) : 8;
  if (distanceMeters < minMovementMeters) {
    return {
      accepted: true,
      distanceFromPrevMeters: 0,
      timeDeltaSeconds,
      calculatedSpeedKmh: 0,
      isStationary: true,
      isGap: false,
      gapDurationSeconds: 0,
      qualityFlag,
    };
  }

  // 6. Jump & Impossible Speed Filter (> 140 km/h over short intervals or > 50 km jump)
  if ((timeDeltaSeconds > 0 && timeDeltaSeconds < 120 && effectiveSpeedKmh > 140) || distanceMeters > 50000) {
    return {
      accepted: false,
      rejectionReason: `Impossible GPS jump (${Math.round(effectiveSpeedKmh)} km/h > 140 km/h)`,
      distanceFromPrevMeters: distanceMeters,
      timeDeltaSeconds,
      calculatedSpeedKmh: Math.round(effectiveSpeedKmh * 10) / 10,
      isStationary: false,
      isGap: false,
      gapDurationSeconds: 0,
      qualityFlag: 'rejected',
    };
  }

  // 7. Background Gap Detection
  const isGap = isTrackingGap(timeDeltaSeconds, distanceMeters);

  return {
    accepted: true,
    distanceFromPrevMeters: distanceMeters,
    timeDeltaSeconds,
    calculatedSpeedKmh: Math.round(effectiveSpeedKmh * 10) / 10,
    isStationary: false,
    isGap,
    gapDurationSeconds: isGap ? Math.round(timeDeltaSeconds) : 0,
    qualityFlag,
  };
}

/**
 * Conservatively estimates road-network distance between two points when needed.
 * NOTE: Never used to inflate unrecorded GPS gaps into verified KM!
 */
export function estimateRoadDistanceMeters(haversineMeters: number): number {
  if (haversineMeters <= 50) return haversineMeters;
  if (haversineMeters <= 500) return Math.round(haversineMeters * 1.15);
  if (haversineMeters <= 2000) return Math.round(haversineMeters * 1.2);
  return Math.round(haversineMeters * 1.25);
}

/**
 * Converts meters to kilometers with 2 decimal places.
 */
export function metersToKm(meters: number): number {
  return Math.round(((Number(meters) || 0) / 1000) * 100) / 100;
}

/**
 * Formats kilometers as string with 2 decimal places and 'KM' suffix (e.g. "12.45 KM").
 */
export function formatKmDisplay(km: number): string {
  return `${(Number(km) || 0).toFixed(2)} KM`;
}

/**
 * Server-side OSRM road matching helper for contiguous recorded GPS traces.
 * Never matches across unrecorded GPS gaps.
 */
export async function matchContiguousTraceOnServer(
  cluster: LocationPoint[],
  osrmBaseUrl: string = DEFAULT_OSRM_BASE_URL
): Promise<{ coordinates: [number, number][]; distanceMeters: number } | null> {
  if (!cluster || cluster.length < 2) return null;

  let straightMeters = 0;
  for (let i = 1; i < cluster.length; i++) {
    straightMeters += calculateHaversineMeters(
      cluster[i - 1].latitude,
      cluster[i - 1].longitude,
      cluster[i].latitude,
      cluster[i].longitude
    );
  }
  if (straightMeters < 8) {
    return {
      coordinates: cluster.map((p) => [p.latitude, p.longitude]),
      distanceMeters: Math.round(straightMeters * 10) / 10,
    };
  }

  const sampled =
    cluster.length <= 80
      ? cluster
      : cluster.filter(
          (_, idx) => idx === 0 || idx === cluster.length - 1 || idx % Math.ceil(cluster.length / 75) === 0
        );
  const coordsParam = sampled.map((p) => `${p.longitude},${p.latitude}`).join(';');

  try {
    if (sampled.length >= 3) {
      const timestamps: number[] = [];
      let monotonic = true;
      for (let i = 0; i < sampled.length; i++) {
        const ts = Math.floor(new Date(sampled[i].recordedAt).getTime() / 1000);
        if (i > 0 && ts <= timestamps[i - 1]) {
          timestamps.push(timestamps[i - 1] + 1);
        } else if (isNaN(ts)) {
          monotonic = false;
          break;
        } else {
          timestamps.push(ts);
        }
      }
      const radiuses = sampled
        .map((p) => Math.max(10, Math.min(50, Math.round(p.accuracy || 15))))
        .join(';');
      const matchUrl = `${osrmBaseUrl}/match/v1/driving/${coordsParam}?overview=full&geometries=geojson&tidy=true&radiuses=${radiuses}${
        monotonic ? `&timestamps=${timestamps.join(';')}` : ''
      }`;
      const res = await fetch(matchUrl);
      if (res.ok) {
        const data: any = await res.json();
        if (data?.code === 'Ok' && Array.isArray(data.matchings) && data.matchings.length > 0) {
          const allCoords: [number, number][] = [];
          let totalMatchedMeters = 0;
          for (const m of data.matchings) {
            totalMatchedMeters += Number(m.distance) || 0;
            const geoCoords: [number, number][] = (m.geometry?.coordinates || []).map(
              (c: [number, number]) => [c[1], c[0]]
            );
            for (const pt of geoCoords) {
              if (
                allCoords.length === 0 ||
                allCoords[allCoords.length - 1][0] !== pt[0] ||
                allCoords[allCoords.length - 1][1] !== pt[1]
              ) {
                allCoords.push(pt);
              }
            }
          }
          if (allCoords.length >= 2 && totalMatchedMeters <= straightMeters * 2.5 + 120) {
            return {
              coordinates: allCoords,
              distanceMeters: Math.round(totalMatchedMeters * 10) / 10,
            };
          }
        }
      }
    }

    const routeUrl = `${osrmBaseUrl}/route/v1/driving/${coordsParam}?overview=full&geometries=geojson&continue_straight=default`;
    const routeRes = await fetch(routeUrl);
    if (routeRes.ok) {
      const routeData: any = await routeRes.json();
      const route = routeData?.routes?.[0];
      if (routeData?.code === 'Ok' && route?.geometry?.coordinates?.length >= 2) {
        const matchedDist = Number(route.distance) || straightMeters;
        if (matchedDist <= straightMeters * 2.4 + 100) {
          const coords: [number, number][] = route.geometry.coordinates.map(
            (c: [number, number]) => [c[1], c[0]]
          );
          return {
            coordinates: coords,
            distanceMeters: Math.round(matchedDist * 10) / 10,
          };
        }
      }
    }
  } catch {
    // Ignore external OSRM failure and fall back to recorded points
  }

  return null;
}

/**
 * Pure route metrics calculator for backend verification and trip audit.
 */
export function calculateBackendRouteMetrics(
  points: LocationPoint[],
  tripEndTime?: string
): {
  recordedDistanceMeters: number;
  roadMatchedDistanceMeters: number;
  verifiedDistanceMeters: number;
  unverifiedDistanceMeters: number;
  verifiedKm: number;
  unverifiedGapKm: number;
  missingIntervalsCount: number;
  missingDurationSeconds: number;
  gpsDataQuality: 'Verified' | 'Partial (Gaps Detected)' | 'Insufficient GPS Data';
  segments: FieldVisitDistanceSegment[];
} {
  const validPoints = (points || [])
    .filter((p) => p && !p.isRejected)
    .slice()
    .sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime());

  if (validPoints.length < 2) {
    return {
      recordedDistanceMeters: 0,
      roadMatchedDistanceMeters: 0,
      verifiedDistanceMeters: 0,
      unverifiedDistanceMeters: 0,
      verifiedKm: 0,
      unverifiedGapKm: 0,
      missingIntervalsCount: 0,
      missingDurationSeconds: 0,
      gpsDataQuality: 'Insufficient GPS Data',
      segments: [],
    };
  }

  let recordedMeters = 0;
  let unverifiedMeters = 0;
  let missingIntervalsCount = 0;
  let missingDurationSeconds = 0;
  const segments: FieldVisitDistanceSegment[] = [];

  for (let i = 1; i < validPoints.length; i++) {
    const prev = validPoints[i - 1];
    const curr = validPoints[i];
    const dist = calculateHaversineMeters(prev.latitude, prev.longitude, curr.latitude, curr.longitude);
    const timeDelta = Math.max(
      0,
      (new Date(curr.recordedAt).getTime() - new Date(prev.recordedAt).getTime()) / 1000
    );
    if (dist > 50000) continue;

    if (isTrackingGap(timeDelta, dist)) {
      unverifiedMeters += dist;
      missingIntervalsCount++;
      missingDurationSeconds += Math.round(timeDelta);
      segments.push({
        id: `seg-${i}`,
        tripId: curr.tripId,
        segmentType: 'unverified_gap',
        startLat: prev.latitude,
        startLng: prev.longitude,
        endLat: curr.latitude,
        endLng: curr.longitude,
        startTime: prev.recordedAt,
        endTime: curr.recordedAt,
        distanceMeters: dist,
        durationSeconds: Math.round(timeDelta),
        coordinates: [
          [prev.latitude, prev.longitude],
          [curr.latitude, curr.longitude],
        ],
        createdAt: curr.recordedAt,
      });
    } else {
      recordedMeters += dist;
      segments.push({
        id: `seg-${i}`,
        tripId: curr.tripId,
        segmentType: 'recorded',
        startLat: prev.latitude,
        startLng: prev.longitude,
        endLat: curr.latitude,
        endLng: curr.longitude,
        startTime: prev.recordedAt,
        endTime: curr.recordedAt,
        distanceMeters: dist,
        durationSeconds: Math.round(timeDelta),
        coordinates: [
          [prev.latitude, prev.longitude],
          [curr.latitude, curr.longitude],
        ],
        createdAt: curr.recordedAt,
      });
    }
  }

  if (tripEndTime && validPoints.length > 0) {
    const lastPt = validPoints[validPoints.length - 1];
    const trailingSec = Math.round(
      (new Date(tripEndTime).getTime() - new Date(lastPt.recordedAt).getTime()) / 1000
    );
    if (trailingSec >= 300) {
      missingIntervalsCount++;
      missingDurationSeconds += trailingSec;
    }
  }

  const verifiedKm = metersToKm(recordedMeters);
  const unverifiedGapKm = metersToKm(unverifiedMeters);
  const gpsDataQuality =
    missingIntervalsCount > 0 || unverifiedMeters > 0 ? 'Partial (Gaps Detected)' : 'Verified';

  return {
    recordedDistanceMeters: Math.round(recordedMeters * 10) / 10,
    roadMatchedDistanceMeters: Math.round(recordedMeters * 10) / 10,
    verifiedDistanceMeters: Math.round(recordedMeters * 10) / 10,
    unverifiedDistanceMeters: Math.round(unverifiedMeters * 10) / 10,
    verifiedKm,
    unverifiedGapKm,
    missingIntervalsCount,
    missingDurationSeconds,
    gpsDataQuality,
    segments,
  };
}

export interface EvaluatedSessionPoint {
  point: LocationPoint;
  isRejected: boolean;
  rejectionReason?: string;
  distanceFromPrevMeters: number;
  isStationary: boolean;
  isGap: boolean;
  gapDurationSeconds: number;
  calculatedSpeedKmh: number;
}

export interface RecomputedSessionMetrics {
  rawCount: number;
  validFixCount: number;
  rejectedCount: number;
  recordedDistanceMeters: number;
  unverifiedDistanceMeters: number;
  confirmedKm: number;
  distancePending: boolean;
  isPunchInOnly: boolean;
  latestValidFix: LocationPoint | null;
  lastSpeedKmh: number;
  gpsQuality: 'No GPS Data' | 'Insufficient GPS Data' | 'GPS Gaps Detected' | 'Good GPS Data' | 'Partial GPS Data';
  evaluatedById: Map<string, EvaluatedSessionPoint>;
  validPoints: LocationPoint[];
}

const PUNCH_IN_ONLY_SOURCES = new Set(['face_punch_in', 'start_point']);

/**
 * Authoritative deterministic session metrics calculator.
 * Re-evaluates ALL captured points for a single session strictly in capture-time order (`recordedAt ASC`),
 * deduplicating by ID, filtering invalid coords/accuracy (>100m)/duplicates/unrealistic jumps,
 * and suppressing stationary drift using a movement anchor so offline out-of-order replays
 * produce exact, reproducible travel KM.
 */
export function recomputeSessionMetricsFromPoints(
  points: LocationPoint[]
): RecomputedSessionMetrics {
  const dedupedById = new Map<string, LocationPoint>();
  for (let i = 0; i < (points || []).length; i++) {
    const pt = points[i];
    if (!pt) continue;
    const key = String(pt.id || `idx-${i}`);
    if (!dedupedById.has(key)) {
      dedupedById.set(key, pt);
    }
  }

  const ordered = Array.from(dedupedById.values()).sort((a, b) => {
    const ta = new Date(a.recordedAt || 0).getTime();
    const tb = new Date(b.recordedAt || 0).getTime();
    const safeA = Number.isFinite(ta) ? ta : 0;
    const safeB = Number.isFinite(tb) ? tb : 0;
    if (safeA !== safeB) return safeA - safeB;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });

  const evaluatedById = new Map<string, EvaluatedSessionPoint>();
  const validPoints: LocationPoint[] = [];

  let prevAccepted: LocationPoint | null = null;
  let movementAnchor: LocationPoint | null = null;
  let recordedDistanceMeters = 0;
  let unverifiedDistanceMeters = 0;
  let rejectedCount = 0;
  let lastSpeedKmh = 0;

  for (const pt of ordered) {
    const ptId = String(pt.id || '');
    const lat = Number(pt.latitude);
    const lng = Number(pt.longitude);
    const accuracy = typeof pt.accuracy === 'number' && Number.isFinite(pt.accuracy) ? pt.accuracy : 15;

    // 1. Coordinate bounds + Null Island
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180 ||
      (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001)
    ) {
      rejectedCount++;
      evaluatedById.set(ptId, {
        point: pt,
        isRejected: true,
        rejectionReason: 'Invalid coordinate bounds',
        distanceFromPrevMeters: 0,
        isStationary: false,
        isGap: false,
        gapDurationSeconds: 0,
        calculatedSpeedKmh: 0,
      });
      continue;
    }

    // 2. Accuracy gate (> 100m rejected)
    if (accuracy > 100) {
      rejectedCount++;
      evaluatedById.set(ptId, {
        point: pt,
        isRejected: true,
        rejectionReason: `Low GPS accuracy (${Math.round(accuracy)}m > 100m threshold)`,
        distanceFromPrevMeters: 0,
        isStationary: false,
        isGap: false,
        gapDurationSeconds: 0,
        calculatedSpeedKmh: 0,
      });
      continue;
    }

    if (!prevAccepted || !movementAnchor) {
      prevAccepted = pt;
      movementAnchor = pt;
      validPoints.push(pt);
      evaluatedById.set(ptId, {
        point: pt,
        isRejected: false,
        distanceFromPrevMeters: 0,
        isStationary: false,
        isGap: false,
        gapDurationSeconds: 0,
        calculatedSpeedKmh: 0,
      });
      continue;
    }

    const currMs = new Date(pt.recordedAt || 0).getTime();
    const prevMs = new Date(prevAccepted.recordedAt || 0).getTime();
    const timeDeltaSeconds = Math.max(0, (currMs - prevMs) / 1000);

    const distFromPrev = calculateHaversineMeters(
      prevAccepted.latitude,
      prevAccepted.longitude,
      lat,
      lng
    );

    // 3. Duplicate GPS fix suppression
    // Reject rapid duplicate bursts from the same source (<= 3s & < 1.5m) or identical-timestamp replays (< 1s & < 1.5m).
    // Allow a genuinely newer live tracker fix (>= 1s after face_punch_in) to confirm initial stationary lock.
    const prevSource = String(prevAccepted.source || '').trim().toLowerCase();
    const currSource = String(pt.source || '').trim().toLowerCase();
    const isSameSourceOrSubSecond = prevSource === currSource || timeDeltaSeconds < 1;
    if (distFromPrev < 1.5 && timeDeltaSeconds <= 3 && isSameSourceOrSubSecond) {
      rejectedCount++;
      evaluatedById.set(ptId, {
        point: pt,
        isRejected: true,
        rejectionReason: 'Duplicate GPS fix',
        distanceFromPrevMeters: 0,
        isStationary: true,
        isGap: false,
        gapDurationSeconds: 0,
        calculatedSpeedKmh: 0,
      });
      continue;
    }

    const distFromAnchor = calculateHaversineMeters(
      movementAnchor.latitude,
      movementAnchor.longitude,
      lat,
      lng
    );
    const anchorMs = new Date(movementAnchor.recordedAt || 0).getTime();
    const anchorDeltaSeconds = Math.max(0, (currMs - anchorMs) / 1000);
    const speedFromPrevKmh = timeDeltaSeconds > 0 ? (distFromPrev / timeDeltaSeconds) * 3.6 : 0;
    const speedFromAnchorKmh = anchorDeltaSeconds > 0 ? (distFromAnchor / anchorDeltaSeconds) * 3.6 : 0;

    // 4. Unrealistic GPS jump / impossible speed (> 140 km/h over short interval or > 50 km jump)
    if (
      distFromPrev > 50000 ||
      distFromAnchor > 50000 ||
      (timeDeltaSeconds > 0 && timeDeltaSeconds < 120 && speedFromPrevKmh > 140)
    ) {
      rejectedCount++;
      evaluatedById.set(ptId, {
        point: pt,
        isRejected: true,
        rejectionReason: `Impossible GPS jump (${Math.round(speedFromPrevKmh)} km/h > 140 km/h)`,
        distanceFromPrevMeters: distFromPrev,
        isStationary: false,
        isGap: false,
        gapDurationSeconds: 0,
        calculatedSpeedKmh: Math.round(speedFromPrevKmh * 10) / 10,
      });
      continue;
    }

    // 5. Stationary drift suppression relative to movement anchor
    // Keeps anchor fixed while stationary so tiny ±4m indoor oscillations never accumulate false KM,
    // while genuine walking (>= 8m, or >= 14m when accuracy > 35m) advances the anchor and records every leg.
    const minMovementMeters = accuracy > 35 ? Math.max(14, Math.min(25, accuracy * 0.35)) : 8;
    if (distFromAnchor < minMovementMeters) {
      prevAccepted = pt;
      lastSpeedKmh = 0;
      validPoints.push(pt);
      evaluatedById.set(ptId, {
        point: pt,
        isRejected: false,
        distanceFromPrevMeters: 0,
        isStationary: true,
        isGap: false,
        gapDurationSeconds: 0,
        calculatedSpeedKmh: 0,
      });
      continue;
    }

    // 6. Real movement leg (check whether it crossed an unrecorded tracking gap)
    const gapDetected = isTrackingGap(timeDeltaSeconds, distFromAnchor);
    if (gapDetected) {
      unverifiedDistanceMeters += distFromAnchor;
    } else {
      recordedDistanceMeters += distFromAnchor;
    }

    const effectiveSpeed = Math.round(
      (timeDeltaSeconds > 0 ? speedFromPrevKmh : speedFromAnchorKmh) * 10
    ) / 10;
    lastSpeedKmh = gapDetected ? 0 : effectiveSpeed;
    prevAccepted = pt;
    movementAnchor = pt;
    validPoints.push(pt);
    evaluatedById.set(ptId, {
      point: pt,
      isRejected: false,
      distanceFromPrevMeters: distFromAnchor,
      isStationary: false,
      isGap: gapDetected,
      gapDurationSeconds: gapDetected ? Math.round(timeDeltaSeconds) : 0,
      calculatedSpeedKmh: effectiveSpeed,
    });
  }

  const validFixCount = validPoints.length;
  const confirmedKm = metersToKm(recordedDistanceMeters);
  const latestValidFix = validFixCount > 0 ? validPoints[validFixCount - 1] : null;
  const isPunchInOnly =
    validFixCount <= 1 ||
    validPoints.every((p) => PUNCH_IN_ONLY_SOURCES.has(String(p.source || '').trim().toLowerCase()));

  let gpsQuality: RecomputedSessionMetrics['gpsQuality'] = 'No GPS Data';
  if (ordered.length === 0) {
    gpsQuality = 'No GPS Data';
  } else if (validFixCount <= 1) {
    gpsQuality = 'Insufficient GPS Data';
  } else if (unverifiedDistanceMeters > 0) {
    gpsQuality = 'GPS Gaps Detected';
  } else if (validFixCount >= 5) {
    gpsQuality = 'Good GPS Data';
  } else {
    gpsQuality = 'Partial GPS Data';
  }

  return {
    rawCount: ordered.length,
    validFixCount,
    rejectedCount,
    recordedDistanceMeters: Math.round(recordedDistanceMeters * 10) / 10,
    unverifiedDistanceMeters: Math.round(unverifiedDistanceMeters * 10) / 10,
    confirmedKm,
    distancePending: validFixCount < 2,
    isPunchInOnly,
    latestValidFix,
    lastSpeedKmh,
    gpsQuality,
    evaluatedById,
    validPoints,
  };
}

export type AccurateGpsStatus = GpsStatus;

/**
 * Derives accurate GPS status and tracking status based on real telemetry, elapsed time, and session state.
 * Never displays 'GPS Active' when last GPS update occurred hours ago.
 */
export function deriveAccurateGpsStatus(params: {
  tripStatus: string;
  trackingStatus?: string;
  lastGpsUpdate?: string | null;
  speedKmh?: number;
  accuracyMeters?: number;
  deviceError?: string;
}): { gpsStatus: GpsStatus; trackingStatus: TrackingStatus } {
  const normStatus = String(params.tripStatus || '').trim().toLowerCase();

  if (normStatus === 'completed') {
    return { gpsStatus: 'Completed', trackingStatus: 'Completed' };
  }
  if (normStatus === 'cancelled' || normStatus === 'stopped') {
    return { gpsStatus: 'Tracking Stopped', trackingStatus: 'Tracking Stopped' };
  }

  if (params.deviceError === 'PERMISSION_DENIED') {
    return { gpsStatus: 'Permission Denied', trackingStatus: 'Permission Denied' };
  }
  if (params.deviceError === 'POSITION_UNAVAILABLE' || params.deviceError === 'GPS_DISABLED') {
    return { gpsStatus: 'GPS Disabled', trackingStatus: 'GPS Disabled' };
  }

  if (!params.lastGpsUpdate) {
    return { gpsStatus: 'Offline', trackingStatus: 'Pending GPS Fix' };
  }

  const elapsedMs = Date.now() - new Date(params.lastGpsUpdate).getTime();
  const elapsedMinutes = elapsedMs / (1000 * 60);

  // If last update was > 45 minutes ago: Offline
  if (elapsedMinutes >= 45) {
    return { gpsStatus: 'Offline', trackingStatus: 'Offline' };
  }
  // If last update was 15 - 45 minutes ago: Stale Location
  if (elapsedMinutes >= 15) {
    return { gpsStatus: 'Stale Location', trackingStatus: 'Stationary (Stale)' };
  }
  // If last update was 5 - 15 minutes ago, or accuracy > 45m: GPS Weak
  if (elapsedMinutes >= 5 || (params.accuracyMeters && params.accuracyMeters > 45)) {
    return { gpsStatus: 'GPS Weak', trackingStatus: (params.trackingStatus as TrackingStatus) || 'Stationary' };
  }

  // Fresh fix (< 5 minutes)
  const speed = params.speedKmh ?? 0;
  if (speed > 3 || params.trackingStatus === 'Travelling') {
    return { gpsStatus: 'Travelling', trackingStatus: 'Travelling' };
  }
  if (params.trackingStatus === 'Arrived at destination') {
    return { gpsStatus: 'Active', trackingStatus: 'Arrived at destination' };
  }
  return { gpsStatus: 'Stationary', trackingStatus: 'Stationary' };
}

