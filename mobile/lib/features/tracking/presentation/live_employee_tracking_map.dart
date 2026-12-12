import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:intl/intl.dart';
import 'package:latlong2/latlong.dart';

import '../../../core/theme/app_tokens.dart';
import '../application/duty_tracking_controller.dart';
import '../application/live_tracking_map_helpers.dart';

/// Displays the employee's Current Location block (area & city, coordinate
/// fallback, "Last known" stale label with time, or "Waiting for GPS") above
/// the live interactive map.
class CurrentLocationBanner extends StatelessWidget {
  const CurrentLocationBanner({
    super.key,
    required this.dutyState,
    this.now,
  });

  final DutyTrackingState dutyState;
  final DateTime? now;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final hasFix = dutyState.hasCurrentFix;
    final stale = hasFix && isStaleFix(dutyState.lastFixAt, now: now);
    final fixTimeLabel = dutyState.lastFixAt != null
        ? DateFormat('hh:mm:ss a').format(dutyState.lastFixAt!)
        : null;

    final formatted = hasFix
        ? formatAreaAndCityAddress(
            dutyState.currentAddress,
            latitude: dutyState.lastLatitude,
            longitude: dutyState.lastLongitude,
          )
        : null;

    final headline = !hasFix ? 'Waiting for GPS' : formatted!.headline;
    final String? subtitle;
    if (!hasFix) {
      subtitle = dutyState.isInterrupted
          ? dutyState.statusMessage
          : 'Acquiring your current location…';
    } else if (stale && fixTimeLabel != null) {
      final base = formatted!.subtitle;
      subtitle = (base != null && base.isNotEmpty)
          ? '$base · Last known at $fixTimeLabel'
          : 'Last known at $fixTimeLabel';
    } else {
      subtitle = formatted!.subtitle;
    }

    return Row(
      key: const ValueKey('current_location_section'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Icon(
            Icons.location_on_rounded,
            size: 22,
            color: stale ? AppTokens.warning : AppTokens.brandPrimary,
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Text(
                    'Current Location',
                    style: theme.textTheme.labelMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                      color: scheme.onSurface.withValues(alpha: 0.78),
                    ),
                  ),
                  if (stale && fixTimeLabel != null) ...[
                    const SizedBox(width: 8),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 7,
                        vertical: 2,
                      ),
                      decoration: BoxDecoration(
                        color: AppTokens.warningBg,
                        borderRadius: BorderRadius.circular(999),
                        border: Border.all(
                          color: AppTokens.warning.withValues(alpha: 0.45),
                        ),
                      ),
                      child: Text(
                        'Last known · $fixTimeLabel',
                        style: const TextStyle(
                          fontSize: 10.5,
                          fontWeight: FontWeight.w700,
                          color: Color(0xFFB45309),
                        ),
                      ),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 2),
              Text(
                headline,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: theme.textTheme.titleSmall?.copyWith(
                  fontWeight: FontWeight.w800,
                  fontSize: 15.5,
                  height: 1.25,
                ),
              ),
              if (subtitle != null && subtitle.isNotEmpty) ...[
                const SizedBox(height: 1),
                Text(
                  subtitle,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: stale
                        ? const Color(0xFFB45309)
                        : scheme.onSurfaceVariant,
                    fontWeight: stale ? FontWeight.w600 : FontWeight.w500,
                  ),
                ),
              ],
            ],
          ),
        ),
      ],
    );
  }
}

/// Interactive live map for the signed-in employee's active field-duty session.
///
/// Renders:
/// - Punch-in point (green pin with "Punch-in" pill)
/// - Current employee position (blue dot, or amber when stale) + meter-scaled
///   GPS accuracy circle
/// - Verified route travelled split into separate polylines wherever GPS data
///   is missing (never draws straight lines across GPS gaps)
/// - Floating centre-on-employee button at bottom-right
class LiveEmployeeTrackingMap extends StatefulWidget {
  const LiveEmployeeTrackingMap({
    super.key,
    required this.dutyState,
    this.now,
    this.height = 196,
    this.enableNetworkTiles = true,
  });

  final DutyTrackingState dutyState;
  final DateTime? now;
  final double height;
  final bool enableNetworkTiles;

  @override
  State<LiveEmployeeTrackingMap> createState() =>
      _LiveEmployeeTrackingMapState();
}

class _LiveEmployeeTrackingMapState extends State<LiveEmployeeTrackingMap> {
  final MapController _mapController = MapController();
  bool _followEmployee = true;
  bool _mapReady = false;

  LatLng? get _currentLatLng => isValidRouteCoordinate(
        widget.dutyState.lastLatitude,
        widget.dutyState.lastLongitude,
      )
          ? LatLng(
              widget.dutyState.lastLatitude!,
              widget.dutyState.lastLongitude!,
            )
          : null;

  LatLng? get _punchInLatLng {
    if (widget.dutyState.hasPunchInPoint) {
      return LatLng(
        widget.dutyState.punchInLatitude!,
        widget.dutyState.punchInLongitude!,
      );
    }
    if (widget.dutyState.routePoints.isNotEmpty) {
      return widget.dutyState.routePoints.first.latLng;
    }
    return null;
  }

  LatLng? get _focusCenter => _currentLatLng ?? _punchInLatLng;

  @override
  void dispose() {
    _mapController.dispose();
    super.dispose();
  }

  @override
  void didUpdateWidget(covariant LiveEmployeeTrackingMap oldWidget) {
    super.didUpdateWidget(oldWidget);
    final next = _currentLatLng;
    final prevLat = oldWidget.dutyState.lastLatitude;
    final prevLng = oldWidget.dutyState.lastLongitude;
    final positionChanged = next != null &&
        (prevLat != next.latitude || prevLng != next.longitude);
    if (positionChanged && _followEmployee && _mapReady) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || !_mapReady) return;
        try {
          final currentZoom = _mapController.camera.zoom;
          _mapController.move(next, currentZoom < 14 ? 16.0 : currentZoom);
        } catch (_) {
          // Map camera may not be attached during rapid widget teardown
        }
      });
    }
  }

  void _centerOnEmployee() {
    final target = _focusCenter;
    if (target == null) return;
    setState(() => _followEmployee = true);
    if (!_mapReady) return;
    try {
      _mapController.move(target, 16.0);
    } catch (_) {
      // Safe no-op if map controller is detached
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final center = _focusCenter;
    final current = _currentLatLng;
    final punchIn = _punchInLatLng;
    final stale =
        widget.dutyState.hasCurrentFix &&
        isStaleFix(widget.dutyState.lastFixAt, now: widget.now);

    if (center == null) {
      return Container(
        key: const ValueKey('live_map_waiting_placeholder'),
        height: widget.height,
        decoration: BoxDecoration(
          color: scheme.surfaceContainerHighest.withValues(alpha: 0.45),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: scheme.outlineVariant),
        ),
        alignment: Alignment.center,
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              widget.dutyState.isInterrupted
                  ? Icons.gps_off_rounded
                  : Icons.my_location_rounded,
              size: 30,
              color: widget.dutyState.isInterrupted
                  ? AppTokens.danger
                  : AppTokens.brandPrimary,
            ),
            const SizedBox(height: 8),
            Text(
              'Waiting for GPS',
              style: Theme.of(context).textTheme.titleSmall?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
            ),
            const SizedBox(height: 3),
            Text(
              widget.dutyState.isInterrupted
                  ? widget.dutyState.statusMessage
                  : 'Your live map and route will appear automatically once the first GPS fix arrives.',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    color: scheme.onSurfaceVariant,
                  ),
            ),
          ],
        ),
      );
    }

    final routeSegments =
        buildVerifiedRouteSegments(widget.dutyState.routePoints);
    final accuracyRadiusMeters =
        (widget.dutyState.lastAccuracyMeters ?? 20.0).clamp(5.0, 120.0);
    final liveDotColor = stale ? AppTokens.warning : const Color(0xFF1A73E8);

    return ClipRRect(
      key: const ValueKey('live_tracking_map_container'),
      borderRadius: BorderRadius.circular(14),
      child: Container(
        height: widget.height,
        decoration: BoxDecoration(
          border: Border.all(color: scheme.outlineVariant),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Stack(
          children: [
            FlutterMap(
              mapController: _mapController,
              options: MapOptions(
                initialCenter: center,
                initialZoom: 16.0,
                minZoom: 4.0,
                maxZoom: 19.0,
                backgroundColor: const Color(0xFFF1F5F9),
                onMapReady: () {
                  _mapReady = true;
                },
                onPositionChanged: (_, hasGesture) {
                  if (hasGesture && _followEmployee) {
                    setState(() => _followEmployee = false);
                  }
                },
              ),
              children: [
                if (widget.enableNetworkTiles)
                  TileLayer(
                    urlTemplate:
                        'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                    userAgentPackageName: 'com.businz.hrms',
                  ),
                if (current != null)
                  CircleLayer(
                    circles: [
                      CircleMarker(
                        key: const ValueKey('employee_accuracy_circle'),
                        point: current,
                        radius: accuracyRadiusMeters,
                        useRadiusInMeter: true,
                        color: liveDotColor.withValues(alpha: 0.18),
                        borderColor: liveDotColor.withValues(alpha: 0.45),
                        borderStrokeWidth: 1.5,
                      ),
                    ],
                  ),
                if (routeSegments.isNotEmpty)
                  PolylineLayer(
                    polylines: [
                      for (var i = 0; i < routeSegments.length; i++)
                        Polyline(
                          points: routeSegments[i],
                          strokeWidth: 4.5,
                          color: const Color(0xFF1A73E8),
                        ),
                    ],
                  ),
                MarkerLayer(
                  markers: [
                    if (punchIn != null)
                      Marker(
                        key: const ValueKey('punch_in_marker'),
                        point: punchIn,
                        width: 96,
                        height: 68,
                        alignment: Alignment.topCenter,
                        child: const _PunchInPinMarker(),
                      ),
                    if (current != null)
                      Marker(
                        key: const ValueKey('employee_live_marker'),
                        point: current,
                        width: 24,
                        height: 24,
                        child: Container(
                          decoration: BoxDecoration(
                            color: liveDotColor,
                            shape: BoxShape.circle,
                            border: Border.all(color: Colors.white, width: 3),
                            boxShadow: [
                              BoxShadow(
                                color: liveDotColor.withValues(alpha: 0.45),
                                blurRadius: 8,
                                spreadRadius: 1,
                              ),
                            ],
                          ),
                        ),
                      ),
                  ],
                ),
              ],
            ),
            // Centre on employee floating circular action button (bottom-right)
            Positioned(
              right: 10,
              bottom: 10,
              child: Tooltip(
                message: 'Center on my location',
                child: Material(
                  color: Colors.white,
                  elevation: 3,
                  shadowColor: Colors.black.withValues(alpha: 0.2),
                  shape: const CircleBorder(),
                  child: InkWell(
                    key: const ValueKey('center_map_button'),
                    customBorder: const CircleBorder(),
                    onTap: _centerOnEmployee,
                    child: SizedBox(
                      width: 40,
                      height: 40,
                      child: Icon(
                        Icons.my_location_rounded,
                        size: 20,
                        color: _followEmployee
                            ? AppTokens.brandPrimary
                            : const Color(0xFF475569),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _PunchInPinMarker extends StatelessWidget {
  const _PunchInPinMarker();

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
          decoration: BoxDecoration(
            color: const Color(0xFF16A34A),
            borderRadius: BorderRadius.circular(999),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: 0.18),
                blurRadius: 4,
                offset: const Offset(0, 1),
              ),
            ],
          ),
          child: const Text(
            'Punch-in',
            maxLines: 1,
            softWrap: false,
            style: TextStyle(
              color: Colors.white,
              fontSize: 10.5,
              height: 1.15,
              fontWeight: FontWeight.w800,
              letterSpacing: 0.1,
            ),
          ),
        ),
        const Icon(
          Icons.location_on_rounded,
          color: Color(0xFF16A34A),
          size: 26,
        ),
      ],
    );
  }
}
