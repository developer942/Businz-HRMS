// ==============================================================================
// VRM Enterprise HRMS — Tracking Reverse Geocoding & Address Formatting Utility
// ==============================================================================

import { API_BASE_URL } from '../config/api';
import { authService } from './authService';

const STORAGE_KEY = 'vrm_hrms_tracking_geocode_cache_v1';
const MAX_CACHE_SIZE = 500;

const memoryCache = new Map<string, string>();
const inFlightCache = new Map<string, Promise<string | null>>();

// Hydrate from sessionStorage once
try {
  if (typeof window !== 'undefined' && window.sessionStorage) {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        Object.entries(parsed).forEach(([k, v]) => {
          if (typeof v === 'string' && v.trim()) {
            memoryCache.set(k, v);
          }
        });
      }
    }
  }
} catch {
  // Ignore storage hydration errors
}

const persistCache = () => {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    const entries = Array.from(memoryCache.entries()).slice(-MAX_CACHE_SIZE);
    const obj: Record<string, string> = {};
    for (const [k, v] of entries) {
      obj[k] = v;
    }
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota errors
  }
};

export const isValidCoordinate = (lat?: number | null, lng?: number | null): boolean =>
  typeof lat === 'number' &&
  typeof lng === 'number' &&
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  lat >= -90 &&
  lat <= 90 &&
  lng >= -180 &&
  lng <= 180 &&
  !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001);

export const makeCoordKey = (lat: number, lng: number): string =>
  `${lat.toFixed(4)},${lng.toFixed(4)}`;

const GENERIC_LABELS = new Set([
  'origin',
  'starting point',
  'start location',
  'destination',
  'destination site',
  'destination reached',
  'regular field duty',
  'tracking field duty',
  'field duty',
  'field location',
  'field route',
  'field work',
  'field visit',
  'field work (gps)',
  'daily field work (gps verified)',
  'daily field work (flexible attendance)',
  'authorized field duty',
  'authorized field duty site',
  'assigned site',
  'site',
  'site visit',
  'site location',
  'client site',
  'client location',
  'customer location',
  'punch in location',
  'punch out location',
  'attendance punch in location',
  'attendance punch out location',
  'field duty check-out',
  'location pending',
  'current location',
  'device gps',
  'gps location',
  'hq office',
  'plant hq',
  'main plant hq',
  'verified office geofence',
]);

export const isGenericTrackingAddress = (addr?: string | null): boolean => {
  if (!addr) return true;
  const clean = String(addr).trim().toLowerCase();
  if (!clean || clean === '—' || clean === '-' || clean === 'n/a') return true;
  if (GENERIC_LABELS.has(clean)) return true;
  if (clean.startsWith('live gps (') || clean.startsWith('authorized field duty')) return true;
  return false;
};

export const getBestKnownAddress = (...candidates: Array<string | null | undefined>): string | null => {
  for (const c of candidates) {
    if (!isGenericTrackingAddress(c)) {
      return String(c).trim();
    }
  }
  return null;
};

export const formatCompactAddress = (addr?: string | null, maxSegments = 3): string => {
  if (!addr || isGenericTrackingAddress(addr)) return '';
  const parts = String(addr)
    .split(',')
    .map((p) => p.trim())
    .filter(
      (p) =>
        p.length > 0 &&
        !/^(india|tamil nadu|chennai metropolitan area|chennai district|\d{6})$/i.test(p)
    );

  if (parts.length === 0) return String(addr).trim();
  const deduped = parts.filter(
    (p, idx) => parts.findIndex((x) => x.toLowerCase() === p.toLowerCase()) === idx
  );
  return deduped.slice(0, maxSegments).join(', ');
};

export const escapeHtmlText = (value?: string | number | null): string => {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

export const getCachedLocationAddress = (lat?: number | null, lng?: number | null): string | null => {
  if (!isValidCoordinate(lat, lng)) return null;
  return memoryCache.get(makeCoordKey(lat as number, lng as number)) || null;
};

export const seedLocationAddressCache = (
  lat?: number | null,
  lng?: number | null,
  address?: string | null
): void => {
  if (!isValidCoordinate(lat, lng) || isGenericTrackingAddress(address)) return;
  const key = makeCoordKey(lat as number, lng as number);
  if (!memoryCache.has(key)) {
    memoryCache.set(key, String(address).trim());
    persistCache();
  }
};

export const resolveLocationAddress = async (
  lat?: number | null,
  lng?: number | null,
  knownAddress?: string | null
): Promise<string | null> => {
  if (!isGenericTrackingAddress(knownAddress)) {
    const clean = String(knownAddress).trim();
    seedLocationAddressCache(lat, lng, clean);
    return clean;
  }

  if (!isValidCoordinate(lat, lng)) {
    return null;
  }

  const numLat = lat as number;
  const numLng = lng as number;
  const key = makeCoordKey(numLat, numLng);

  const cached = memoryCache.get(key);
  if (cached) return cached;

  const existing = inFlightCache.get(key);
  if (existing) return existing;

  const task = (async (): Promise<string | null> => {
    // 1. Try authenticated backend cached reverse-geocode endpoint first
    try {
      const resp = await authService.authFetch(
        `${API_BASE_URL}/tracking/reverse-geocode?lat=${encodeURIComponent(numLat)}&lng=${encodeURIComponent(numLng)}`
      );
      if (resp.ok) {
        const payload = await resp.json();
        const addr = payload?.data?.address;
        if (typeof addr === 'string' && !isGenericTrackingAddress(addr)) {
          const clean = addr.trim();
          memoryCache.set(key, clean);
          persistCache();
          return clean;
        }
      }
    } catch {
      // Fall through to direct OpenStreetMap Nominatim lookup
    }

    // 2. Fallback to OpenStreetMap Nominatim directly
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const resp = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${numLat}&lon=${numLng}&zoom=18&addressdetails=1`,
        {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        }
      );
      clearTimeout(timer);
      if (resp.ok) {
        const data = await resp.json();
        const displayName = typeof data?.display_name === 'string' ? data.display_name.trim() : '';
        if (displayName) {
          memoryCache.set(key, displayName);
          persistCache();
          return displayName;
        }
      }
    } catch {
      // Graceful fallback
    }

    return null;
  })();

  inFlightCache.set(key, task);
  try {
    return await task;
  } finally {
    inFlightCache.delete(key);
  }
};
