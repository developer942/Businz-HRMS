import 'dart:convert';

import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/utils/holiday_matcher.dart';
import 'package:businz_hrms_mobile/features/attendance_log/presentation/attendance_log_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _MemStore implements SecureSessionStore {
  String? _tok = 'test-token';
  final Map<String, String> _values = {};
  @override
  Future<String?> readAccessToken() async => _tok;
  @override
  Future<String?> readRefreshToken() async => 'test-refresh';
  @override
  Future<Map<String, dynamic>?> readUser() async => const {
        'id': 'emp-uuid-1',
        'employeeId': 'VRM-046',
        'name': 'Kalaiselvi R',
        'role': 'Employee',
        'companyId': 'company-a',
      };
  @override
  Future<String?> readProtectedValue(String key) async => _values[key];
  @override
  Future<void> writeProtectedValue(String key, String value) async {
    _values[key] = value;
  }
  @override
  Future<void> deleteProtectedValue(String key) async {
    _values.remove(key);
  }
  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {
    _tok = accessToken;
  }
  @override
  Future<void> clear() async => _tok = null;
}

void main() {
  group('Batch 1 — Holiday location matching (Jan 1 Happy New Year / All Sites & HQ)', () {
    const liveJan1Holiday = <String, dynamic>{
      'id': 'hp-1798865877826',
      'date': '2027-01-01',
      'name': 'Happy New Year',
      'type': 'Local Holiday',
      'daysCount': 1,
      'description': '',
      'applicableLocation': 'All Sites & HQ',
    };

    test('holidayAppliesToLocation recognizes All Sites & HQ, All Sites & Corporate, and Company Wide', () {
      for (final loc in const [
        'All Sites & HQ',
        'All Sites & Corporate',
        'Company Wide (All Sites)',
        'All Sites',
        'All Locations',
        'All Branches',
        'All',
        '',
      ]) {
        expect(
          holidayAppliesToLocation(
            {'applicableLocation': loc, 'date': '2027-01-01'},
            'CHENNAI',
          ),
          isTrue,
          reason: 'Expected "$loc" to apply to CHENNAI branch',
        );
      }

      expect(
        holidayAppliesToLocation(
          {'applicableLocation': 'Mumbai Plant', 'date': '2027-01-01'},
          'CHENNAI',
        ),
        isFalse,
      );
    });

    test('Attendance Log single-employee merge shows Jan 1 as Holiday (NOT Absent) for CHENNAI employee', () {
      final merged = mergeAttendanceWithCalendarDays(
        monthRecords: const [
          {
            'id': 'att-jan2',
            'date': '2027-01-02',
            'status': 'Present',
            'checkIn': '09:10:00',
            'employeeId': 'VRM-046',
          },
        ],
        year: 2027,
        month: 1,
        holidays: const [liveJan1Holiday],
        weeklySchedules: const [],
        isManagement: false,
        employeeId: 'VRM-046',
        employeeName: 'Kalaiselvi R',
        employeeLocation: 'CHENNAI',
        joiningDateIso: '2026-11-30',
        includeAbsentDays: true,
        todayOverride: DateTime(2027, 1, 2, 12, 0),
      );

      final jan1 = merged.where((r) => r['date'] == '2027-01-01').toList();
      expect(jan1, hasLength(1));
      expect(jan1.first['status'], 'Holiday');
      expect(jan1.first['calendarType'], 'holiday');
      expect(jan1.first['holidayName'], 'Happy New Year');
      expect(merged.where((r) => r['status'] == 'Absent'), isEmpty);
    });

    test('synthesizeTeamAbsentEntries does NOT mark CHENNAI staff Absent on Jan 1 (All Sites & HQ)', () {
      final absents = synthesizeTeamAbsentEntries(
        employeesByKey: const {
          'vrm-046': {
            'id': 'u-46',
            'employeeId': 'VRM-046',
            'name': 'Kalaiselvi R',
            'status': 'Active',
            'workLocation': 'CHENNAI',
            'joiningDate': '2026-11-30',
          },
          'vrm-012': {
            'id': 'u-12',
            'employeeId': 'VRM-012',
            'name': 'Arun Kumar',
            'status': 'Active',
            'workLocation': 'CHENNAI',
            'joiningDate': '2025-05-01',
          },
        },
        monthRecords: const [
          {'date': '2027-01-02', 'employeeId': 'VRM-046', 'status': 'Present'},
          {'date': '2027-01-02', 'employeeId': 'VRM-012', 'status': 'Present'},
        ],
        year: 2027,
        month: 1,
        holidays: const [liveJan1Holiday],
        weeklySchedules: const [],
        leaves: const [],
        todayOverride: DateTime(2027, 1, 2, 12, 0),
      );

      expect(absents, isEmpty);
    });

    test('HrmsRepository.holidays() refreshes immediately on forceRefresh/invalidateCache and clears on empty list', () async {
      var serverHolidays = <Map<String, dynamic>>[];
      var gatewayCalls = 0;

      final api = ApiClient(
        sessionStore: _MemStore(),
        httpClient: MockClient((req) async {
          if (req.url.path.contains('/data-gateway/proxy')) {
            final body = jsonDecode(req.body) as Map<String, dynamic>;
            final gwPath = (body['path'] ?? '').toString();
            if (gwPath.contains('holiday_policies_data')) {
              gatewayCalls++;
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': [
                    {
                      'setting_key': 'holiday_policies_data',
                      'setting_val': serverHolidays,
                    },
                  ],
                }),
                200,
              );
            }
          }
          return http.Response(jsonEncode({'success': true, 'data': []}), 200);
        }),
      );

      final repo = HrmsRepository(api);

      // 1. Initially empty
      expect(await repo.holidays(), isEmpty);
      expect(gatewayCalls, 1);

      // 2. Admin adds Jan 1 holiday on Web -> forceRefresh immediately sees it!
      serverHolidays = [liveJan1Holiday];
      final refreshed = await repo.holidays(forceRefresh: true);
      expect(refreshed, hasLength(1));
      expect(refreshed.first['name'], 'Happy New Year');
      expect(gatewayCalls, 2);

      // 3. Admin deletes all holidays on Web -> invalidateCache + holidays() clears stale list to []!
      serverHolidays = [];
      repo.invalidateCache();
      final afterDelete = await repo.holidays();
      expect(afterDelete, isEmpty);
      expect(gatewayCalls, 3);
    });

    test('HrmsRepository.shiftStatus(forceRefresh: true) bypasses short cache for pre-punch accuracy', () async {
      var calls = 0;
      final api = ApiClient(
        sessionStore: _MemStore(),
        httpClient: MockClient((req) async {
          if (req.url.path.endsWith('/attendance/shift-status')) {
            calls++;
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {'canCheckIn': calls == 1, 'canCheckOut': calls > 1},
              }),
              200,
            );
          }
          return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
        }),
      );

      final repo = HrmsRepository(api);
      final first = await repo.shiftStatus('VRM-046');
      expect((first['data'] as Map)['canCheckIn'], isTrue);
      expect(calls, 1);

      // Cached within 10s
      await repo.shiftStatus('VRM-046');
      expect(calls, 1);

      // Forced pre-punch check always hits server fresh
      final fresh = await repo.shiftStatus('VRM-046', forceRefresh: true);
      expect((fresh['data'] as Map)['canCheckOut'], isTrue);
      expect(calls, 2);
    });
  });
}
