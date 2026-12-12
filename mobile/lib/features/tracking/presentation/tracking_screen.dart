import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:intl/intl.dart';
import 'package:latlong2/latlong.dart';

import '../../../app/providers.dart';
import '../../../core/models/app_user.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/utils/employee_filters.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../auth/application/auth_controller.dart';
import '../../shared/presentation/async_content.dart';
import '../application/duty_tracking_controller.dart';
import '../application/live_tracking_map_helpers.dart';
import 'live_employee_tracking_map.dart';

/// Strict state & ownership guard: prevents showing "Start authorized tracking"
/// on Completed, Archived, Cancelled, or another employee's field duty.
bool canStartTrackingAssignment(Map<String, dynamic> assignment, AppUser user) {
  if (user.isCeo) return false;
  final status = (assignment['status'] ?? '').toString().trim().toLowerCase();
  const blocked = {
    'completed',
    'archived',
    'cancelled',
    'canceled',
    'closed',
    'auto closed',
    'auto_closed',
    'expired',
  };
  if (blocked.contains(status)) return false;

  final ownerId = assignment['employeeId'] ?? assignment['employee_id'];
  if (ownerId != null && ownerId.toString().trim().isNotEmpty) {
    return user.matchesIdentity(ownerId);
  }
  return true;
}

enum _TrackingTab { duties, history, alerts }

class TrackingScreen extends ConsumerStatefulWidget {
  const TrackingScreen({
    super.key,
    this.enableMapTiles = true,
  });

  /// Controls OSM network tile rendering (disable only in offline widget tests).
  final bool enableMapTiles;

  @override
  ConsumerState<TrackingScreen> createState() => _TrackingScreenState();
}

class _TrackingScreenState extends ConsumerState<TrackingScreen>
    with WidgetsBindingObserver {
  static const _legacyQueueKeyPrefix = 'businz_pending_tracking_points';
  late Future<_TrackingBundle> _future;
  _TrackingTab _tab = _TrackingTab.duties;
  String? _tripId;
  Map<String, dynamic>? _activeTrip;
  bool _working = false;
  String? _error;
  Timer? _stalenessTimer;

  String get _legacyQueueKey {
    final employeeId = ref.read(authControllerProvider).value?.employeeId;
    return '${_legacyQueueKeyPrefix}_${employeeId ?? 'unknown'}';
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _future = _load();
    unawaited(_flushLegacyQueue());
    unawaited(_restoreActiveSession());
    // Periodically refresh stale ("Last known") relative indicators on screen
    _stalenessTimer = Timer.periodic(const Duration(seconds: 30), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(ref.read(dutyTrackingControllerProvider.notifier).onAppResumed());
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _stalenessTimer?.cancel();
    super.dispose();
  }

  Future<void> _flushLegacyQueue() async {
    try {
      final store = ref.read(secureStoreProvider);
      final raw = await store.readProtectedValue(_legacyQueueKey);
      if (raw == null || raw.isEmpty) return;
      final stored = List<String>.from(jsonDecode(raw) as List);
      if (stored.isEmpty) return;
      final points = stored
          .map((item) => Map<String, dynamic>.from(jsonDecode(item) as Map))
          .toList();
      await ref.read(hrmsRepositoryProvider).sendTrackingPoints(points);
      await store.deleteProtectedValue(_legacyQueueKey);
    } catch (_) {
      // Keep legacy queue until online
    }
  }

  Future<_TrackingBundle> _load() async {
    final user = ref.read(authControllerProvider).value ??
        await ref.read(authControllerProvider.future);
    if (user == null) {
      return const _TrackingBundle(
        assignments: [],
        trips: [],
        alerts: [],
        employees: [],
        tripsLoadedSuccessfully: false,
      );
    }
    final repo = ref.read(hrmsRepositoryProvider);
    var tripsLoadedSuccessfully = true;
    final results = await Future.wait<dynamic>([
      repo.trackingAssignments().catchError((_) => <Map<String, dynamic>>[]),
      repo.trackingTrips().catchError((_) {
        tripsLoadedSuccessfully = false;
        return <Map<String, dynamic>>[];
      }),
      if (user.isManagement)
        repo.trackingAlerts()
      else
        Future.value(<Map<String, dynamic>>[]),
      if (user.isManagement)
        repo
            .employees(activeOnly: true)
            .catchError((_) => <Map<String, dynamic>>[])
      else
        Future.value(<Map<String, dynamic>>[]),
    ]);

    return _TrackingBundle(
      assignments: results[0] as List<Map<String, dynamic>>,
      trips: results[1] as List<Map<String, dynamic>>,
      alerts: results[2] as List<Map<String, dynamic>>,
      employees: results[3] as List<Map<String, dynamic>>,
      tripsLoadedSuccessfully: tripsLoadedSuccessfully,
    );
  }

  void _reload() => setState(() => _future = _load());

  int _parseValidFixCount(Map<String, dynamic> trip) {
    final explicit = trip['validFixCount'] ?? trip['acceptedPointsCount'];
    if (explicit is num) return explicit.toInt();
    final pts = trip['locationPoints'] ?? trip['location_points'];
    if (pts is List) {
      return pts
          .whereType<Map>()
          .where((p) => p['isRejected'] != true && p['is_rejected'] != true)
          .length;
    }
    return 0;
  }

  Future<void> _restoreActiveSession() async {
    try {
      final user = ref.read(authControllerProvider).value ??
          await ref.read(authControllerProvider.future);
      if (user == null || user.isCeo) return;
      final ctrl = ref.read(dutyTrackingControllerProvider.notifier);

      // 1. Immediately restore locally persisted session for the signed-in employee only.
      await ctrl.restorePersistedSession(user.employeeId);
      final localState = ref.read(dutyTrackingControllerProvider);
      if (mounted &&
          localState.hasSession &&
          localState.employeeId != null &&
          user.matchesIdentity(localState.employeeId)) {
        setState(() {
          _tripId = localState.activeTripId;
        });
      }

      // 2. Reconcile with authoritative server active session ONLY when online.
      final bundle = await _future;
      if (!mounted || !bundle.tripsLoadedSuccessfully || _working) return;
      Map<String, dynamic>? active;
      for (final trip in bundle.trips) {
        final isMine = user.matchesIdentity(trip['employeeId']) ||
            user.matchesIdentity(trip['employee_id']);
        if (isMine &&
            (trip['status'] ?? '').toString().trim().toLowerCase() ==
                'active') {
          active = trip;
          break;
        }
      }
      if (!mounted) return;
      if (active == null) {
        // Server authoritatively confirmed zero active sessions for this employee.
        if (ref.read(dutyTrackingControllerProvider).hasSession) {
          await ctrl.stopForPunchOut(flushPending: false);
        }
        if (mounted) {
          setState(() {
            _activeTrip = null;
            _tripId = null;
          });
        }
        return;
      }

      final activeId = (active['id'] ?? '').toString().trim();
      final validCount = _parseValidFixCount(active);
      final confirmedKm = double.tryParse(
              '${active['confirmedKm'] ?? active['totalKm'] ?? active['total_km'] ?? 0}') ??
          0.0;
      final distancePending = active['distancePending'] is bool
          ? active['distancePending'] as bool
          : validCount < 2;

      setState(() {
        _activeTrip = active;
        _tripId = activeId;
      });

      final startLat = double.tryParse(
          '${active['startLat'] ?? active['start_lat'] ?? ''}');
      final startLng = double.tryParse(
          '${active['startLng'] ?? active['start_lng'] ?? ''}');
      final startAddress =
          (active['startAddress'] ?? active['start_address'] ?? '').toString();

      // Always delegate to DutyTrackingController so permission/GPS errors surface
      // truthfully with recovery actions instead of silently stalling on "Waiting…".
      // Do NOT pass server `lastGpsUpdate` as `initialLastFixAt` — Last Fix Time
      // must only ever update from a real device GPS reading.
      await ctrl.startForTrackingFieldDuty(
        tripId: activeId,
        employeeId: user.employeeId,
        assignmentId:
            (active['assignmentId'] ?? active['assignment_id'] ?? '').toString(),
        initialTotalKm: confirmedKm,
        initialValidFixCount: validCount,
        initialDistancePending: distancePending,
        punchInLatitude: startLat,
        punchInLongitude: startLng,
        punchInAddress: startAddress,
        isTrackingAuthorized: true,
      );

      // Hydrate verified server route points for the signed-in employee's active session
      // so the live map shows the punch-in pin and verified travelled path immediately.
      final embeddedPoints = active['locationPoints'] ?? active['location_points'];
      final rawServerPoints = embeddedPoints is List && embeddedPoints.isNotEmpty
          ? embeddedPoints.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList()
          : await ref.read(hrmsRepositoryProvider).trackingTripPoints(activeId);
      final parsedRoute = <TrackedRoutePoint>[];
      for (final rawPt in rawServerPoints) {
        final pt = TrackedRoutePoint.fromMap(rawPt);
        if (pt != null) parsedRoute.add(pt);
      }
      await ctrl.hydrateSessionRoute(
        tripId: activeId,
        startLat: startLat,
        startLng: startLng,
        startAddress: startAddress,
        serverPoints: parsedRoute,
      );
    } catch (_) {
      // Offline or transient network error — keep persisted local session running.
    }
  }

  Future<Position> _getPosition() async {
    if (!await Geolocator.isLocationServiceEnabled()) {
      throw Exception(
          'GPS is turned off. Turn on Location Services before starting field tracking.');
    }
    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await Geolocator.requestPermission();
    }
    if (permission == LocationPermission.denied) {
      throw Exception(
          'Location permission is required for an authorized tracking session.');
    }
    if (permission == LocationPermission.deniedForever) {
      throw Exception(
          'Location permission is permanently denied. Enable Location in App Settings.');
    }
    return Geolocator.getCurrentPosition(
      locationSettings: const LocationSettings(
        accuracy: LocationAccuracy.high,
        timeLimit: Duration(seconds: 25),
      ),
    );
  }

  Future<void> _start(Map<String, dynamic> assignment) async {
    final user = ref.read(authControllerProvider).value!;
    if (!canStartTrackingAssignment(assignment, user)) return;
    final currentDuty = ref.read(dutyTrackingControllerProvider);
    if (_working || _tripId != null || currentDuty.hasSession) return;
    final id = (assignment['id'] ?? assignment['assignmentId']).toString();
    setState(() {
      _working = true;
      _error = null;
    });
    try {
      final position = await _getPosition();
      final response = await ref.read(hrmsRepositoryProvider).startTrip({
        'assignmentId': id,
        'employeeId': user.employeeId,
        'startLat': position.latitude,
        'startLng': position.longitude,
        'startAddress': '',
      });
      final raw = response['data'];
      final trip = raw is Map ? Map<String, dynamic>.from(raw) : response;
      final tripId = (trip['id'] ?? trip['tripId'] ?? '').toString().trim();
      if (tripId.isEmpty) {
        throw Exception('The server did not return a tracking session ID.');
      }
      setState(() {
        _tripId = tripId;
        _activeTrip = trip;
      });
      await ref
          .read(dutyTrackingControllerProvider.notifier)
          .startForTrackingFieldDuty(
            tripId: tripId,
            employeeId: user.employeeId,
            assignmentId: id,
            punchInLatitude: position.latitude,
            punchInLongitude: position.longitude,
            punchInRecordedAt: position.timestamp,
            initialPosition: position,
            isTrackingAuthorized: true,
          );
    } catch (error) {
      if (mounted) {
        final msg = error.toString().replaceFirst('Exception: ', '');
        setState(() => _error = msg);
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(msg)));
      }
    } finally {
      if (mounted) setState(() => _working = false);
    }
  }

  Future<void> _end() async {
    final dutyState = ref.read(dutyTrackingControllerProvider);
    final tripId = _tripId ?? dutyState.activeTripId;
    if (tripId == null || tripId.isEmpty || _working) return;
    setState(() {
      _working = true;
      _error = null;
    });
    try {
      final ctrl = ref.read(dutyTrackingControllerProvider.notifier);
      // Flush any offline queued points before closing session on server.
      await ctrl.flushOfflineQueue(employeeId: dutyState.employeeId);
      Position? endPos;
      try {
        endPos = await _getPosition();
      } catch (_) {
        endPos = null;
      }
      final endLat = endPos?.latitude ?? dutyState.lastLatitude;
      final endLng = endPos?.longitude ?? dutyState.lastLongitude;
      await ref.read(hrmsRepositoryProvider).endTrip(tripId, {
        if (endLat != null) 'endLat': endLat,
        if (endLng != null) 'endLng': endLng,
        'endAddress': '',
      });
      await ctrl.stopForPunchOut(flushPending: false);
      if (mounted) {
        setState(() {
          _tripId = null;
          _activeTrip = null;
        });
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
              content: Text('Field tracking session ended successfully.')),
        );
        _reload();
      }
    } catch (error) {
      if (mounted) {
        final msg = error.toString().replaceFirst('Exception: ', '');
        setState(() => _error = msg);
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(msg)));
      }
    } finally {
      if (mounted) setState(() => _working = false);
    }
  }

  Future<void> _openAssignDutySheet(
      List<Map<String, dynamic>> employees) async {
    final assignable = excludeCeoEmployees(employees);
    if (assignable.isEmpty) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('No eligible employees available.')),
        );
      }
      return;
    }
    var selectedEmp = assignable.first;
    final siteCtrl = TextEditingController();
    final addressCtrl = TextEditingController();
    final purposeCtrl = TextEditingController();
    var durationMode = 'single'; // single | 3days | week | custom
    final today = DateTime.now();
    var startDate = DateTime(today.year, today.month, today.day);
    var endDate = startDate;
    var saving = false;

    DateTime computeEndDate(DateTime start, String mode, DateTime customEnd) {
      switch (mode) {
        case '3days':
          return start.add(const Duration(days: 2));
        case 'week':
          return start.add(const Duration(days: 6));
        case 'custom':
          return customEnd.isBefore(start) ? start : customEnd;
        default:
          return start;
      }
    }

    String scheduleTypeFor(String mode) {
      switch (mode) {
        case 'week':
          return 'Weekly';
        case '3days':
        case 'custom':
          return 'Date Range';
        default:
          return 'One Day';
      }
    }

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (context) => StatefulBuilder(
        builder: (context, setSheetState) {
          final effectiveEnd = computeEndDate(startDate, durationMode, endDate);
          final totalDays = effectiveEnd.difference(startDate).inDays + 1;
          return Padding(
            padding: EdgeInsets.fromLTRB(
              20,
              8,
              20,
              MediaQuery.viewInsetsOf(context).bottom + 24,
            ),
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('Assign Field Duty',
                      style: Theme.of(context).textTheme.titleLarge),
                  const SizedBox(height: 14),
                  DropdownButtonFormField<Map<String, dynamic>>(
                    initialValue: selectedEmp,
                    decoration: const InputDecoration(labelText: 'Employee'),
                    items: assignable
                        .map((e) => DropdownMenuItem(
                              value: e,
                              child: Text(
                                '${e['name']} (${e['employeeId'] ?? e['employee_id'] ?? ''})',
                                overflow: TextOverflow.ellipsis,
                              ),
                            ))
                        .toList(),
                    onChanged: (v) {
                      if (v != null) setSheetState(() => selectedEmp = v);
                    },
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: siteCtrl,
                    decoration: const InputDecoration(
                        labelText: 'Customer / Site Name'),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: addressCtrl,
                    decoration:
                        const InputDecoration(labelText: 'Site Address'),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: purposeCtrl,
                    decoration:
                        const InputDecoration(labelText: 'Visit Purpose'),
                  ),
                  const SizedBox(height: 14),
                  Text(
                    'Duty Duration',
                    style: Theme.of(context)
                        .textTheme
                        .labelLarge
                        ?.copyWith(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      for (final option in const [
                        ('single', 'Single Day'),
                        ('3days', '3 Days'),
                        ('week', '1 Week'),
                        ('custom', 'Custom'),
                      ])
                        ChoiceChip(
                          selected: durationMode == option.$1,
                          label: Text(option.$2),
                          onSelected: (_) => setSheetState(() {
                            durationMode = option.$1;
                            endDate = computeEndDate(
                                startDate, durationMode, endDate);
                          }),
                        ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: () async {
                            final picked = await showDatePicker(
                              context: context,
                              firstDate: DateTime(
                                  today.year, today.month, today.day),
                              lastDate:
                                  today.add(const Duration(days: 180)),
                              initialDate: startDate,
                            );
                            if (picked != null) {
                              setSheetState(() {
                                startDate = picked;
                                endDate = computeEndDate(
                                    startDate, durationMode, endDate);
                              });
                            }
                          },
                          icon: const Icon(Icons.calendar_today_outlined,
                              size: 16),
                          label: Text(
                            durationMode == 'single'
                                ? DateFormat('dd MMM yyyy').format(startDate)
                                : 'From: ${DateFormat('dd MMM').format(startDate)}',
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ),
                      if (durationMode == 'custom') ...[
                        const SizedBox(width: 8),
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: () async {
                              final picked = await showDatePicker(
                                context: context,
                                firstDate: startDate,
                                lastDate:
                                    startDate.add(const Duration(days: 180)),
                                initialDate: effectiveEnd,
                              );
                              if (picked != null) {
                                setSheetState(() => endDate = picked);
                              }
                            },
                            icon: const Icon(Icons.event_outlined, size: 16),
                            label: Text(
                              'To: ${DateFormat('dd MMM').format(effectiveEnd)}',
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                  const SizedBox(height: 8),
                  Container(
                    padding: const EdgeInsets.symmetric(
                        horizontal: 12, vertical: 8),
                    decoration: BoxDecoration(
                      color: Theme.of(context)
                          .colorScheme
                          .primaryContainer
                          .withValues(alpha: 0.45),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text(
                      totalDays == 1
                          ? 'Schedule: ${DateFormat('dd MMM yyyy').format(startDate)} (1 day)'
                          : 'Schedule: ${DateFormat('dd MMM yyyy').format(startDate)} → ${DateFormat('dd MMM yyyy').format(effectiveEnd)} ($totalDays days)',
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w700,
                        color: Theme.of(context).colorScheme.primary,
                      ),
                    ),
                  ),
                  const SizedBox(height: 18),
                  FilledButton(
                    onPressed: saving
                        ? null
                        : () async {
                            if (siteCtrl.text.trim().isEmpty) return;
                            setSheetState(() => saving = true);
                            final startIso =
                                DateFormat('yyyy-MM-dd').format(startDate);
                            final endIso =
                                DateFormat('yyyy-MM-dd').format(effectiveEnd);
                            try {
                              await ref
                                  .read(hrmsRepositoryProvider)
                                  .createTrackingAssignment({
                                'employeeId': selectedEmp['employeeId'] ??
                                    selectedEmp['employee_id'] ??
                                    selectedEmp['id'],
                                'employeeName': selectedEmp['name'],
                                'customerSiteName': siteCtrl.text.trim(),
                                'siteAddress': addressCtrl.text.trim().isEmpty
                                    ? siteCtrl.text.trim()
                                    : addressCtrl.text.trim(),
                                'purpose': purposeCtrl.text.trim().isEmpty
                                    ? 'Authorized Site Visit'
                                    : purposeCtrl.text.trim(),
                                'scheduleType': scheduleTypeFor(durationMode),
                                'startDate': startIso,
                                'endDate': endIso,
                                'scheduledDate': startIso,
                                'date': startIso,
                                'status': 'Scheduled',
                              });
                              if (!context.mounted) return;
                              Navigator.pop(context);
                              ScaffoldMessenger.of(context).showSnackBar(
                                SnackBar(
                                  content: Text(
                                    totalDays == 1
                                        ? 'Field duty assigned for $startIso.'
                                        : 'Field duty assigned ($totalDays days: $startIso to $endIso).',
                                  ),
                                ),
                              );
                              _reload();
                            } catch (err) {
                              if (!context.mounted) return;
                              ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(content: Text(err.toString())));
                            } finally {
                              if (context.mounted) {
                                setSheetState(() => saving = false);
                              }
                            }
                          },
                    child: Text(saving ? 'Assigning…' : 'Assign Field Duty'),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
    siteCtrl.dispose();
    addressCtrl.dispose();
    purposeCtrl.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(authControllerProvider).value;
    if (user == null) {
      return const AppSkeletonList(itemCount: 4, height: 96);
    }
    final dutyState = ref.watch(dutyTrackingControllerProvider);
    // Strict ownership guard: show ONLY the signed-in employee's own active field-duty session.
    final ownsDutyState = dutyState.hasSession &&
        dutyState.employeeId != null &&
        dutyState.employeeId!.trim().isNotEmpty &&
        user.matchesIdentity(dutyState.employeeId);
    final ownsLocalTrip = _tripId != null &&
        _activeTrip != null &&
        (user.matchesIdentity(_activeTrip!['employeeId']) ||
            user.matchesIdentity(_activeTrip!['employee_id']));
    if (!user.isCeo && (ownsDutyState || ownsLocalTrip)) {
      return _activeSession(
        context,
        ownsDutyState ? dutyState : const DutyTrackingState(),
      );
    }

    return FutureBuilder<_TrackingBundle>(
      future: _future,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const AppSkeletonList(itemCount: 5, height: 96);
        }
        if (snapshot.hasError) {
          return AppErrorView(error: snapshot.error!, onRetry: _reload);
        }
        final bundle = snapshot.data!;
        final activeTrips = bundle.trips
            .where(
                (t) => (t['status'] ?? '').toString().toLowerCase() == 'active')
            .length;
        final totalKm = bundle.trips.fold<double>(
          0,
          (sum, t) =>
              sum +
              (double.tryParse(
                      '${t['confirmedKm'] ?? t['totalKm'] ?? t['total_km'] ?? 0}') ??
                  0),
        );
        final openAlertKeys = <String>{};
        for (final a in bundle.alerts) {
          final statusStr = (a['status'] ?? '').toString().trim().toLowerCase();
          final isOpen = statusStr.isNotEmpty
              ? statusStr == 'open'
              : (a['resolved'] != true && a['is_resolved'] != true);
          if (!isOpen) continue;
          final empKey =
              (a['employeeId'] ?? a['employee_id'] ?? '').toString().trim().toLowerCase();
          final sessKey =
              (a['tripId'] ?? a['trip_id'] ?? a['assignmentId'] ?? a['assignment_id'] ?? '')
                  .toString()
                  .trim()
                  .toLowerCase();
          final srcKey =
              (a['trackingSource'] ?? a['tracking_source'] ?? 'unknown')
                  .toString()
                  .trim()
                  .toLowerCase();
          final causeKey =
              (a['cause'] ?? a['alertType'] ?? a['alert_type'] ?? 'signal_interrupted')
                  .toString()
                  .trim()
                  .toLowerCase();
          openAlertKeys.add('$empKey|$sessKey|$srcKey|$causeKey');
        }
        final openAlerts = openAlertKeys.length;

        final tabs = user.isManagement
            ? const [
                _TrackingTab.duties,
                _TrackingTab.history,
                _TrackingTab.alerts
              ]
            : const [_TrackingTab.duties, _TrackingTab.history];

        return Scaffold(
          backgroundColor: Colors.transparent,
          floatingActionButton: user.isManagement && _tab == _TrackingTab.duties
              ? FloatingActionButton.extended(
                  onPressed: () => _openAssignDutySheet(bundle.employees),
                  icon: const Icon(Icons.add_location_alt_outlined),
                  label: const Text('Assign Duty'),
                )
              : null,
          body: RefreshIndicator(
            onRefresh: () async {
              _reload();
              await _future;
            },
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 100),
              children: [
                Row(
                  children: [
                    Expanded(
                      child: CompactKpiCard(
                        label: 'Active Trips',
                        value: '$activeTrips',
                        subtitle: '${bundle.assignments.length} duties',
                        icon: Icons.my_location_rounded,
                        accentColor: AppTokens.success,
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: CompactKpiCard(
                        label: 'Distance Logged',
                        value: '${totalKm.toStringAsFixed(1)} km',
                        subtitle: '${bundle.trips.length} sessions',
                        icon: Icons.route_outlined,
                        accentColor: AppTokens.brand,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                AdaptiveSegmentedControl<_TrackingTab>(
                  values: tabs,
                  selected: tabs.contains(_tab) ? _tab : _TrackingTab.duties,
                  labelBuilder: (t) => switch (t) {
                    _TrackingTab.duties =>
                      'Duties (${bundle.assignments.length})',
                    _TrackingTab.history => 'History (${bundle.trips.length})',
                    _TrackingTab.alerts => 'Alerts ($openAlerts)',
                  },
                  onChanged: (t) => setState(() => _tab = t),
                ),
                const SizedBox(height: 14),
                if (_tab == _TrackingTab.duties) ...[
                  if (bundle.assignments.isEmpty)
                    const EmptyState(
                      icon: Icons.location_off_outlined,
                      title: 'No field duties assigned',
                      message:
                          'Authorized field duties and site visits appear here.',
                    )
                  else
                    ...bundle.assignments.map((item) => _AssignmentCard(
                          item: item,
                          canStart: canStartTrackingAssignment(item, user),
                          working: _working,
                          onStart: () => _start(item),
                        )),
                ] else if (_tab == _TrackingTab.history) ...[
                  if (bundle.trips.isEmpty)
                    const EmptyState(
                      icon: Icons.route_outlined,
                      title: 'No travel history yet',
                      message:
                          'Server-confirmed travel sessions with GPS routes appear here.',
                    )
                  else
                    ...bundle.trips.map((trip) => _TripCard(
                          trip: trip,
                          onTap: () => _showTrip(trip),
                        )),
                ] else ...[
                  if (bundle.alerts.isEmpty)
                    const EmptyState(
                      icon: Icons.verified_outlined,
                      title: 'No GPS alerts',
                      message: 'All field sessions are operating cleanly.',
                    )
                  else
                    ...bundle.alerts.map((alert) {
                      final statusStr =
                          (alert['status'] ?? '').toString().trim().toLowerCase();
                      final resolved = statusStr.isNotEmpty
                          ? statusStr != 'open'
                          : (alert['resolved'] == true ||
                              alert['is_resolved'] == true);
                      final repeatCount = int.tryParse(
                              '${alert['repeatCount'] ?? alert['repeat_count'] ?? 1}') ??
                          1;
                      final sourceRaw = (alert['trackingSource'] ??
                              alert['tracking_source'] ??
                              'unknown')
                          .toString()
                          .toLowerCase();
                      final sourceLabel = sourceRaw == 'flutter_mobile'
                          ? 'Android App'
                          : sourceRaw == 'browser_watch'
                              ? 'Web Browser'
                              : 'Tracker';
                      final empName = (alert['employeeName'] ??
                              alert['employee_name'] ??
                              alert['employeeId'] ??
                              '')
                          .toString();
                      final causeMsg = (alert['causeMessage'] ??
                              alert['cause_message'] ??
                              alert['message'] ??
                              '')
                          .toString();
                      final resolvedReason = (alert['resolvedReason'] ??
                              alert['resolved_reason'] ??
                              '')
                          .toString();
                      final lastSeenRaw = (alert['lastSeenAt'] ??
                              alert['last_seen_at'] ??
                              alert['issueStartTime'] ??
                              alert['issue_start_time'])
                          ?.toString();
                      final lastSeenLabel = lastSeenRaw != null &&
                              DateTime.tryParse(lastSeenRaw) != null
                          ? DateFormat('hh:mm:ss a')
                              .format(DateTime.parse(lastSeenRaw).toLocal())
                          : '';
                      final eventsList = alert['events'] is List
                          ? alert['events'] as List
                          : const [];
                      final subtitleParts = <String>[
                        if (empName.isNotEmpty) empName,
                        sourceLabel,
                        if (repeatCount > 1) '×$repeatCount repeats',
                        if (lastSeenLabel.isNotEmpty) 'Last: $lastSeenLabel',
                        if (eventsList.isNotEmpty)
                          '${eventsList.length} event${eventsList.length == 1 ? '' : 's'}',
                      ];
                      final detailLine = resolved && resolvedReason.isNotEmpty
                          ? resolvedReason
                          : causeMsg;

                      return Card(
                        margin: const EdgeInsets.only(bottom: 10),
                        child: ListTile(
                          leading: Icon(
                            resolved
                                ? Icons.check_circle_outline
                                : Icons.warning_amber_rounded,
                            color: resolved
                                ? AppTokens.success
                                : AppTokens.warning,
                          ),
                          title: Text(
                            '${alert['alertType'] ?? alert['alert_type'] ?? alert['type'] ?? 'GPS Alert'}${repeatCount > 1 ? ' (×$repeatCount)' : ''}',
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                          subtitle: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              if (subtitleParts.isNotEmpty)
                                Text(subtitleParts.join(' · ')),
                              if (detailLine.isNotEmpty)
                                Text(
                                  detailLine,
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                ),
                            ],
                          ),
                          trailing: resolved
                              ? const StatusPill('Resolved')
                              : TextButton(
                                  onPressed: () async {
                                    await ref
                                        .read(hrmsRepositoryProvider)
                                        .resolveTrackingAlert(
                                            alert['id'].toString());
                                    _reload();
                                  },
                                  child: const Text('Resolve'),
                                ),
                        ),
                      );
                    }),
                ],
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _activeSession(BuildContext context, DutyTrackingState dutyState) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final isInterrupted = dutyState.isInterrupted;
    final isOffline = dutyState.isOffline;
    final accentColor = isInterrupted
        ? AppTokens.danger
        : isOffline
            ? AppTokens.warning
            : AppTokens.success;
    final statusIcon = isInterrupted
        ? Icons.gps_off_rounded
        : isOffline
            ? Icons.cloud_off_rounded
            : Icons.my_location_rounded;
    final headline = isInterrupted
        ? 'Field Tracking Paused'
        : isOffline
            ? 'Tracking Active (Offline)'
            : 'Live Field Tracking Active';
    final staleFix =
        dutyState.hasCurrentFix && isStaleFix(dutyState.lastFixAt);
    final fixTimeLabel = dutyState.lastFixAt != null
        ? (staleFix
            ? 'Last known · ${DateFormat('hh:mm:ss a').format(dutyState.lastFixAt!)}'
            : DateFormat('hh:mm:ss a').format(dutyState.lastFixAt!))
        : isInterrupted
            ? 'No fix yet'
            : 'Waiting for GPS';

    final rawSiteLabel = (_activeTrip?['customerSiteName'] ??
            _activeTrip?['customer_site_name'] ??
            '')
        .toString()
        .trim();
    final dutyTitle =
        rawSiteLabel.isNotEmpty ? rawSiteLabel : 'Regular Field Duty';

    final screenHeight = MediaQuery.sizeOf(context).height;
    final mapHeight = screenHeight < 680 ? 172.0 : 204.0;
    final showStatusBanner = isInterrupted || isOffline || !dutyState.hasCurrentFix;

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
      children: [
        Card(
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(18),
            side: BorderSide(color: scheme.outlineVariant),
          ),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                // Compact Duty Header (matches reference layout)
                Row(
                  children: [
                    Container(
                      width: 46,
                      height: 46,
                      decoration: BoxDecoration(
                        color: accentColor.withValues(alpha: 0.12),
                        shape: BoxShape.circle,
                      ),
                      child: Icon(statusIcon, size: 24, color: accentColor),
                    ),
                    Container(
                      width: 1,
                      height: 36,
                      margin: const EdgeInsets.symmetric(horizontal: 12),
                      color: scheme.outlineVariant,
                    ),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            headline,
                            style: theme.textTheme.titleMedium?.copyWith(
                              fontWeight: FontWeight.w800,
                              fontSize: 16.5,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            dutyTitle,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.bodyMedium?.copyWith(
                              color: scheme.onSurfaceVariant,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                if (showStatusBanner) ...[
                  const SizedBox(height: 8),
                  Text(
                    dutyState.statusMessage,
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: isInterrupted
                          ? scheme.error
                          : scheme.onSurfaceVariant,
                      fontWeight:
                          isInterrupted ? FontWeight.w600 : FontWeight.w500,
                    ),
                  ),
                ],
                const Divider(height: 22),
                // Current Location Address (below duty title, above live map & GPS details)
                CurrentLocationBanner(dutyState: dutyState),
                const SizedBox(height: 12),
                // Live Interactive Map (punch-in pin, live accuracy circle, gap-preserving route, centre button)
                LiveEmployeeTrackingMap(
                  dutyState: dutyState,
                  height: mapHeight,
                  enableNetworkTiles: widget.enableMapTiles,
                ),
                const SizedBox(height: 14),
                // Existing GPS Details
                DetailKeyValueRow(
                  label: 'GPS Accuracy',
                  value: dutyState.accuracyDisplayLabel,
                ),
                DetailKeyValueRow(
                  label: 'Last Fix Time',
                  value: fixTimeLabel,
                ),
                DetailKeyValueRow(
                  label: 'Points Synced',
                  value: '${dutyState.pointsUploaded}',
                ),
                if (dutyState.queuedOfflineCount > 0)
                  DetailKeyValueRow(
                    label: 'Queued Offline',
                    value: '${dutyState.queuedOfflineCount} pending sync',
                  ),
                DetailKeyValueRow(
                  label: 'Server Distance',
                  value: dutyState.distanceDisplayLabel,
                ),
                if (_error != null) ...[
                  const SizedBox(height: 8),
                  Text(
                    _error!,
                    textAlign: TextAlign.center,
                    style: TextStyle(color: scheme.error),
                  ),
                ],
                const SizedBox(height: 14),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton.icon(
                    style: FilledButton.styleFrom(
                      backgroundColor: AppTokens.danger,
                      minimumSize: const Size.fromHeight(48),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                    onPressed: _working ? null : _end,
                    icon: const Icon(Icons.stop_rounded),
                    label: Text(_working
                        ? 'Ending Session…'
                        : 'End Tracking Session'),
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Future<void> _showTrip(Map<String, dynamic> trip) =>
      showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        showDragHandle: true,
        builder: (_) => _TripDetails(trip: trip),
      );
}

class _TrackingBundle {
  const _TrackingBundle({
    required this.assignments,
    required this.trips,
    required this.alerts,
    required this.employees,
    this.tripsLoadedSuccessfully = true,
  });
  final List<Map<String, dynamic>> assignments;
  final List<Map<String, dynamic>> trips;
  final List<Map<String, dynamic>> alerts;
  final List<Map<String, dynamic>> employees;
  final bool tripsLoadedSuccessfully;
}

class _AssignmentCard extends StatelessWidget {
  const _AssignmentCard({
    required this.item,
    required this.canStart,
    required this.working,
    required this.onStart,
  });

  final Map<String, dynamic> item;
  final bool canStart;
  final bool working;
  final VoidCallback onStart;

  @override
  Widget build(BuildContext context) {
    final title = (item['customerSiteName'] ??
            item['customer_site_name'] ??
            item['siteAddress'] ??
            'Field Duty')
        .toString();
    final employee =
        (item['employeeName'] ?? item['employee_name'] ?? '').toString();
    final status = (item['status'] ?? 'Scheduled').toString();
    final date = formatDisplayDate(
        (item['date'] ?? item['scheduled_date'] ?? item['created_at'])
            ?.toString());

    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(title,
                          style: const TextStyle(
                              fontSize: 15, fontWeight: FontWeight.w800)),
                      const SizedBox(height: 2),
                      Text(
                        [if (employee.isNotEmpty) employee, date].join(' · '),
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ],
                  ),
                ),
                StatusPill(status),
              ],
            ),
            if (canStart) ...[
              const SizedBox(height: 12),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: working ? null : onStart,
                  icon: const Icon(Icons.play_arrow_rounded),
                  label: const Text('Start Authorized Tracking'),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _TripCard extends StatelessWidget {
  const _TripCard({required this.trip, required this.onTap});
  final Map<String, dynamic> trip;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final site = (trip['customerSiteName'] ??
            trip['customer_site_name'] ??
            trip['endAddress'] ??
            'Field Trip')
        .toString();
    final emp =
        (trip['employeeName'] ?? trip['employee_name'] ?? '').toString();
    final km = double.tryParse(
            '${trip['confirmedKm'] ?? trip['totalKm'] ?? trip['total_km'] ?? 0}') ??
        0;
    final rawPoints = trip['locationPoints'] ?? trip['location_points'];
    final validCount = trip['validFixCount'] is num
        ? (trip['validFixCount'] as num).toInt()
        : (rawPoints is List
            ? rawPoints
                .whereType<Map>()
                .where((p) =>
                    p['isRejected'] != true && p['is_rejected'] != true)
                .length
            : 0);
    final distancePending = trip['distancePending'] is bool
        ? trip['distancePending'] as bool
        : validCount < 2;
    final kmLabel =
        distancePending ? 'Distance pending' : '${km.toStringAsFixed(2)} km';
    final status = (trip['status'] ?? 'Completed').toString();
    final started = formatDisplayDateTime(
        (trip['tripStartTime'] ?? trip['trip_start_time'])?.toString());

    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
        leading: CircleAvatar(
          backgroundColor: Theme.of(context).colorScheme.primaryContainer,
          child: Icon(Icons.route_outlined,
              color: Theme.of(context).colorScheme.onPrimaryContainer),
        ),
        title: Text(
          emp.isNotEmpty ? '$emp · $site' : site,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(fontWeight: FontWeight.w700),
        ),
        subtitle: Text('$started · $kmLabel'),
        trailing: StatusPill(status),
        onTap: onTap,
      ),
    );
  }
}

class _TripDetails extends StatefulWidget {
  const _TripDetails({required this.trip});
  final Map<String, dynamic> trip;

  @override
  State<_TripDetails> createState() => _TripDetailsState();
}

class _TripDetailsState extends State<_TripDetails> {
  final _mapController = MapController();

  @override
  Widget build(BuildContext context) {
    final trip = widget.trip;
    final rawPoints = trip['locationPoints'] ?? trip['location_points'];
    final sortedRaw = rawPoints is List
        ? rawPoints
            .whereType<Map>()
            .map((p) => Map<String, dynamic>.from(p))
            .where((p) => p['isRejected'] != true && p['is_rejected'] != true)
            .toList()
        : <Map<String, dynamic>>[];
    sortedRaw.sort((a, b) {
      final ta = DateTime.tryParse(
                  '${a['recordedAt'] ?? a['recorded_at'] ?? ''}')
              ?.millisecondsSinceEpoch ??
          0;
      final tb = DateTime.tryParse(
                  '${b['recordedAt'] ?? b['recorded_at'] ?? ''}')
              ?.millisecondsSinceEpoch ??
          0;
      return ta.compareTo(tb);
    });
    final points = sortedRaw
        .map((data) {
          final lat = double.tryParse('${data['latitude'] ?? data['lat']}');
          final lng = double.tryParse('${data['longitude'] ?? data['lng']}');
          return lat == null || lng == null ? null : LatLng(lat, lng);
        })
        .whereType<LatLng>()
        .toList(growable: false);
    final km = double.tryParse(
            '${trip['confirmedKm'] ?? trip['totalKm'] ?? trip['total_km'] ?? 0}') ??
        0;
    final validCount = trip['validFixCount'] is num
        ? (trip['validFixCount'] as num).toInt()
        : points.length;
    final distancePending = trip['distancePending'] is bool
        ? trip['distancePending'] as bool
        : validCount < 2;
    final kmLabel =
        distancePending ? 'Distance pending' : '${km.toStringAsFixed(2)} km';
    final status = (trip['status'] ?? 'Completed').toString();
    final site = (trip['customerSiteName'] ??
            trip['customer_site_name'] ??
            trip['endAddress'] ??
            'Route Details')
        .toString();
    final quality = validCount >= 4
        ? 'Verified GPS'
        : validCount >= 2
            ? 'Verified Stationary / Short'
            : validCount == 1
                ? 'Punch-in location'
                : 'No GPS';

    // Deduplicate overlapping start/end markers when only 1 point or <25m apart.
    final sameStartEnd = points.length >= 2 &&
        const Distance().as(LengthUnit.Meter, points.first, points.last) < 25;

    return FractionallySizedBox(
      heightFactor: .9,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
        children: [
          Row(
            children: [
              Expanded(
                child:
                    Text(site, style: Theme.of(context).textTheme.titleLarge),
              ),
              StatusPill(status),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            '$kmLabel · $validCount valid fixes · $quality',
            style: Theme.of(context).textTheme.bodySmall,
          ),
          const SizedBox(height: 14),
          if (points.isNotEmpty)
            Stack(
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(18),
                  child: SizedBox(
                    height: 360,
                    child: FlutterMap(
                      mapController: _mapController,
                      options: MapOptions(
                        initialCenter: points.last,
                        initialZoom: 15,
                      ),
                      children: [
                        TileLayer(
                          urlTemplate:
                              'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                          userAgentPackageName: 'com.businz.hrms',
                        ),
                        if (points.length > 1)
                          PolylineLayer(
                            polylines: [
                              Polyline(
                                points: points,
                                strokeWidth: 5,
                                color: AppTokens.info,
                              ),
                            ],
                          ),
                        MarkerLayer(
                          markers: [
                            Marker(
                              point: points.first,
                              width: 34,
                              height: 34,
                              child: _MapPinBadge(
                                label: sameStartEnd ? 'V' : 'A',
                                color: sameStartEnd
                                    ? AppTokens.solarAccent
                                    : AppTokens.success,
                              ),
                            ),
                            if (!sameStartEnd && points.length > 1)
                              Marker(
                                point: points.last,
                                width: 34,
                                height: 34,
                                child: const _MapPinBadge(
                                  label: 'B',
                                  color: AppTokens.danger,
                                ),
                              ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
                // Clean 4-button Apple/Google Maps floating control bar
                Positioned(
                  right: 10,
                  top: 10,
                  child: Column(
                    children: [
                      _MapControlButton(
                        icon: Icons.add_rounded,
                        onTap: () => _mapController.move(
                          _mapController.camera.center,
                          (_mapController.camera.zoom + 1).clamp(3, 19),
                        ),
                      ),
                      const SizedBox(height: 6),
                      _MapControlButton(
                        icon: Icons.remove_rounded,
                        onTap: () => _mapController.move(
                          _mapController.camera.center,
                          (_mapController.camera.zoom - 1).clamp(3, 19),
                        ),
                      ),
                      const SizedBox(height: 6),
                      _MapControlButton(
                        icon: Icons.my_location_rounded,
                        onTap: () => _mapController.move(points.last, 15.5),
                      ),
                      const SizedBox(height: 6),
                      _MapControlButton(
                        icon: Icons.fit_screen_rounded,
                        onTap: () {
                          if (points.length > 1) {
                            _mapController.fitCamera(
                              CameraFit.coordinates(
                                coordinates: points,
                                padding: const EdgeInsets.all(42),
                              ),
                            );
                          } else {
                            _mapController.move(points.first, 16);
                          }
                        },
                      ),
                    ],
                  ),
                ),
              ],
            )
          else
            const EmptyState(
              icon: Icons.map_outlined,
              title: 'Route points unavailable',
              message: 'No GPS coordinates were captured for this session.',
            ),
        ],
      ),
    );
  }
}

class _MapPinBadge extends StatelessWidget {
  const _MapPinBadge({required this.label, required this.color});
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
        decoration: BoxDecoration(
          color: color,
          shape: BoxShape.circle,
          border: Border.all(color: Colors.white, width: 2.5),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withValues(alpha: 0.2),
              blurRadius: 6,
            ),
          ],
        ),
        alignment: Alignment.center,
        child: Text(
          label,
          style: const TextStyle(
            color: Colors.white,
            fontSize: 12,
            fontWeight: FontWeight.w900,
          ),
        ),
      );
}

class _MapControlButton extends StatelessWidget {
  const _MapControlButton({required this.icon, required this.onTap});
  final IconData icon;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Material(
        color: Theme.of(context).colorScheme.surface,
        elevation: 2,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
        child: InkWell(
          borderRadius: BorderRadius.circular(10),
          onTap: onTap,
          child: SizedBox(
            width: 36,
            height: 36,
            child: Icon(icon, size: 19),
          ),
        ),
      );
}
