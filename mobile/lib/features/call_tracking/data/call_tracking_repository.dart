import '../../../core/network/api_client.dart';
import 'call_tracking_models.dart';

class CallTrackingRepository {
  const CallTrackingRepository(this._api);

  final ApiClient _api;

  Map<String, dynamic> _dataMap(Map<String, dynamic> res) {
    final data = res['data'];
    return data is Map ? Map<String, dynamic>.from(data) : res;
  }

  Future<CallConsentStatusModel> getConsentStatus() async {
    final res = await _api.get('/call-tracking/consent');
    return CallConsentStatusModel.fromJson(_dataMap(res));
  }

  Future<({String id, DateTime acceptedAt, String consentVersion})> acceptConsent({
    String consentVersion = '1.0',
    String? deviceIdentifier,
  }) async {
    final res = await _api.post(
      '/call-tracking/consent/accept',
      body: <String, dynamic>{
        'consentVersion': consentVersion,
        if (deviceIdentifier != null && deviceIdentifier.isNotEmpty)
          'deviceIdentifier': deviceIdentifier,
      },
    );
    final data = _dataMap(res);
    return (
      id: (data['id'] ?? '').toString(),
      acceptedAt: DateTime.tryParse('${data['acceptedAt'] ?? ''}') ??
          DateTime.now().toUtc(),
      consentVersion: (data['consentVersion'] ?? consentVersion).toString(),
    );
  }

  Future<void> withdrawConsent({String? reason}) async {
    await _api.post(
      '/call-tracking/consent/withdraw',
      body: <String, dynamic>{
        if (reason != null && reason.trim().isNotEmpty) 'reason': reason.trim(),
      },
    );
  }

  Future<CallDeviceRecordModel> registerDevice({
    required String deviceIdentifier,
    required String phoneModel,
    required String androidVersion,
    required String appVersion,
    required String selectedOfficeSim,
    required int selectedSimSlot,
    required String selectedSimLabel,
  }) async {
    final res = await _api.post(
      '/call-tracking/devices/register',
      body: <String, dynamic>{
        'deviceIdentifier': deviceIdentifier,
        'phoneModel': phoneModel,
        'androidVersion': androidVersion,
        'appVersion': appVersion,
        'selectedOfficeSim': selectedOfficeSim,
        'selectedSimSlot': selectedSimSlot,
        'selectedSimLabel': selectedSimLabel,
      },
    );
    return CallDeviceRecordModel.fromJson(_dataMap(res));
  }

  Future<CallTodaySummaryModel> getTodaySummary({
    required String istDate,
    String? employeeId,
  }) async {
    final res = await _api.get(
      '/call-tracking/summary',
      query: <String, dynamic>{
        'dateFrom': istDate,
        'dateTo': istDate,
        if (employeeId != null && employeeId.trim().isNotEmpty)
          'employeeId': employeeId.trim(),
      },
    );
    return CallTodaySummaryModel.fromJson(_dataMap(res));
  }

  Future<List<CallLogEntryModel>> listMyCalls({
    required String dateFrom,
    required String dateTo,
    String? employeeId,
    String? callType,
    String? search,
    int page = 1,
    int pageSize = 40,
  }) async {
    final res = await _api.get(
      '/call-tracking/calls',
      query: <String, dynamic>{
        'dateFrom': dateFrom,
        'dateTo': dateTo,
        'page': page,
        'pageSize': pageSize,
        if (employeeId != null && employeeId.trim().isNotEmpty)
          'employeeId': employeeId.trim(),
        if (callType != null && callType.isNotEmpty && callType != 'all')
          'callType': callType,
        if (search != null && search.trim().isNotEmpty)
          'search': search.trim(),
      },
    );
    final raw = res['data'];
    if (raw is! List) return const <CallLogEntryModel>[];
    return raw
        .whereType<Map>()
        .map((e) => CallLogEntryModel.fromJson(Map<String, dynamic>.from(e)))
        .toList(growable: false);
  }

  Future<void> addCallNote({
    required String callId,
    String note = '',
    String? callResult,
    String? followUpDate,
  }) async {
    await _api.post(
      '/call-tracking/calls/$callId/notes',
      body: <String, dynamic>{
        'note': note.trim(),
        if (callResult != null && callResult.isNotEmpty)
          'callResult': callResult,
        if (followUpDate != null && followUpDate.trim().isNotEmpty)
          'followUpDate': followUpDate.trim(),
      },
    );
  }
}
