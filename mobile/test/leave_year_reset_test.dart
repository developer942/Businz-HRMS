import 'dart:convert';

import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/utils/overtime_calculator.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _LeaveTestStore implements SecureSessionStore {
  final Map<String, String> _vals = {};
  @override
  Future<String?> readAccessToken() async => 'test-token';
  @override
  Future<String?> readRefreshToken() async => 'test-refresh';
  @override
  Future<Map<String, dynamic>?> readUser() async => const {
        'id': 'emp-uuid-10',
        'employeeId': 'VRM-010',
        'name': 'Arun Kumar',
        'role': 'Employee',
        'companyId': 'company-a',
      };
  @override
  Future<String?> readProtectedValue(String key) async => _vals[key];
  @override
  Future<void> writeProtectedValue(String key, String value) async {
    _vals[key] = value;
  }
  @override
  Future<void> deleteProtectedValue(String key) async => _vals.remove(key);
  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {}
  @override
  Future<void> clear() async {}
}

void main() {
  test('Mobile leave balance gateway fallback excludes prior-year Approved & Rejected leaves from current year policy', () async {
    final currentYear = OvertimeCalculator.istNow().year;
    final prevYear = currentYear - 1;

    final api = ApiClient(
      sessionStore: _LeaveTestStore(),
      httpClient: MockClient((req) async {
        final path = req.url.path;
        if (path.contains('/data-gateway/proxy')) {
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          final gwPath = (body['path'] ?? '').toString();
          if (gwPath.contains('master_leave_policies_data')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': [
                  {
                    'setting_key': 'master_leave_policies_data',
                    'setting_val': [
                      {
                        'id': 'LP-1',
                        'policyName': 'Casual Leave Policy',
                        'status': 'Active',
                        'effectiveDate': '$prevYear-01-01',
                        'allowCarryForward': false,
                        'leaveTypes': [
                          {
                            'id': 'lt-1',
                            'name': 'Casual Leave (CL)',
                            'isPaid': true,
                            'quotaPerYear': 6,
                          },
                        ],
                      },
                    ],
                  },
                ],
              }),
              200,
            );
          }
          return http.Response(jsonEncode({'success': true, 'data': []}), 200);
        }
        if (path.endsWith('/leaves')) {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': [
                {
                  'id': 'prev-1',
                  'employeeId': 'VRM-010',
                  'leaveType': 'Casual Leave (CL)',
                  'startDate': '$prevYear-10-12',
                  'endDate': '$prevYear-10-14',
                  'daysCount': 3,
                  'status': 'Approved',
                },
                {
                  'id': 'prev-2',
                  'employeeId': 'VRM-010',
                  'leaveType': 'Casual Leave (CL)',
                  'startDate': '$prevYear-11-18',
                  'endDate': '$prevYear-11-19',
                  'daysCount': 2,
                  'status': 'Rejected',
                },
                {
                  'id': 'cur-1',
                  'employeeId': 'VRM-010',
                  'leaveType': 'Casual Leave (CL)',
                  'startDate': '$currentYear-01-05',
                  'endDate': '$currentYear-01-05',
                  'daysCount': 1,
                  'status': 'Pending',
                },
              ],
            }),
            200,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': []}), 200);
      }),
    );

    final repo = HrmsRepository(api);
    final bal = await repo.computeWebLeaveBalancesFromGateway('VRM-010');

    expect(bal['year'], currentYear);
    expect(bal['totalAnnualQuota'], 6.0);
    expect(bal['totalPaidUsed'], 0.0);
    expect(bal['totalPaidRemaining'], 6.0);
    expect(bal['totalPaidPending'], 1.0);
    expect(bal['rejectedLeaveAbsentDays'], 0.0);
  });
}
