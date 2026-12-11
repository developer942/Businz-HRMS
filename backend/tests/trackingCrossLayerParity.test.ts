import { describe, it, expect } from 'vitest';
import { recomputeSessionMetricsFromPoints } from '../src/services/gpsAccuracyEngine';
import { resolveTripTelemetry } from '../../frontend/src/services/trackingEngine';

const BASE_LAT = 13.0529766;
const BASE_LNG = 80.1543032;

function offset(northM: number, eastM: number) {
  return {
    latitude: Number((BASE_LAT + northM / 111320).toFixed(7)),
    longitude: Number(
      (BASE_LNG + eastM / (111320 * Math.cos((BASE_LAT * Math.PI) / 180))).toFixed(7)
    ),
  };
}

const t0 = Date.parse('2026-12-11T05:00:00.000Z');
const mk = (
  id: string,
  sec: number,
  north: number,
  east: number,
  extra: Record<string, any> = {}
) => ({
  id,
  tripId: 'trip-parity-1',
  assignmentId: 'assign-parity-1',
  employeeId: 'VRM-042',
  recordedAt: new Date(t0 + sec * 1000).toISOString(),
  ...offset(north, east),
  accuracy: 8,
  speed: 1.4,
  source: 'flutter_mobile',
  ...extra,
});

describe('Backend ↔ Frontend GPS Telemetry Parity', () => {
  it('matches punch-in-only Distance pending and Punch-in location label', () => {
    const pOnly = [mk('p0', 0, 0, 0, { source: 'face_punch_in', speed: 0 })];
    const backendRes = recomputeSessionMetricsFromPoints(pOnly as any);
    const webRes = resolveTripTelemetry({
      id: 'trip-parity-1',
      status: 'Active',
      tripStartTime: pOnly[0].recordedAt,
      startLat: BASE_LAT,
      startLng: BASE_LNG,
      totalKm: 0,
      locationPoints: pOnly,
    } as any);

    expect(backendRes.distancePending).toBe(true);
    expect(webRes.distancePending).toBe(true);
    expect(webRes.distanceLabel).toBe('Distance pending');
    expect(webRes.isPunchInOnly).toBe(true);
    expect(webRes.locationBadgeLabel).toBe('Punch-in location');
  });

  it('matches verified stationary travel (0.00 km) across backend and web', () => {
    const statPts = [
      mk('s0', 0, 0, 0, { source: 'face_punch_in', speed: 0 }),
      mk('s1', 3, 0.4, 0.2, { speed: 0 }),
      mk('s2', 63, 3.8, -2.5, { speed: 0 }),
      mk('s3', 123, -3.1, 3.2, { speed: 0 }),
    ];
    const backendRes = recomputeSessionMetricsFromPoints(statPts as any);
    const webRes = resolveTripTelemetry({
      id: 'trip-parity-1',
      status: 'Active',
      tripStartTime: statPts[0].recordedAt,
      startLat: BASE_LAT,
      startLng: BASE_LNG,
      totalKm: backendRes.confirmedKm,
      locationPoints: statPts,
    } as any);

    expect(backendRes.confirmedKm).toBe(0);
    expect(webRes.confirmedKm).toBe(0);
    expect(webRes.distancePending).toBe(false);
    expect(webRes.distanceLabel).toBe('0.00 km');
  });

  it('matches outdoor 90-degree walk (0.35 km) even with out-of-order offline points and GPS jump', () => {
    const walkScrambled = [
      mk('w0', 0, 0, 0, { source: 'face_punch_in', speed: 0 }),
      mk('w4', 245, 200, 150),
      mk('w2', 140, 200, 0),
      mk('w-jump', 150, 2500, 0),
      mk('w1', 70, 100, 0),
      mk('w3', 210, 200, 100),
    ];
    const backendRes = recomputeSessionMetricsFromPoints(walkScrambled as any);
    const webRes = resolveTripTelemetry({
      id: 'trip-parity-1',
      status: 'Active',
      tripStartTime: walkScrambled[0].recordedAt,
      startLat: BASE_LAT,
      startLng: BASE_LNG,
      totalKm: 0,
      locationPoints: walkScrambled,
    } as any);

    expect(backendRes.confirmedKm).toBe(0.35);
    expect(webRes.confirmedKm).toBe(0.35);
    expect(webRes.confirmedKm).toBe(backendRes.confirmedKm);
    expect(webRes.distanceLabel).toBe('0.35 km');
    expect(webRes.latestValidFix?.id).toBe('w4');
  });

  it('labels stale active session data as Last known', () => {
    const staleTime = new Date(Date.now() - 25 * 60 * 1000).toISOString();
    const webRes = resolveTripTelemetry({
      id: 'trip-stale-1',
      status: 'Active',
      gpsStatus: 'Stale Location',
      tripStartTime: staleTime,
      lastGpsUpdate: staleTime,
      startLat: BASE_LAT,
      startLng: BASE_LNG,
      totalKm: 0.35,
      validFixCount: 5,
      distancePending: false,
      isPunchInOnly: false,
      locationPoints: [],
    } as any);

    expect(webRes.isStale).toBe(true);
    expect(webRes.locationBadgeLabel).toBe('Last known');
  });
});
