import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:latlong2/latlong.dart';

import '../../../app/providers.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../auth/application/auth_controller.dart';
import '../../shared/presentation/async_content.dart';
import 'ceo_settings_widgets.dart';

class CeoAttendanceTimeScreen extends ConsumerStatefulWidget {
  const CeoAttendanceTimeScreen({super.key});

  @override
  ConsumerState<CeoAttendanceTimeScreen> createState() =>
      _CeoAttendanceTimeScreenState();
}

class _CeoAttendanceTimeScreenState
    extends ConsumerState<CeoAttendanceTimeScreen> {
  int _tabIndex = 0;
  bool _saving = false;
  late Future<_AttendanceTimeBundle> _future;

  // Attendance Day Cycle state
  bool _attHydrated = false;
  String _dayStartTime = '05:00';
  bool _requirePunchOut = true;
  final _autoPunchOutCtrl = TextEditingController(text: '12');

  // Geofence state
  bool _geoHydrated = false;
  bool _geoEnabled = true;
  bool _geoStrict = true;
  final _officeNameCtrl = TextEditingController();
  final _addressCtrl = TextEditingController();
  final _latCtrl = TextEditingController(text: '13.149000');
  final _lngCtrl = TextEditingController(text: '80.231000');
  final _mapLinkCtrl = TextEditingController();
  int _radiusMeters = 250;
  bool _resolvingLink = false;

  // Weekly off state
  bool _weekHydrated = false;
  Set<String> _offDays = {'Sunday'};
  static const _allWeekDays = [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ];

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  @override
  void dispose() {
    _autoPunchOutCtrl.dispose();
    _officeNameCtrl.dispose();
    _addressCtrl.dispose();
    _latCtrl.dispose();
    _lngCtrl.dispose();
    _mapLinkCtrl.dispose();
    super.dispose();
  }

  Future<_AttendanceTimeBundle> _load({bool forceRefresh = false}) async {
    final repo = ref.read(hrmsRepositoryProvider);
    final results = await Future.wait<dynamic>([
      repo.attendanceSettings().catchError((_) => <String, dynamic>{}),
      repo.geofenceSettings().catchError((_) => <String, dynamic>{}),
      repo.getCompanySettings(const [
        'master_attendance_policies_data',
        'holiday_policies_data',
        'weekly_schedules_data',
      ]),
      repo.shifts().catchError((_) => <Map<String, dynamic>>[]),
      repo.departments(forceRefresh: forceRefresh).catchError((_) => <Map<String, dynamic>>[]),
    ]);

    final attCfg = results[0] as Map<String, dynamic>;
    final geoCfg = results[1] as Map<String, dynamic>;
    final settings = results[2] as Map<String, dynamic>;
    final shifts = results[3] as List<Map<String, dynamic>>;
    final depts = (results[4] as List<Map<String, dynamic>>)
        .map((d) => (d['name'] ?? d['department'] ?? '').toString().trim())
        .where((s) => s.isNotEmpty)
        .toSet()
        .toList()
      ..sort();

    final latePolicies = settings['master_attendance_policies_data'] is List
        ? (settings['master_attendance_policies_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList()
        : <Map<String, dynamic>>[];

    final holidays = settings['holiday_policies_data'] is List
        ? (settings['holiday_policies_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList()
        : <Map<String, dynamic>>[];

    final weeklySchedules = settings['weekly_schedules_data'] is List
        ? (settings['weekly_schedules_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList()
        : <Map<String, dynamic>>[];

    if (!_attHydrated || forceRefresh) {
      _dayStartTime = (attCfg['attendanceDayStartTime'] ?? '05:00').toString();
      _requirePunchOut = attCfg['noAttendanceWithoutPunchOut'] != false;
      _autoPunchOutCtrl.text =
          '${(attCfg['autoPunchOutAfterHours'] as num?)?.toInt() ?? 12}';
      _attHydrated = true;
    }

    if (!_geoHydrated || forceRefresh) {
      _geoEnabled = geoCfg['enabled'] != false && geoCfg['isEnabled'] != false;
      _geoStrict =
          geoCfg['enforceStrictly'] != false && geoCfg['strictMode'] != false;
      _officeNameCtrl.text =
          (geoCfg['officeName'] ?? 'Head Office').toString();
      _addressCtrl.text = (geoCfg['address'] ?? '').toString();
      final lat = (geoCfg['centerLat'] ?? geoCfg['latitude']);
      final lng = (geoCfg['centerLng'] ?? geoCfg['longitude']);
      if (lat is num) _latCtrl.text = lat.toDouble().toStringAsFixed(6);
      if (lng is num) _lngCtrl.text = lng.toDouble().toStringAsFixed(6);
      _mapLinkCtrl.text = (geoCfg['googleMapsLink'] ?? '').toString();
      final r = (geoCfg['radiusMeters'] as num?)?.toInt() ?? 250;
      _radiusMeters = const [30, 50, 100, 150, 200, 250, 300, 500, 1000, 2000]
              .contains(r)
          ? r
          : 250;
      _geoHydrated = true;
    }

    if (!_weekHydrated || forceRefresh) {
      if (weeklySchedules.isNotEmpty) {
        final primary = weeklySchedules.firstWhere(
          (w) => w['isDefault'] == true,
          orElse: () => weeklySchedules.first,
        );
        final rawOff = (primary['offDays'] ?? 'Sunday').toString();
        final parsed = rawOff
            .split(',')
            .map((s) => s.trim())
            .where((s) => _allWeekDays.contains(s))
            .toSet();
        if (parsed.isNotEmpty) _offDays = parsed;
      }
      _weekHydrated = true;
    }

    return _AttendanceTimeBundle(
      attendanceConfig: attCfg,
      geofenceConfig: geoCfg,
      latePolicies: latePolicies,
      holidays: holidays,
      weeklySchedules: weeklySchedules,
      shifts: shifts,
      departments: depts,
    );
  }

  void _reload() => setState(() => _future = _load(forceRefresh: true));

  Future<void> _saveDayCycle(_AttendanceTimeBundle bundle) async {
    setState(() => _saving = true);
    try {
      final payload = Map<String, dynamic>.from(bundle.attendanceConfig)
        ..['attendanceDayStartTime'] = _dayStartTime
        ..['attendanceTimezone'] =
            (bundle.attendanceConfig['attendanceTimezone'] ?? 'Asia/Kolkata')
                .toString()
        ..['noAttendanceWithoutPunchOut'] = _requirePunchOut
        ..['autoPunchOutAfterHours'] =
            (int.tryParse(_autoPunchOutCtrl.text.trim()) ?? 12).clamp(4, 24);
      await ref.read(hrmsRepositoryProvider).saveAttendanceSettings(payload);
      if (mounted) {
        showCeoToast(context, 'Attendance cycle & rules saved.');
        _reload();
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _saveLatePolicies(List<Map<String, dynamic>> updated) async {
    setState(() => _saving = true);
    try {
      await ref
          .read(hrmsRepositoryProvider)
          .upsertCompanySetting('master_attendance_policies_data', updated);
      if (mounted) {
        showCeoToast(context, 'Late attendance policies saved.');
        _reload();
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _openLatePolicyEditor(
    _AttendanceTimeBundle bundle, {
    Map<String, dynamic>? existing,
  }) async {
    final actor = ref.read(authControllerProvider).value?.name ?? 'CEO';
    final result = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _LatePolicySheet(
        existing: existing,
        departments: bundle.departments,
        actorName: actor,
      ),
    );
    if (result == null) return;
    final id = result['id'].toString();
    final updated = <Map<String, dynamic>>[
      ...bundle.latePolicies.where((p) => p['id'].toString() != id),
      result,
    ];
    await _saveLatePolicies(updated);
  }

  Future<void> _useCurrentGpsLocation() async {
    try {
      var perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied) {
        perm = await Geolocator.requestPermission();
      }
      if (perm == LocationPermission.denied ||
          perm == LocationPermission.deniedForever) {
        if (mounted) {
          showCeoToast(context, 'Location permission required.', isError: true);
        }
        return;
      }
      final pos = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 12),
        ),
      );
      if (!mounted) return;
      setState(() {
        _latCtrl.text = pos.latitude.toStringAsFixed(6);
        _lngCtrl.text = pos.longitude.toStringAsFixed(6);
        _mapLinkCtrl.text =
            'https://www.google.com/maps?q=${_latCtrl.text},${_lngCtrl.text}';
      });
      showCeoToast(context, 'Pinned current GPS location.');
    } catch (e) {
      if (mounted) showCeoToast(context, 'GPS error: $e', isError: true);
    }
  }

  Future<void> _resolveMapLink() async {
    final url = _mapLinkCtrl.text.trim();
    if (url.isEmpty) return;
    setState(() => _resolvingLink = true);
    try {
      final res = await ref.read(hrmsRepositoryProvider).resolveMapLink(url);
      final data = res['data'] is Map ? res['data'] as Map : res;
      final lat = data['lat'];
      final lng = data['lng'];
      if (lat is num && lng is num && mounted) {
        setState(() {
          _latCtrl.text = lat.toDouble().toStringAsFixed(6);
          _lngCtrl.text = lng.toDouble().toStringAsFixed(6);
        });
        showCeoToast(context, 'Extracted coordinates from Google Maps link.');
      } else if (mounted) {
        showCeoToast(
          context,
          (data['message'] ?? 'Could not extract coordinates from link.')
              .toString(),
          isError: true,
        );
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _resolvingLink = false);
    }
  }

  Future<void> _saveGeofence() async {
    final lat = double.tryParse(_latCtrl.text.trim());
    final lng = double.tryParse(_lngCtrl.text.trim());
    if (lat == null || lng == null || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      showCeoToast(context, 'Enter valid latitude and longitude.',
          isError: true);
      return;
    }
    setState(() => _saving = true);
    try {
      final canonicalLink =
          'https://www.google.com/maps?q=${lat.toStringAsFixed(6)},${lng.toStringAsFixed(6)}';
      await ref.read(hrmsRepositoryProvider).saveGeofenceSettings({
        'officeName': _officeNameCtrl.text.trim().isEmpty
            ? 'Head Office'
            : _officeNameCtrl.text.trim(),
        'address': _addressCtrl.text.trim(),
        'centerLat': double.parse(lat.toStringAsFixed(6)),
        'latitude': double.parse(lat.toStringAsFixed(6)),
        'centerLng': double.parse(lng.toStringAsFixed(6)),
        'longitude': double.parse(lng.toStringAsFixed(6)),
        'radiusMeters': _radiusMeters,
        'enabled': _geoEnabled,
        'isEnabled': _geoEnabled,
        'enforceStrictly': _geoStrict,
        'strictMode': _geoStrict,
        'googleMapsLink': canonicalLink,
        'confirmCoordinateSource': 'manual_pin',
      });
      if (mounted) {
        showCeoToast(context, 'GPS Geofence perimeter saved.');
        _reload();
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _saveWeeklyOffs(_AttendanceTimeBundle bundle) async {
    if (_offDays.isEmpty) {
      showCeoToast(context, 'Select at least 1 weekly off day.', isError: true);
      return;
    }
    setState(() => _saving = true);
    try {
      final workDays = _allWeekDays.where((d) => !_offDays.contains(d)).join(', ');
      final offStr = _allWeekDays.where((d) => _offDays.contains(d)).join(', ');
      final primary = <String, dynamic>{
        'id': 'ws-default',
        'name': 'General Weekly Off',
        'workingDays': workDays,
        'offDays': offStr,
        'isDefault': true,
      };
      final others = bundle.weeklySchedules
          .where((w) => w['id'] != 'ws-default' && w['isDefault'] != true)
          .toList();
      await ref
          .read(hrmsRepositoryProvider)
          .upsertCompanySetting('weekly_schedules_data', [primary, ...others]);
      if (mounted) {
        showCeoToast(context, 'Weekly off schedule saved.');
        _reload();
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _openHolidayEditor(
    _AttendanceTimeBundle bundle, {
    Map<String, dynamic>? existing,
  }) async {
    final result = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _HolidayEditorSheet(existing: existing),
    );
    if (result == null) return;
    final id = result['id'].toString();
    final updated = <Map<String, dynamic>>[
      ...bundle.holidays.where((h) => h['id'].toString() != id),
      result,
    ]..sort((a, b) => (a['date'] ?? '').toString().compareTo((b['date'] ?? '').toString()));
    setState(() => _saving = true);
    try {
      await ref
          .read(hrmsRepositoryProvider)
          .upsertCompanySetting('holiday_policies_data', updated);
      if (mounted) {
        showCeoToast(context, 'Holiday calendar updated.');
        _reload();
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _deleteHoliday(
    _AttendanceTimeBundle bundle,
    Map<String, dynamic> holiday,
  ) async {
    final ok = await showAdaptiveConfirmDialog(
      context: context,
      title: 'Delete Holiday?',
      message: 'Remove "${holiday['name']}" (${holiday['date']})?',
      confirmLabel: 'Delete',
      destructive: true,
    );
    if (!ok) return;
    final id = holiday['id'].toString();
    final updated =
        bundle.holidays.where((h) => h['id'].toString() != id).toList();
    setState(() => _saving = true);
    try {
      await ref
          .read(hrmsRepositoryProvider)
          .upsertCompanySetting('holiday_policies_data', updated);
      if (mounted) {
        showCeoToast(context, 'Holiday removed.');
        _reload();
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return CeoOnlyGuard(
      featureTitle: 'Attendance & Time Settings',
      child: FutureBuilder<_AttendanceTimeBundle>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.hasError) {
            return AppErrorView(error: snapshot.error!, onRetry: _reload);
          }
          final bundle = snapshot.data!;
          return Column(
            children: [
              const SizedBox(height: 8),
              CeoSettingsTabBar(
                selectedIndex: _tabIndex,
                onSelect: (idx) => setState(() => _tabIndex = idx),
                tabs: [
                  (
                    label: 'Late Policy',
                    icon: Icons.schedule_rounded,
                    badge: bundle.latePolicies.length,
                  ),
                  const (
                    label: 'GPS Geofence',
                    icon: Icons.my_location_rounded,
                    badge: null,
                  ),
                  (
                    label: 'Week Off & Holidays',
                    icon: Icons.calendar_month_rounded,
                    badge: bundle.holidays.length,
                  ),
                  (
                    label: 'Shifts',
                    icon: Icons.access_time_filled_rounded,
                    badge: bundle.shifts.length,
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Expanded(
                child: RefreshIndicator(
                  onRefresh: () async {
                    _reload();
                    await _future;
                  },
                  child: switch (_tabIndex) {
                    0 => _buildLatePolicyTab(context, bundle),
                    1 => _buildGeofenceTab(context),
                    2 => _buildCalendarTab(context, bundle),
                    _ => _buildShiftsTab(context, bundle),
                  },
                ),
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _buildLatePolicyTab(
    BuildContext context,
    _AttendanceTimeBundle bundle,
  ) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
      children: [
        // Day Cycle Card
        CeoGlassPanel(
          margin: const EdgeInsets.only(bottom: 14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Attendance Day Cycle',
                style: Theme.of(context)
                    .textTheme
                    .titleSmall
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton.icon(
                      onPressed: () async {
                        final parts = _dayStartTime.split(':');
                        final initH = int.tryParse(parts.first) ?? 5;
                        final initM =
                            parts.length > 1 ? (int.tryParse(parts[1]) ?? 0) : 0;
                        final picked = await showTimePicker(
                          context: context,
                          initialTime: TimeOfDay(hour: initH, minute: initM),
                        );
                        if (picked != null) {
                          setState(() {
                            _dayStartTime =
                                '${picked.hour.toString().padLeft(2, '0')}:${picked.minute.toString().padLeft(2, '0')}';
                          });
                        }
                      },
                      icon: const Icon(Icons.wb_twilight_rounded, size: 17),
                      label: Text('Day Starts: $_dayStartTime'),
                    ),
                  ),
                  const SizedBox(width: 10),
                  SizedBox(
                    width: 120,
                    child: TextField(
                      controller: _autoPunchOutCtrl,
                      keyboardType: TextInputType.number,
                      decoration: ceoFieldDecoration(
                        context,
                        label: 'Auto Out (Hr)',
                      ),
                    ),
                  ),
                ],
              ),
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('Require Punch-Out for Valid Day'),
                value: _requirePunchOut,
                onChanged: (v) => setState(() => _requirePunchOut = v),
              ),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: _saving ? null : () => _saveDayCycle(bundle),
                  icon: const Icon(Icons.save_rounded, size: 18),
                  label: Text(_saving ? 'Saving…' : 'Save Cycle Rules'),
                ),
              ),
            ],
          ),
        ),

        // Late Attendance Policies
        Row(
          children: [
            Expanded(
              child: Text(
                'Late Attendance Policies (${bundle.latePolicies.length})',
                style: Theme.of(context)
                    .textTheme
                    .titleSmall
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
            ),
            FilledButton.icon(
              onPressed: _saving ? null : () => _openLatePolicyEditor(bundle),
              icon: const Icon(Icons.add_rounded, size: 18),
              label: const Text('Add Policy'),
            ),
          ],
        ),
        const SizedBox(height: 10),
        if (bundle.latePolicies.isEmpty)
          const CeoGlassPanel(
            child: EmptyState(
              icon: Icons.schedule_outlined,
              title: 'No Late Policies',
              message:
                  'Configure grace minutes, monthly free lates, half-day, and LOP thresholds.',
            ),
          )
        else
          for (final lp in bundle.latePolicies) ...[
            Builder(builder: (context) {
              final active = (lp['status'] ?? 'Active').toString() == 'Active';
              final grace = (lp['graceTimeMinutes'] as num?)?.toInt() ?? 10;
              final allowed = (lp['allowedLateCount'] as num?)?.toInt() ?? 3;
              final halfAt =
                  (lp['halfDayThresholdCount'] as num?)?.toInt() ?? 4;
              final lopAt = (lp['lopThresholdCount'] as num?)?.toInt() ?? 6;
              return CeoGlassPanel(
                margin: const EdgeInsets.only(bottom: 10),
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            (lp['policyName'] ?? 'Late Policy').toString(),
                            style: const TextStyle(
                              fontWeight: FontWeight.w800,
                              fontSize: 14.5,
                            ),
                          ),
                        ),
                        Switch.adaptive(
                          value: active,
                          onChanged: _saving
                              ? null
                              : (v) {
                                  final id = lp['id'].toString();
                                  final next = bundle.latePolicies
                                      .map((item) => item['id'].toString() == id
                                          ? <String, dynamic>{
                                              ...item,
                                              'status':
                                                  v ? 'Active' : 'Inactive',
                                            }
                                          : item)
                                      .toList();
                                  _saveLatePolicies(next);
                                },
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: [
                        CeoStatusChip(label: 'Grace ${grace}m', tone: 'primary'),
                        CeoStatusChip(label: '$allowed Free Lates', tone: 'success'),
                        if (lp['halfDayRuleEnabled'] != false)
                          CeoStatusChip(
                            label: 'Half-Day @$halfAt',
                            tone: 'warning',
                          ),
                        if (lp['lopRuleEnabled'] != false)
                          CeoStatusChip(label: 'LOP @$lopAt', tone: 'danger'),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: _saving
                                ? null
                                : () =>
                                    _openLatePolicyEditor(bundle, existing: lp),
                            icon: const Icon(Icons.edit_outlined, size: 16),
                            label: const Text('Edit'),
                          ),
                        ),
                        const SizedBox(width: 8),
                        IconButton(
                          onPressed: _saving
                              ? null
                              : () async {
                                  final ok = await showAdaptiveConfirmDialog(
                                    context: context,
                                    title: 'Delete Late Policy?',
                                    message: 'Remove "${lp['policyName']}"?',
                                    confirmLabel: 'Delete',
                                    destructive: true,
                                  );
                                  if (!ok) return;
                                  final id = lp['id'].toString();
                                  await _saveLatePolicies(bundle.latePolicies
                                      .where((e) => e['id'].toString() != id)
                                      .toList());
                                },
                          icon: const Icon(
                            Icons.delete_outline_rounded,
                            color: AppTokens.danger,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              );
            }),
          ],
      ],
    );
  }

  Widget _buildGeofenceTab(BuildContext context) {
    final lat = double.tryParse(_latCtrl.text.trim()) ?? 13.149000;
    final lng = double.tryParse(_lngCtrl.text.trim()) ?? 80.231000;
    final center = LatLng(lat.clamp(-85.0, 85.0), lng.clamp(-180.0, 180.0));

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
      children: [
        CeoGlassPanel(
          margin: const EdgeInsets.only(bottom: 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text(
                  'Enable GPS Geofence Perimeter',
                  style: TextStyle(fontWeight: FontWeight.w800),
                ),
                value: _geoEnabled,
                onChanged: (v) => setState(() => _geoEnabled = v),
              ),
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('Strict Mode (Block Punches Outside Radius)'),
                value: _geoStrict,
                onChanged:
                    _geoEnabled ? (v) => setState(() => _geoStrict = v) : null,
              ),
              const SizedBox(height: 8),
              // Interactive Map Pin
              ClipRRect(
                borderRadius: BorderRadius.circular(14),
                child: SizedBox(
                  height: 210,
                  child: FlutterMap(
                    options: MapOptions(
                      initialCenter: center,
                      initialZoom: 16,
                      onTap: (_, point) {
                        setState(() {
                          _latCtrl.text = point.latitude.toStringAsFixed(6);
                          _lngCtrl.text = point.longitude.toStringAsFixed(6);
                          _mapLinkCtrl.text =
                              'https://www.google.com/maps?q=${_latCtrl.text},${_lngCtrl.text}';
                        });
                      },
                    ),
                    children: [
                      TileLayer(
                        urlTemplate:
                            'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                        userAgentPackageName: 'com.businz.hrms',
                      ),
                      CircleLayer(
                        circles: [
                          CircleMarker(
                            point: center,
                            radius: _radiusMeters.toDouble(),
                            useRadiusInMeter: true,
                            color: AppTokens.brandPrimary.withValues(alpha: 0.18),
                            borderColor: AppTokens.brandPrimary,
                            borderStrokeWidth: 2,
                          ),
                        ],
                      ),
                      MarkerLayer(
                        markers: [
                          Marker(
                            point: center,
                            width: 44,
                            height: 44,
                            child: const Icon(
                              Icons.location_pin,
                              size: 42,
                              color: AppTokens.danger,
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 6),
              Text(
                'Tap anywhere on the map to move the office pin.',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton.icon(
                      onPressed: _useCurrentGpsLocation,
                      icon: const Icon(Icons.my_location_rounded, size: 17),
                      label: const Text('Use My Location'),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _mapLinkCtrl,
                      decoration: ceoFieldDecoration(
                        context,
                        label: 'Google Maps Link',
                        hint: 'Paste share URL…',
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  FilledButton.tonal(
                    onPressed: _resolvingLink ? null : _resolveMapLink,
                    child: Text(_resolvingLink ? '…' : 'Extract'),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              TextField(
                controller: _officeNameCtrl,
                decoration: ceoFieldDecoration(context, label: 'Office Name'),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: _addressCtrl,
                decoration: ceoFieldDecoration(context, label: 'Office Address'),
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _latCtrl,
                      keyboardType: const TextInputType.numberWithOptions(
                        decimal: true,
                        signed: true,
                      ),
                      onChanged: (_) => setState(() {}),
                      decoration: ceoFieldDecoration(context, label: 'Latitude'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: TextField(
                      controller: _lngCtrl,
                      keyboardType: const TextInputType.numberWithOptions(
                        decimal: true,
                        signed: true,
                      ),
                      onChanged: (_) => setState(() {}),
                      decoration:
                          ceoFieldDecoration(context, label: 'Longitude'),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              DropdownButtonFormField<int>(
                initialValue: _radiusMeters,
                decoration:
                    ceoFieldDecoration(context, label: 'Geofence Radius'),
                items: const [30, 50, 100, 150, 200, 250, 300, 500, 1000, 2000]
                    .map((r) => DropdownMenuItem(value: r, child: Text('${r}m')))
                    .toList(),
                onChanged: (v) {
                  if (v != null) setState(() => _radiusMeters = v);
                },
              ),
              const SizedBox(height: 16),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: _saving ? null : _saveGeofence,
                  icon: const Icon(Icons.save_rounded),
                  label: Text(_saving ? 'Saving…' : 'Save Geofence Perimeter'),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildCalendarTab(
    BuildContext context,
    _AttendanceTimeBundle bundle,
  ) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
      children: [
        CeoGlassPanel(
          margin: const EdgeInsets.only(bottom: 14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Primary Weekly Off Days',
                style: Theme.of(context)
                    .textTheme
                    .titleSmall
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 6),
              Text(
                'Selected days are marked as Weekly Off across attendance and payroll.',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 6,
                children: _allWeekDays.map((day) {
                  final isOff = _offDays.contains(day);
                  return FilterChip(
                    label: Text(day.substring(0, 3)),
                    selected: isOff,
                    onSelected: (v) {
                      setState(() {
                        if (v) {
                          _offDays.add(day);
                        } else if (_offDays.length > 1) {
                          _offDays.remove(day);
                        }
                      });
                    },
                  );
                }).toList(),
              ),
              const SizedBox(height: 12),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: _saving ? null : () => _saveWeeklyOffs(bundle),
                  icon: const Icon(Icons.save_rounded, size: 18),
                  label: Text(_saving ? 'Saving…' : 'Save Weekly Off Rules'),
                ),
              ),
            ],
          ),
        ),
        Row(
          children: [
            Expanded(
              child: Text(
                'Company Holidays (${bundle.holidays.length})',
                style: Theme.of(context)
                    .textTheme
                    .titleSmall
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
            ),
            FilledButton.icon(
              onPressed: _saving ? null : () => _openHolidayEditor(bundle),
              icon: const Icon(Icons.add_rounded, size: 18),
              label: const Text('Add Holiday'),
            ),
          ],
        ),
        const SizedBox(height: 10),
        if (bundle.holidays.isEmpty)
          const CeoGlassPanel(
            child: EmptyState(
              icon: Icons.beach_access_outlined,
              title: 'No Holidays Configured',
              message: 'Declare public or company-wide holidays here.',
            ),
          )
        else
          for (final h in bundle.holidays)
            CeoGlassPanel(
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.all(14),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          (h['name'] ?? 'Holiday').toString(),
                          style: const TextStyle(
                            fontWeight: FontWeight.w700,
                            fontSize: 14.5,
                          ),
                        ),
                        const SizedBox(height: 3),
                        Text(
                          '${h['date'] ?? '—'} · ${h['type'] ?? 'Festival'} · ${h['applicableLocation'] ?? 'All Sites'}',
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    onPressed: _saving
                        ? null
                        : () => _openHolidayEditor(bundle, existing: h),
                    icon: const Icon(Icons.edit_outlined, size: 19),
                  ),
                  IconButton(
                    onPressed:
                        _saving ? null : () => _deleteHoliday(bundle, h),
                    icon: const Icon(
                      Icons.delete_outline_rounded,
                      size: 19,
                      color: AppTokens.danger,
                    ),
                  ),
                ],
              ),
            ),
      ],
    );
  }

  Widget _buildShiftsTab(
    BuildContext context,
    _AttendanceTimeBundle bundle,
  ) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                'Company Shifts (${bundle.shifts.length})',
                style: Theme.of(context)
                    .textTheme
                    .titleSmall
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
            ),
            FilledButton.tonalIcon(
              onPressed: () =>
                  GoRouter.maybeOf(context)?.push('/module/shifts'),
              icon: const Icon(Icons.open_in_new_rounded, size: 16),
              label: const Text('Full Shift Manager'),
            ),
          ],
        ),
        const SizedBox(height: 10),
        if (bundle.shifts.isEmpty)
          const CeoGlassPanel(
            child: EmptyState(
              icon: Icons.access_time_rounded,
              title: 'No Shifts Configured',
              message:
                  'Open Full Shift Manager to create shifts and assign employees.',
            ),
          )
        else
          for (final sh in bundle.shifts)
            CeoGlassPanel(
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.all(14),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          (sh['shift_name'] ?? sh['name'] ?? 'Shift').toString(),
                          style: const TextStyle(
                            fontWeight: FontWeight.w800,
                            fontSize: 14.5,
                          ),
                        ),
                        const SizedBox(height: 3),
                        Text(
                          '${sh['start_time'] ?? '09:00'} – ${sh['end_time'] ?? '18:00'} · Grace ${sh['grace_period_mins'] ?? 15}m · Break ${sh['break_duration_mins'] ?? 45}m',
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    onPressed: _saving
                        ? null
                        : () async {
                            final id = (sh['id'] ?? '').toString();
                            if (id.isEmpty) return;
                            final ok = await showAdaptiveConfirmDialog(
                              context: context,
                              title: 'Delete Shift?',
                              message:
                                  'Delete "${sh['shift_name'] ?? 'Shift'}"?',
                              confirmLabel: 'Delete',
                              destructive: true,
                            );
                            if (!ok) return;
                            setState(() => _saving = true);
                            try {
                              await ref
                                  .read(hrmsRepositoryProvider)
                                  .deleteShift(id);
                              if (context.mounted) {
                                showCeoToast(context, 'Shift deleted.');
                                _reload();
                              }
                            } catch (e) {
                              if (context.mounted) {
                                showCeoToast(context, e.toString(),
                                    isError: true);
                              }
                            } finally {
                              if (mounted) setState(() => _saving = false);
                            }
                          },
                    icon: const Icon(
                      Icons.delete_outline_rounded,
                      color: AppTokens.danger,
                      size: 20,
                    ),
                  ),
                ],
              ),
            ),
        const SizedBox(height: 8),
        OutlinedButton.icon(
          onPressed: () =>
              GoRouter.maybeOf(context)?.push('/module/ceo_ot_management'),
          icon: const Icon(Icons.more_time_rounded, size: 18),
          label: const Text('Open Overtime (OT) Management'),
        ),
      ],
    );
  }
}

class _AttendanceTimeBundle {
  const _AttendanceTimeBundle({
    required this.attendanceConfig,
    required this.geofenceConfig,
    required this.latePolicies,
    required this.holidays,
    required this.weeklySchedules,
    required this.shifts,
    required this.departments,
  });

  final Map<String, dynamic> attendanceConfig;
  final Map<String, dynamic> geofenceConfig;
  final List<Map<String, dynamic>> latePolicies;
  final List<Map<String, dynamic>> holidays;
  final List<Map<String, dynamic>> weeklySchedules;
  final List<Map<String, dynamic>> shifts;
  final List<String> departments;
}

class _LatePolicySheet extends StatefulWidget {
  const _LatePolicySheet({
    required this.departments,
    required this.actorName,
    this.existing,
  });

  final List<String> departments;
  final String actorName;
  final Map<String, dynamic>? existing;

  @override
  State<_LatePolicySheet> createState() => _LatePolicySheetState();
}

class _LatePolicySheetState extends State<_LatePolicySheet> {
  late final TextEditingController _nameCtrl;
  late final TextEditingController _graceCtrl;
  late final TextEditingController _freeLatesCtrl;
  late final TextEditingController _halfAtCtrl;
  late final TextEditingController _lopAtCtrl;
  late bool _warnEnabled;
  late bool _halfEnabled;
  late bool _lopEnabled;

  @override
  void initState() {
    super.initState();
    final ex = widget.existing;
    _nameCtrl = TextEditingController(
      text: (ex?['policyName'] ?? 'Standard Late Attendance Policy').toString(),
    );
    _graceCtrl = TextEditingController(
      text: '${(ex?['graceTimeMinutes'] as num?)?.toInt() ?? 10}',
    );
    _freeLatesCtrl = TextEditingController(
      text: '${(ex?['allowedLateCount'] as num?)?.toInt() ?? 3}',
    );
    _halfAtCtrl = TextEditingController(
      text: '${(ex?['halfDayThresholdCount'] as num?)?.toInt() ?? 4}',
    );
    _lopAtCtrl = TextEditingController(
      text: '${(ex?['lopThresholdCount'] as num?)?.toInt() ?? 6}',
    );
    _warnEnabled = ex?['warningSystemEnabled'] != false;
    _halfEnabled = ex?['halfDayRuleEnabled'] != false;
    _lopEnabled = ex?['lopRuleEnabled'] != false;
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _graceCtrl.dispose();
    _freeLatesCtrl.dispose();
    _halfAtCtrl.dispose();
    _lopAtCtrl.dispose();
    super.dispose();
  }

  void _submit() {
    final name = _nameCtrl.text.trim();
    if (name.isEmpty) return;
    final nowIso = DateTime.now().toUtc().toIso8601String();
    final payload = <String, dynamic>{
      ...?widget.existing,
      'id': (widget.existing?['id'] ??
              'AP-${DateTime.now().millisecondsSinceEpoch}')
          .toString(),
      'policyName': name,
      'applicableEmployees': widget.existing?['applicableEmployees'] ?? 'ALL',
      'applicableShifts': widget.existing?['applicableShifts'] ?? 'ALL',
      'applicableDepartments':
          widget.existing?['applicableDepartments'] ?? 'ALL',
      'applicableDesignations':
          widget.existing?['applicableDesignations'] ?? 'ALL',
      'graceTimeMinutes': int.tryParse(_graceCtrl.text.trim()) ?? 10,
      'allowedLateCount': int.tryParse(_freeLatesCtrl.text.trim()) ?? 3,
      'warningSystemEnabled': _warnEnabled,
      'halfDayRuleEnabled': _halfEnabled,
      'halfDayTriggerEnabled': _halfEnabled,
      'halfDayThresholdCount': int.tryParse(_halfAtCtrl.text.trim()) ?? 4,
      'lopRuleEnabled': _lopEnabled,
      'lopTriggerEnabled': _lopEnabled,
      'lopThresholdCount': int.tryParse(_lopAtCtrl.text.trim()) ?? 6,
      'status': (widget.existing?['status'] ?? 'Active').toString(),
      'version': ((widget.existing?['version'] as num?)?.toInt() ?? 0) + 1,
      'createdAt': (widget.existing?['createdAt'] ?? nowIso).toString(),
      'createdBy': (widget.existing?['createdBy'] ?? widget.actorName).toString(),
      'updatedAt': nowIso,
      'updatedBy': widget.actorName,
    };
    Navigator.pop(context, payload);
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        12,
        20,
        MediaQuery.viewInsetsOf(context).bottom + 24,
      ),
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              widget.existing == null ? 'Add Late Policy' : 'Edit Late Policy',
              style: Theme.of(context)
                  .textTheme
                  .titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 14),
            TextField(
              controller: _nameCtrl,
              decoration: ceoFieldDecoration(context, label: 'Policy Name'),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _graceCtrl,
                    keyboardType: TextInputType.number,
                    decoration:
                        ceoFieldDecoration(context, label: 'Grace Time (Min)'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: TextField(
                    controller: _freeLatesCtrl,
                    keyboardType: TextInputType.number,
                    decoration: ceoFieldDecoration(
                      context,
                      label: 'Free Lates / Mo',
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Warning Alerts Enabled'),
              value: _warnEnabled,
              onChanged: (v) => setState(() => _warnEnabled = v),
            ),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Half-Day Deduction Rule'),
              value: _halfEnabled,
              onChanged: (v) => setState(() => _halfEnabled = v),
            ),
            if (_halfEnabled)
              TextField(
                controller: _halfAtCtrl,
                keyboardType: TextInputType.number,
                decoration: ceoFieldDecoration(
                  context,
                  label: 'Half-Day Threshold (Late Count)',
                ),
              ),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Full-Day LOP Rule'),
              value: _lopEnabled,
              onChanged: (v) => setState(() => _lopEnabled = v),
            ),
            if (_lopEnabled)
              TextField(
                controller: _lopAtCtrl,
                keyboardType: TextInputType.number,
                decoration: ceoFieldDecoration(
                  context,
                  label: 'LOP Threshold (Late Count)',
                ),
              ),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: _submit,
              icon: const Icon(Icons.save_rounded),
              label: const Text('Save Late Policy'),
            ),
          ],
        ),
      ),
    );
  }
}

class _HolidayEditorSheet extends StatefulWidget {
  const _HolidayEditorSheet({this.existing});
  final Map<String, dynamic>? existing;

  @override
  State<_HolidayEditorSheet> createState() => _HolidayEditorSheetState();
}

class _HolidayEditorSheetState extends State<_HolidayEditorSheet> {
  static const _types = [
    'Festival',
    'Mandatory',
    'Company Wide',
    'Local Holiday',
    'Optional',
    'Special Leave',
  ];

  late final TextEditingController _nameCtrl;
  late final TextEditingController _locCtrl;
  late final TextEditingController _descCtrl;
  late DateTime _date;
  late String _type;

  @override
  void initState() {
    super.initState();
    final ex = widget.existing;
    _nameCtrl = TextEditingController(text: (ex?['name'] ?? '').toString());
    _locCtrl = TextEditingController(
      text: (ex?['applicableLocation'] ?? 'All Sites & HQ').toString(),
    );
    _descCtrl =
        TextEditingController(text: (ex?['description'] ?? '').toString());
    _date = DateTime.tryParse((ex?['date'] ?? '').toString()) ?? DateTime.now();
    final rawType = (ex?['type'] ?? 'Festival').toString();
    _type = _types.contains(rawType) ? rawType : 'Festival';
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _locCtrl.dispose();
    _descCtrl.dispose();
    super.dispose();
  }

  void _submit() {
    final name = _nameCtrl.text.trim();
    if (name.isEmpty) return;
    Navigator.pop(context, <String, dynamic>{
      ...?widget.existing,
      'id': (widget.existing?['id'] ??
              'hp-${DateTime.now().millisecondsSinceEpoch}')
          .toString(),
      'name': name,
      'date': DateFormat('yyyy-MM-dd').format(_date),
      'daysCount': 1,
      'type': _type,
      'applicableLocation': _locCtrl.text.trim().isEmpty
          ? 'All Sites & HQ'
          : _locCtrl.text.trim(),
      'description': _descCtrl.text.trim(),
    });
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        12,
        20,
        MediaQuery.viewInsetsOf(context).bottom + 24,
      ),
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              widget.existing == null ? 'Declare Holiday' : 'Edit Holiday',
              style: Theme.of(context)
                  .textTheme
                  .titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 14),
            TextField(
              controller: _nameCtrl,
              decoration: ceoFieldDecoration(context, label: 'Holiday Name'),
            ),
            const SizedBox(height: 10),
            OutlinedButton.icon(
              onPressed: () async {
                final picked = await showDatePicker(
                  context: context,
                  initialDate: _date,
                  firstDate: DateTime(2024),
                  lastDate: DateTime(2030),
                );
                if (picked != null) setState(() => _date = picked);
              },
              icon: const Icon(Icons.calendar_today_rounded, size: 16),
              label: Text('Date: ${DateFormat('dd MMM yyyy').format(_date)}'),
            ),
            const SizedBox(height: 10),
            DropdownButtonFormField<String>(
              initialValue: _type,
              decoration: ceoFieldDecoration(context, label: 'Holiday Type'),
              items: _types
                  .map((t) => DropdownMenuItem(value: t, child: Text(t)))
                  .toList(),
              onChanged: (v) {
                if (v != null) setState(() => _type = v);
              },
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _locCtrl,
              decoration:
                  ceoFieldDecoration(context, label: 'Applicable Location'),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _descCtrl,
              decoration:
                  ceoFieldDecoration(context, label: 'Description (Optional)'),
            ),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: _submit,
              icon: const Icon(Icons.save_rounded),
              label: const Text('Save Holiday'),
            ),
          ],
        ),
      ),
    );
  }
}
