import { describe, it, expect } from 'vitest';
import {
  recomputeSessionMetricsFromPoints,
  calculateHaversineMeters,
} from '../src/services/gpsAccuracyEngine';
import { resolveAttendanceDayWindow } from '../src/services/attendanceDayEngine';
import { LocationPoint } from '../src/types/tracking';

const BASE_LAT = 13.0529766;
const BASE_LNG = 80.1543032;

// Helper to offset lat/lng accurately by meters North and East
function offsetMeters(lat: number, lng: number, northMeters: number, eastMeters: number) {
  const dLat = northMeters / 111320;
  const dLng = eastMeters / (111320 * Math.cos((lat * Math.PI) / 180));
  return {
    latitude: Number((lat + dLat).toFixed(7)),
    longitude: Number((lng + dLng).toFixed(7)),
  };
}

function makePoint(overrides: Partial<LocationPoint> & { id: string; recordedAt: string }): LocationPoint {
  return {
    tripId: 'trip-e2e-001',
    assignmentId: 'assign-e2e-001',
    employeeId: 'VRM-042',
    latitude: BASE_LAT,
    longitude: BASE_LNG,
    accuracy: 10,
    speed: 0,
    source: 'flutter_mobile',
    syncedOffline: false,
    ...overrides,
  };
}

describe('Field Duty & GPS Tracking End-to-End Accuracy', () => {
  it('marks 1-point punch-in-only session as Distance pending and punch-in-only', () => {
    const t0 = new Date('2026-12-11T04:18:06.000Z').toISOString();
    const res = recomputeSessionMetricsFromPoints([
      makePoint({ id: 'p-punch-in', recordedAt: t0, source: 'face_punch_in', accuracy: 12 }),
    ]);

    expect(res.validFixCount).toBe(1);
    expect(res.distancePending).toBe(true);
    expect(res.isPunchInOnly).toBe(true);
    expect(res.confirmedKm).toBe(0);
    expect(res.latestValidFix?.id).toBe('p-punch-in');
  });

  it('verifies stationary start with +-4m indoor drift as 0.00 km (not Distance pending)', () => {
    const baseMs = Date.parse('2026-12-11T04:18:06.000Z');
    const p1 = makePoint({
      id: 'st-1',
      recordedAt: new Date(baseMs).toISOString(),
      source: 'face_punch_in',
      accuracy: 12,
    });
    // Fresh mobile fix 2 seconds later while stationary (<1.5m from punch-in, different source)
    const p2 = makePoint({
      id: 'st-2',
      recordedAt: new Date(baseMs + 2_000).toISOString(),
      source: 'flutter_mobile',
      ...offsetMeters(BASE_LAT, BASE_LNG, 0.5, 0.2),
      accuracy: 9,
    });
    // Stationary drift +-4m oscillations over 3 minutes
    const p3 = makePoint({
      id: 'st-3',
      recordedAt: new Date(baseMs + 62_000).toISOString(),
      source: 'flutter_mobile',
      ...offsetMeters(BASE_LAT, BASE_LNG, 3.8, -2.5),
      accuracy: 11,
    });
    const p4 = makePoint({
      id: 'st-4',
      recordedAt: new Date(baseMs + 122_000).toISOString(),
      source: 'flutter_mobile',
      ...offsetMeters(BASE_LAT, BASE_LNG, -3.1, 3.4),
      accuracy: 10,
    });

    const res = recomputeSessionMetricsFromPoints([p1, p2, p3, p4]);
    expect(res.validFixCount).toBe(4);
    expect(res.distancePending).toBe(false);
    expect(res.isPunchInOnly).toBe(false);
    expect(res.confirmedKm).toBe(0);
    expect(res.latestValidFix?.id).toBe('st-4');
  });

  it('accurately measures an outdoor walk with a 90-degree turn (200m N + 150m E = 0.35 km) and rejects duplicates, noise, and jumps', () => {
    const baseMs = Date.parse('2026-12-11T05:00:00.000Z');
    const walkPoints: LocationPoint[] = [
      // Start (0m, 0m)
      makePoint({ id: 'w-0', recordedAt: new Date(baseMs).toISOString(), source: 'face_punch_in', accuracy: 8 }),
      // Walk North: 50m, 100m, 150m, 200m (at ~1.4 m/s -> 35s per 50m)
      makePoint({ id: 'w-1', recordedAt: new Date(baseMs + 35_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 50, 0), accuracy: 8 }),
      // Rapid duplicate burst 1s later (< 1.5m) -> must be rejected
      makePoint({ id: 'w-1-dup', recordedAt: new Date(baseMs + 36_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 50.4, 0.1), accuracy: 8 }),
      // Low accuracy spike (160m) -> must be rejected
      makePoint({ id: 'w-noise', recordedAt: new Date(baseMs + 50_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 280, 90), accuracy: 160 }),
      // Unrealistic teleport jump (2 km in 10s = 720 km/h) -> must be rejected
      makePoint({ id: 'w-jump', recordedAt: new Date(baseMs + 60_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 2050, 0), accuracy: 10 }),
      makePoint({ id: 'w-2', recordedAt: new Date(baseMs + 70_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 100, 0), accuracy: 9 }),
      makePoint({ id: 'w-3', recordedAt: new Date(baseMs + 105_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 150, 0), accuracy: 8 }),
      // 90-degree turn corner at (200m N, 0m E)
      makePoint({ id: 'w-4', recordedAt: new Date(baseMs + 140_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 200, 0), accuracy: 7 }),
      // Walk East: 50m, 100m, 150m
      makePoint({ id: 'w-5', recordedAt: new Date(baseMs + 175_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 200, 50), accuracy: 8 }),
      makePoint({ id: 'w-6', recordedAt: new Date(baseMs + 210_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 200, 100), accuracy: 8 }),
      makePoint({ id: 'w-7', recordedAt: new Date(baseMs + 245_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 200, 150), accuracy: 7 }),
    ];

    const res = recomputeSessionMetricsFromPoints(walkPoints);

    // Expected geometric ground truth: 200m North + 150m East = 350m = 0.35 km
    expect(res.validFixCount).toBe(8);
    expect(res.rejectedCount).toBe(3);
    expect(res.distancePending).toBe(false);
    expect(res.recordedDistanceMeters).toBeGreaterThanOrEqual(345);
    expect(res.recordedDistanceMeters).toBeLessThanOrEqual(355);
    expect(res.confirmedKm).toBe(0.35);
    expect(res.latestValidFix?.id).toBe('w-7');

    // Verify rejected IDs specifically
    expect(res.evaluatedById.get('w-1-dup')?.isRejected).toBe(true);
    expect(res.evaluatedById.get('w-noise')?.isRejected).toBe(true);
    expect(res.evaluatedById.get('w-jump')?.isRejected).toBe(true);

    // Verify Haversine corner sanity: straight-line start-to-end is sqrt(200^2+150^2) = 250m,
    // proving consecutive capture-time legs (350m) were summed around the 90-degree turn!
    const straightLine = calculateHaversineMeters(
      walkPoints[0].latitude,
      walkPoints[0].longitude,
      walkPoints[walkPoints.length - 1].latitude,
      walkPoints[walkPoints.length - 1].longitude
    );
    expect(straightLine).toBeGreaterThanOrEqual(245);
    expect(straightLine).toBeLessThanOrEqual(255);
  });

  it('recomputes identically when offline queued points arrive out of order or with duplicate ID retries', () => {
    const baseMs = Date.parse('2026-12-11T05:00:00.000Z');
    const ordered: LocationPoint[] = [
      makePoint({ id: 'off-0', recordedAt: new Date(baseMs).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 0, 0) }),
      makePoint({ id: 'off-1', recordedAt: new Date(baseMs + 35_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 100, 0), syncedOffline: true }),
      makePoint({ id: 'off-2', recordedAt: new Date(baseMs + 70_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 200, 0), syncedOffline: true }),
      makePoint({ id: 'off-3', recordedAt: new Date(baseMs + 105_000).toISOString(), ...offsetMeters(BASE_LAT, BASE_LNG, 200, 150), syncedOffline: true }),
    ];

    // Simulate online live point off-3 arriving BEFORE offline flushed points off-1 & off-2, plus duplicate off-1 retry
    const scrambledWithDuplicate = [ordered[0], ordered[3], ordered[2], ordered[1], ordered[1]];

    const resOrdered = recomputeSessionMetricsFromPoints(ordered);
    const resScrambled = recomputeSessionMetricsFromPoints(scrambledWithDuplicate);

    expect(resScrambled.validFixCount).toBe(resOrdered.validFixCount);
    expect(resScrambled.confirmedKm).toBe(resOrdered.confirmedKm);
    expect(resScrambled.confirmedKm).toBe(0.35);
    expect(resScrambled.latestValidFix?.id).toBe('off-3');
  });

  it('resolves configured attendance day cycle (05:00 AM Asia/Kolkata) accurately across midnight', () => {
    // 2026-12-11 03:30 AM IST (2026-12-10T22:00:00Z) belongs to attendance day 2026-12-10
    const preCutoff = resolveAttendanceDayWindow(new Date('2026-12-10T22:00:00.000Z'), '05:00', 'Asia/Kolkata');
    expect(preCutoff.attendanceDate).toBe('2026-12-10');
    expect(preCutoff.isBeforeDayCutoff).toBe(true);

    // 2026-12-11 09:48 AM IST (2026-12-11T04:18:06Z — VRM-042 punch-in) belongs to attendance day 2026-12-11
    const postCutoff = resolveAttendanceDayWindow(new Date('2026-12-11T04:18:06.000Z'), '05:00', 'Asia/Kolkata');
    expect(postCutoff.attendanceDate).toBe('2026-12-11');
    expect(postCutoff.isBeforeDayCutoff).toBe(false);
  });
});
