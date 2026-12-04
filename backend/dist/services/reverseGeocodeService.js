// ==============================================================================
// VRM Enterprise HRMS — Shared Cached Reverse Geocoding Service (OSM Nominatim)
// ==============================================================================
const reverseGeocodeCache = new Map();
const inFlightRequests = new Map();
const MAX_CACHE_ENTRIES = 2000;
export const isGenericLocationLabel = (addr) => {
    if (!addr)
        return true;
    const clean = String(addr).trim().toLowerCase();
    if (!clean || clean === '—' || clean === '-' || clean === 'n/a')
        return true;
    const genericSet = new Set([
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
    if (genericSet.has(clean))
        return true;
    if (clean.startsWith('live gps (') || clean.startsWith('authorized field duty')) {
        return true;
    }
    return false;
};
export const isValidGpsCoordinate = (lat, lng) => typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001);
export const formatShortNominatimAddress = (data) => {
    const addr = data?.address;
    if (addr && typeof addr === 'object') {
        const parts = [
            addr.road || addr.pedestrian || addr.residential || addr.industrial || addr.neighbourhood || addr.suburb,
            addr.suburb && addr.suburb !== addr.road ? addr.suburb : (addr.quarter || addr.city_district),
            addr.city || addr.town || addr.village || addr.state_district,
            addr.state,
        ]
            .filter((p) => typeof p === 'string' && p.trim().length > 0)
            .map((p) => p.trim());
        const deduped = parts.filter((p, idx) => parts.findIndex((x) => x.toLowerCase() === p.toLowerCase()) === idx);
        if (deduped.length >= 2) {
            return deduped.join(', ');
        }
    }
    const displayName = typeof data?.display_name === 'string' ? data.display_name.trim() : '';
    return displayName || null;
};
export const reverseGeocodeCoordinates = async (lat, lng) => {
    if (!isValidGpsCoordinate(lat, lng)) {
        return null;
    }
    const numLat = lat;
    const numLng = lng;
    const cacheKey = `${numLat.toFixed(4)},${numLng.toFixed(4)}`;
    const cached = reverseGeocodeCache.get(cacheKey);
    if (cached)
        return cached;
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
        return null;
    }
    const existingPromise = inFlightRequests.get(cacheKey);
    if (existingPromise)
        return existingPromise;
    const task = (async () => {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 3000);
            const resp = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${numLat}&lon=${numLng}&zoom=18&addressdetails=1`, {
                headers: {
                    'User-Agent': 'BusinzHRMS/1.0 (https://hrms.businz.com)',
                    'Accept-Language': 'en',
                },
                signal: controller.signal,
            });
            clearTimeout(timer);
            if (!resp.ok)
                return null;
            const data = await resp.json();
            const fullAddress = (typeof data?.display_name === 'string' && data.display_name.trim()) ||
                formatShortNominatimAddress(data);
            if (fullAddress) {
                if (reverseGeocodeCache.size >= MAX_CACHE_ENTRIES) {
                    const oldestKey = reverseGeocodeCache.keys().next().value;
                    if (oldestKey)
                        reverseGeocodeCache.delete(oldestKey);
                }
                reverseGeocodeCache.set(cacheKey, fullAddress);
                return fullAddress;
            }
            return null;
        }
        catch {
            return null;
        }
        finally {
            inFlightRequests.delete(cacheKey);
        }
    })();
    inFlightRequests.set(cacheKey, task);
    return task;
};
//# sourceMappingURL=reverseGeocodeService.js.map