class SimOption {
  const SimOption({
    required this.slot,
    required this.simSlotLabel,
    required this.carrierName,
    required this.displayName,
    required this.subscriptionId,
    required this.iccId,
  });

  final int slot;
  final String simSlotLabel;
  final String carrierName;
  final String displayName;
  final String subscriptionId;
  final String iccId;

  String get officeSimValue =>
      carrierName.isNotEmpty ? '$simSlotLabel · $carrierName' : simSlotLabel;

  factory SimOption.fromMap(Map<dynamic, dynamic> map) {
    final slot = int.tryParse('${map['slot'] ?? 0}') ?? 0;
    final label = (map['simSlotLabel'] ?? 'SIM $slot').toString().trim();
    final carrier = (map['carrierName'] ?? '').toString().trim();
    final display = (map['displayName'] ?? label).toString().trim();
    return SimOption(
      slot: slot,
      simSlotLabel: label.isEmpty ? 'SIM $slot' : label,
      carrierName: carrier,
      displayName: display.isEmpty ? label : display,
      subscriptionId: (map['subscriptionId'] ?? '').toString().trim(),
      iccId: (map['iccId'] ?? '').toString().trim(),
    );
  }
}

class CallTrackingDeviceInfo {
  const CallTrackingDeviceInfo({
    required this.deviceIdentifier,
    required this.phoneModel,
    required this.androidVersion,
    required this.manufacturer,
  });

  final String deviceIdentifier;
  final String phoneModel;
  final String androidVersion;
  final String manufacturer;

  factory CallTrackingDeviceInfo.fromMap(Map<dynamic, dynamic> map) {
    return CallTrackingDeviceInfo(
      deviceIdentifier: (map['deviceIdentifier'] ?? '').toString().trim(),
      phoneModel: (map['phoneModel'] ?? 'Android Phone').toString().trim(),
      androidVersion: (map['androidVersion'] ?? 'Android').toString().trim(),
      manufacturer: (map['manufacturer'] ?? '').toString().trim(),
    );
  }
}

class CallTrackingLocalStatus {
  const CallTrackingLocalStatus({
    this.trackingActive = false,
    this.companyId = '',
    this.employeeId = '',
    this.deviceId = '',
    this.deviceIdentifier = '',
    this.selectedOfficeSim = '',
    this.selectedSimSlot = 0,
    this.selectedSimLabel = '',
    this.consentAcceptedAtMs = 0,
    this.lastSyncAtMs = 0,
    this.lastSyncError,
    this.pendingCount = 0,
    this.hasPermissions = false,
  });

  final bool trackingActive;
  final String companyId;
  final String employeeId;
  final String deviceId;
  final String deviceIdentifier;
  final String selectedOfficeSim;
  final int selectedSimSlot;
  final String selectedSimLabel;
  final int consentAcceptedAtMs;
  final int lastSyncAtMs;
  final String? lastSyncError;
  final int pendingCount;
  final bool hasPermissions;

  factory CallTrackingLocalStatus.fromMap(Map<dynamic, dynamic> map) {
    return CallTrackingLocalStatus(
      trackingActive: map['trackingActive'] == true,
      companyId: (map['companyId'] ?? '').toString().trim(),
      employeeId: (map['employeeId'] ?? '').toString().trim(),
      deviceId: (map['deviceId'] ?? '').toString().trim(),
      deviceIdentifier: (map['deviceIdentifier'] ?? '').toString().trim(),
      selectedOfficeSim: (map['selectedOfficeSim'] ?? '').toString().trim(),
      selectedSimSlot: int.tryParse('${map['selectedSimSlot'] ?? 0}') ?? 0,
      selectedSimLabel: (map['selectedSimLabel'] ?? '').toString().trim(),
      consentAcceptedAtMs: int.tryParse('${map['consentAcceptedAtMs'] ?? 0}') ?? 0,
      lastSyncAtMs: int.tryParse('${map['lastSyncAtMs'] ?? 0}') ?? 0,
      lastSyncError: map['lastSyncError']?.toString().trim().isEmpty == true
          ? null
          : map['lastSyncError']?.toString(),
      pendingCount: int.tryParse('${map['pendingCount'] ?? 0}') ?? 0,
      hasPermissions: map['hasPermissions'] == true,
    );
  }
}

class CallSyncResult {
  const CallSyncResult({
    required this.success,
    required this.uploadedCount,
    required this.pendingCount,
    required this.skippedUnidentifiedSim,
    required this.skippedOtherSim,
    required this.lastSyncAtMs,
    this.error,
    this.stoppedByServer = false,
  });

  final bool success;
  final int uploadedCount;
  final int pendingCount;
  final int skippedUnidentifiedSim;
  final int skippedOtherSim;
  final int lastSyncAtMs;
  final String? error;
  final bool stoppedByServer;

  factory CallSyncResult.fromMap(Map<dynamic, dynamic> map) {
    return CallSyncResult(
      success: map['success'] == true,
      uploadedCount: int.tryParse('${map['uploadedCount'] ?? 0}') ?? 0,
      pendingCount: int.tryParse('${map['pendingCount'] ?? 0}') ?? 0,
      skippedUnidentifiedSim:
          int.tryParse('${map['skippedUnidentifiedSim'] ?? 0}') ?? 0,
      skippedOtherSim: int.tryParse('${map['skippedOtherSim'] ?? 0}') ?? 0,
      lastSyncAtMs: int.tryParse('${map['lastSyncAtMs'] ?? 0}') ?? 0,
      error: map['error']?.toString().trim().isEmpty == true
          ? null
          : map['error']?.toString(),
      stoppedByServer: map['stoppedByServer'] == true,
    );
  }
}

class CallDeviceRecordModel {
  const CallDeviceRecordModel({
    required this.id,
    required this.deviceIdentifier,
    required this.phoneModel,
    required this.selectedOfficeSim,
    required this.selectedSimSlot,
    required this.selectedSimLabel,
    required this.lastSyncAt,
    required this.isActive,
    this.createdAt,
  });

  final String id;
  final String deviceIdentifier;
  final String phoneModel;
  final String? selectedOfficeSim;
  final int? selectedSimSlot;
  final String? selectedSimLabel;
  final String? lastSyncAt;
  final bool isActive;
  final DateTime? createdAt;

  factory CallDeviceRecordModel.fromJson(Map<String, dynamic> json) {
    final createdRaw = json['createdAt']?.toString();
    return CallDeviceRecordModel(
      id: (json['id'] ?? '').toString(),
      deviceIdentifier: (json['deviceIdentifier'] ?? '').toString(),
      phoneModel: (json['phoneModel'] ?? '').toString(),
      selectedOfficeSim: json['selectedOfficeSim']?.toString(),
      selectedSimSlot: json['selectedSimSlot'] is num
          ? (json['selectedSimSlot'] as num).toInt()
          : int.tryParse('${json['selectedSimSlot'] ?? ''}'),
      selectedSimLabel: json['selectedSimLabel']?.toString(),
      lastSyncAt: json['lastSyncAt']?.toString(),
      isActive: json['isActive'] == true,
      createdAt: createdRaw != null ? DateTime.tryParse(createdRaw) : null,
    );
  }
}

class CallConsentStatusModel {
  const CallConsentStatusModel({
    this.hasActiveConsent = false,
    this.consentId,
    this.consentVersion = '1.0',
    this.acceptedAt,
    this.devices = const <CallDeviceRecordModel>[],
  });

  final bool hasActiveConsent;
  final String? consentId;
  final String consentVersion;
  final DateTime? acceptedAt;
  final List<CallDeviceRecordModel> devices;

  factory CallConsentStatusModel.fromJson(Map<String, dynamic> json) {
    final active = json['activeConsent'];
    final activeMap = active is Map ? Map<String, dynamic>.from(active) : null;
    final rawDevices = json['devices'];
    final parsedDevices = rawDevices is List
        ? rawDevices
            .whereType<Map>()
            .map((e) =>
                CallDeviceRecordModel.fromJson(Map<String, dynamic>.from(e)))
            .toList(growable: false)
        : const <CallDeviceRecordModel>[];
    final acceptedRaw = activeMap?['acceptedAt']?.toString();
    return CallConsentStatusModel(
      hasActiveConsent: json['hasActiveConsent'] == true && activeMap != null,
      consentId: activeMap?['id']?.toString(),
      consentVersion: (activeMap?['consentVersion'] ?? '1.0').toString(),
      acceptedAt: acceptedRaw != null ? DateTime.tryParse(acceptedRaw) : null,
      devices: parsedDevices,
    );
  }
}

class CallTodaySummaryModel {
  const CallTodaySummaryModel({
    this.totalCalls = 0,
    this.incomingCalls = 0,
    this.outgoingCalls = 0,
    this.missedCalls = 0,
    this.rejectedCalls = 0,
    this.connectedCalls = 0,
    this.totalTalkTimeSeconds = 0,
    this.avgDurationSeconds = 0,
    this.uniqueNumbersCalled = 0,
  });

  final int totalCalls;
  final int incomingCalls;
  final int outgoingCalls;
  final int missedCalls;
  final int rejectedCalls;
  final int connectedCalls;
  final int totalTalkTimeSeconds;
  final int avgDurationSeconds;
  final int uniqueNumbersCalled;

  factory CallTodaySummaryModel.fromJson(Map<String, dynamic> json) {
    final kpisRaw = json['kpis'];
    final kpis = kpisRaw is Map ? Map<String, dynamic>.from(kpisRaw) : json;
    int readInt(String key) => int.tryParse('${kpis[key] ?? 0}') ?? 0;
    return CallTodaySummaryModel(
      totalCalls: readInt('totalCalls'),
      incomingCalls: readInt('incomingCalls'),
      outgoingCalls: readInt('outgoingCalls'),
      missedCalls: readInt('missedCalls'),
      rejectedCalls: readInt('rejectedCalls'),
      connectedCalls: readInt('connectedCalls'),
      totalTalkTimeSeconds: readInt('totalTalkTimeSeconds'),
      avgDurationSeconds: readInt('avgDurationSeconds'),
      uniqueNumbersCalled: readInt('uniqueNumbersCalled'),
    );
  }
}

class CallLogEntryModel {
  const CallLogEntryModel({
    required this.id,
    required this.phoneNumber,
    this.contactName,
    required this.callType,
    required this.startedAt,
    required this.startedAtIst,
    required this.durationSeconds,
    required this.simSlot,
    this.leadId,
    this.leadName,
    this.latestNote,
    this.latestResult,
    this.latestFollowUpDate,
  });

  final String id;
  final String phoneNumber;
  final String? contactName;
  final String callType;
  final String startedAt;
  final String startedAtIst;
  final int durationSeconds;
  final String simSlot;
  final String? leadId;
  final String? leadName;
  final String? latestNote;
  final String? latestResult;
  final String? latestFollowUpDate;

  String get displayName =>
      (contactName != null && contactName!.trim().isNotEmpty)
          ? contactName!.trim()
          : (leadName != null && leadName!.trim().isNotEmpty)
              ? leadName!.trim()
              : phoneNumber;

  factory CallLogEntryModel.fromJson(Map<String, dynamic> json) {
    return CallLogEntryModel(
      id: (json['id'] ?? '').toString(),
      phoneNumber: (json['phoneNumber'] ?? '').toString(),
      contactName: json['contactName']?.toString(),
      callType: (json['callType'] ?? 'outgoing').toString().toLowerCase(),
      startedAt: (json['startedAt'] ?? '').toString(),
      startedAtIst: (json['startedAtIst'] ?? '').toString(),
      durationSeconds: int.tryParse('${json['durationSeconds'] ?? 0}') ?? 0,
      simSlot: (json['simSlot'] ?? '').toString(),
      leadId: json['leadId']?.toString(),
      leadName: json['leadName']?.toString(),
      latestNote: json['latestNote']?.toString(),
      latestResult: json['latestResult']?.toString(),
      latestFollowUpDate: json['latestFollowUpDate']?.toString(),
    );
  }

  CallLogEntryModel copyWith({
    String? latestNote,
    String? latestResult,
    String? latestFollowUpDate,
  }) {
    return CallLogEntryModel(
      id: id,
      phoneNumber: phoneNumber,
      contactName: contactName,
      callType: callType,
      startedAt: startedAt,
      startedAtIst: startedAtIst,
      durationSeconds: durationSeconds,
      simSlot: simSlot,
      leadId: leadId,
      leadName: leadName,
      latestNote: latestNote ?? this.latestNote,
      latestResult: latestResult ?? this.latestResult,
      latestFollowUpDate: latestFollowUpDate ?? this.latestFollowUpDate,
    );
  }
}

String formatCallDuration(int seconds) {
  if (seconds <= 0) return '0s';
  final hrs = seconds ~/ 3600;
  final mins = (seconds % 3600) ~/ 60;
  final secs = seconds % 60;
  if (hrs > 0) return '${hrs}h ${mins}m';
  if (mins > 0) return '${mins}m ${secs}s';
  return '${secs}s';
}

String formatIstTimestamp(int epochMs) {
  if (epochMs <= 0) return 'Not synced yet';
  final ist = DateTime.fromMillisecondsSinceEpoch(epochMs, isUtc: true)
      .add(const Duration(hours: 5, minutes: 30));
  final dd = ist.day.toString().padLeft(2, '0');
  final mm = ist.month.toString().padLeft(2, '0');
  final yyyy = ist.year.toString();
  var h = ist.hour;
  final min = ist.minute.toString().padLeft(2, '0');
  final ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12;
  if (h == 0) h = 12;
  return '$dd-$mm-$yyyy ${h.toString().padLeft(2, '0')}:$min $ampm IST';
}

String todayIstYyyyMmDd([DateTime? nowUtc]) {
  final ist = (nowUtc ?? DateTime.now().toUtc())
      .add(const Duration(hours: 5, minutes: 30));
  final y = ist.year.toString().padLeft(4, '0');
  final m = ist.month.toString().padLeft(2, '0');
  final d = ist.day.toString().padLeft(2, '0');
  return '$y-$m-$d';
}

String formatCallResultLabel(String? code) {
  return switch (code) {
    'interested' => 'Interested',
    'not_interested' => 'Not Interested',
    'call_back' => 'Call Back',
    'wrong_number' => 'Wrong Number',
    _ => '',
  };
}
