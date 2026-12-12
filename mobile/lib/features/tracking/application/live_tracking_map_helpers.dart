import 'dart:math' as math;

import 'package:latlong2/latlong.dart';

/// Immutable verified GPS point used to render the employee's live route on the
/// Field Tracking map while preserving gaps wherever GPS data is missing.
class TrackedRoutePoint {
  const TrackedRoutePoint({
    required this.latitude,
    required this.longitude,
    required this.recordedAt,
    this.accuracyMeters,
    this.source = 'flutter_mobile',
    this.isRejected = false,
    this.id,
  });

  final double latitude;
  final double longitude;
  final DateTime recordedAt;
  final double? accuracyMeters;
  final String source;
  final bool isRejected;
  final String? id;

  LatLng get latLng => LatLng(latitude, longitude);

  bool get isCoordinateValid => isValidRouteCoordinate(latitude, longitude);

  Map<String, dynamic> toJson() => {
        if (id != null && id!.isNotEmpty) 'id': id,
        'latitude': latitude,
        'longitude': longitude,
        'recordedAt': recordedAt.toUtc().toIso8601String(),
        if (accuracyMeters != null && accuracyMeters!.isFinite)
          'accuracy': accuracyMeters,
        'source': source,
        if (isRejected) 'isRejected': true,
      };

  static TrackedRoutePoint? fromMap(Map<String, dynamic> raw) {
    final lat = double.tryParse('${raw['latitude'] ?? raw['lat'] ?? ''}');
    final lng = double.tryParse(
        '${raw['longitude'] ?? raw['lng'] ?? raw['lon'] ?? ''}');
    if (lat == null || lng == null || !isValidRouteCoordinate(lat, lng)) {
      return null;
    }
    final tsRaw = (raw['recordedAt'] ??
            raw['recorded_at'] ??
            raw['timestamp'] ??
            raw['createdAt'] ??
            raw['created_at'])
        ?.toString();
    final parsedTs = tsRaw != null && tsRaw.isNotEmpty
        ? DateTime.tryParse(tsRaw)?.toUtc()
        : null;
    if (parsedTs == null || parsedTs.millisecondsSinceEpoch <= 0) {
      return null;
    }
    final accRaw = raw['accuracy'] ?? raw['accuracyMeters'] ?? raw['accuracy_meters'];
    final acc = accRaw is num ? accRaw.toDouble() : double.tryParse('$accRaw');
    final rejected = raw['isRejected'] == true || raw['is_rejected'] == true;
    final src = (raw['source'] ?? 'flutter_mobile').toString().trim();
    final id = (raw['id'] ?? '').toString().trim();
    return TrackedRoutePoint(
      id: id.isEmpty ? null : id,
      latitude: lat,
      longitude: lng,
      recordedAt: parsedTs,
      accuracyMeters: acc != null && acc.isFinite ? acc : null,
      source: src.isEmpty ? 'flutter_mobile' : src,
      isRejected: rejected,
    );
  }
}

bool isValidRouteCoordinate(double? lat, double? lng) {
  if (lat == null || lng == null || !lat.isFinite || !lng.isFinite) {
    return false;
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return false;
  }
  if (lat.abs() < 0.0001 && lng.abs() < 0.0001) {
    return false;
  }
  return true;
}

double routeHaversineMeters(
  double lat1,
  double lng1,
  double lat2,
  double lng2,
) {
  const earthRadius = 6371000.0;
  const toRad = math.pi / 180.0;
  final dLat = (lat2 - lat1) * toRad;
  final dLng = (lng2 - lng1) * toRad;
  final a = math.sin(dLat / 2) * math.sin(dLat / 2) +
      math.cos(lat1 * toRad) *
          math.cos(lat2 * toRad) *
          math.sin(dLng / 2) *
          math.sin(dLng / 2);
  final c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
  return earthRadius * c;
}

/// Mirrors backend `gpsAccuracyEngine.isTrackingGap` + missing-GPS walk gap rules:
/// returns true when consecutive fixes span a missing GPS interval so the map
/// MUST leave a visible gap rather than drawing a straight line across missing data.
bool isRouteTrackingGap(double timeDeltaSeconds, double distanceMeters) {
  if ((timeDeltaSeconds >= 180.0 && distanceMeters >= 200.0) ||
      (timeDeltaSeconds >= 300.0 && distanceMeters >= 100.0)) {
    return true;
  }
  // Break route on extended missing-GPS stretches while moving even at walking pace.
  if (timeDeltaSeconds >= 180.0 && distanceMeters >= 80.0) {
    return true;
  }
  return false;
}

/// Deduplicates and chronologically merges route points (preserving capture-time order).
List<TrackedRoutePoint> mergeTrackedRoutePoints(
  Iterable<TrackedRoutePoint> existing,
  Iterable<TrackedRoutePoint> incoming, {
  int maxPoints = 1500,
}) {
  final byKey = <String, TrackedRoutePoint>{};
  for (final pt in [...existing, ...incoming]) {
    if (!pt.isCoordinateValid) continue;
    final key = (pt.id != null && pt.id!.isNotEmpty)
        ? 'id:${pt.id}'
        : 'ts:${pt.recordedAt.millisecondsSinceEpoch}:${pt.latitude.toStringAsFixed(6)},${pt.longitude.toStringAsFixed(6)}';
    byKey[key] = pt;
  }
  final sorted = byKey.values.toList()
    ..sort((a, b) => a.recordedAt.compareTo(b.recordedAt));
  if (sorted.length > maxPoints) {
    return sorted.sublist(sorted.length - maxPoints);
  }
  return sorted;
}

/// Splits verified GPS points into contiguous polyline segments.
///
/// Guarantees:
/// - Rejects invalid coordinates, Null Island (0,0), rejected flags, >100m accuracy,
///   and impossible teleport jumps (>140 km/h over <120s or >50 km).
/// - Leaves a real gap (separate polyline segment) wherever GPS data is missing.
/// - Never fabricates intermediate points.
List<List<LatLng>> buildVerifiedRouteSegments(List<TrackedRoutePoint> points) {
  if (points.length < 2) return const [];

  final sorted = points
      .where((p) =>
          p.isCoordinateValid &&
          !p.isRejected &&
          (p.accuracyMeters == null || p.accuracyMeters! <= 100.0))
      .toList()
    ..sort((a, b) => a.recordedAt.compareTo(b.recordedAt));

  if (sorted.length < 2) return const [];

  final segments = <List<LatLng>>[];
  var current = <LatLng>[sorted.first.latLng];
  var prev = sorted.first;

  for (var i = 1; i < sorted.length; i++) {
    final curr = sorted[i];
    final dtSeconds =
        curr.recordedAt.difference(prev.recordedAt).inMilliseconds / 1000.0;
    if (dtSeconds < -5.0) continue;

    final distMeters = routeHaversineMeters(
      prev.latitude,
      prev.longitude,
      curr.latitude,
      curr.longitude,
    );

    // Reject impossible jumps (same threshold as backend gpsAccuracyEngine)
    if (distMeters > 50000.0 ||
        (dtSeconds > 0 && dtSeconds < 120.0 && (distMeters / dtSeconds) * 3.6 > 140.0)) {
      continue;
    }

    // Leave a visible gap whenever GPS data was missing
    if (isRouteTrackingGap(dtSeconds < 0 ? 0 : dtSeconds, distMeters)) {
      if (current.length >= 2) {
        segments.add(current);
      }
      current = <LatLng>[curr.latLng];
      prev = curr;
      continue;
    }

    // Suppress near-zero duplicate vertices inside a polyline
    if (distMeters < 1.5 && dtSeconds <= 3.0) {
      continue;
    }

    if (distMeters >= 1.5) {
      current.add(curr.latLng);
    }
    prev = curr;
  }

  if (current.length >= 2) {
    segments.add(current);
  }
  return segments;
}

/// Staleness check matching backend & web (`>= 15 minutes` -> "Last known").
bool isStaleFix(
  DateTime? lastFixAt, {
  DateTime? now,
  Duration threshold = const Duration(minutes: 15),
}) {
  if (lastFixAt == null) return false;
  final current = now ?? DateTime.now();
  return current.difference(lastFixAt) >= threshold;
}

class FormattedLocationAddress {
  const FormattedLocationAddress({
    required this.headline,
    this.subtitle,
    this.isCoordinatesFallback = false,
  });

  final String headline;
  final String? subtitle;
  final bool isCoordinatesFallback;
}

const _genericLocationLabels = <String>{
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
};

bool isGenericTrackingAddress(String? raw) {
  if (raw == null) return true;
  final clean = raw.trim().toLowerCase();
  if (clean.isEmpty || clean == '—' || clean == '-' || clean == 'n/a') {
    return true;
  }
  if (_genericLocationLabels.contains(clean)) return true;
  if (clean.startsWith('live gps (') ||
      clean.startsWith('authorized field duty')) {
    return true;
  }
  return false;
}

String formatCoordinatesPair(double lat, double lng) =>
    '${lat.toStringAsFixed(5)}, ${lng.toStringAsFixed(5)}';

/// Formats a reverse-geocoded street/area/city string into a crisp 2-line display
/// showing the area/locality headline and area + city subtitle (falling back to
/// formatted coordinates if address lookup failed or returned a generic label).
FormattedLocationAddress formatAreaAndCityAddress(
  String? rawAddress, {
  double? latitude,
  double? longitude,
}) {
  if (rawAddress != null && !isGenericTrackingAddress(rawAddress)) {
    final pinCodeRegex = RegExp(r'^\d{5,6}$');
    final wardZoneRegex = RegExp(r'^(ward|zone)\s+\d+$', caseSensitive: false);
    final rawParts = rawAddress
        .split(',')
        .map((p) => p.trim())
        .where((p) => p.isNotEmpty)
        .toList();

    final cleaned = <String>[];
    final seenLower = <String>{};
    for (final part in rawParts) {
      final low = part.toLowerCase();
      if (low == 'india' || pinCodeRegex.hasMatch(part) || wardZoneRegex.hasMatch(part)) {
        continue;
      }
      if (low.endsWith('metropolitan area') || low.endsWith('district')) {
        continue;
      }
      if (seenLower.add(low)) {
        cleaned.add(part);
      }
    }

    final parts = cleaned.isNotEmpty ? cleaned : rawParts;
    if (parts.length >= 3) {
      // e.g. ["Nagappa Industrial Estate", "Madhavaram", "Chennai", "Tamil Nadu"]
      return FormattedLocationAddress(
        headline: parts[0],
        subtitle: '${parts[1]}, ${parts[2]}',
      );
    }
    if (parts.length == 2) {
      return FormattedLocationAddress(
        headline: parts[0],
        subtitle: parts[1],
      );
    }
    if (parts.length == 1) {
      return FormattedLocationAddress(headline: parts[0]);
    }
  }

  if (isValidRouteCoordinate(latitude, longitude)) {
    return FormattedLocationAddress(
      headline: formatCoordinatesPair(latitude!, longitude!),
      subtitle: 'GPS coordinates',
      isCoordinatesFallback: true,
    );
  }

  return const FormattedLocationAddress(
    headline: 'Waiting for GPS',
    subtitle: 'Acquiring your current location…',
  );
}
