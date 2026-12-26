export type CallType = 'incoming' | 'outgoing' | 'missed' | 'rejected';

export type CallResult = 'interested' | 'not_interested' | 'call_back' | 'wrong_number';

export type CallReportType = 'daily_call' | 'employee_wise' | 'missed_calls' | 'lead_wise';

export type CallExportFormat = 'xlsx' | 'pdf' | 'csv';

export type CallTrackingScopeLevel = 'all' | 'team' | 'own';

export interface CallTrackingAccessScope {
  companyId: string;
  employeeUuid: string | null;
  employeeCode: string | null;
  employeeName: string;
  role: string;
  level: CallTrackingScopeLevel;
  allowedEmployeeUuids: string[] | null; // null means company-wide ('all')
  canManageSettings: boolean;
  canExport: boolean;
}

export interface CallDeviceRecord {
  id: string;
  companyId: string;
  employeeId: string;
  deviceIdentifier: string;
  phoneModel: string;
  androidVersion: string;
  appVersion: string;
  selectedOfficeSim: string | null;
  selectedSimSlot: number | null;
  selectedSimLabel: string | null;
  lastSyncAt: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CallConsentRecord {
  id: string;
  companyId: string;
  employeeId: string;
  consentVersion: string;
  acceptedAt: string;
  withdrawnAt: string | null;
  deviceId: string | null;
  createdAt: string;
}

export interface CallNoteRecord {
  id: string;
  companyId: string;
  callLogId: string;
  employeeId: string;
  employeeName?: string;
  note: string;
  callResult: CallResult | null;
  followUpDate: string | null;
  reminderNotificationId: string | null;
  reminderTaskId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CallLogItem {
  id: string;
  companyId: string;
  employeeId: string;
  employeeCode: string | null;
  employeeName: string;
  department: string | null;
  deviceId: string;
  deviceCallId: string;
  phoneNumber: string;
  phoneNormalized: string;
  phoneLast10: string;
  contactName: string | null;
  callType: CallType;
  startedAt: string; // UTC ISO
  startedAtIst: string; // DD-MM-YYYY hh:mm A IST
  durationSeconds: number;
  simSlot: string;
  leadId: string | null;
  leadName: string | null;
  syncedAt: string;
  latestNote: string | null;
  latestResult: CallResult | null;
  latestFollowUpDate: string | null;
  hasRecording?: boolean;
  recording?: CallRecordingSummary | null;
}

export interface CallSettingsRecord {
  companyId: string;
  workingHoursStart: string;
  workingHoursEnd: string;
  workingDays: string[];
  dailyCallTarget: number;
  retentionDays: number;
  updatedByName: string | null;
  updatedAt: string | null;
}

export interface CallBatchUploadItem {
  deviceCallId: string;
  phoneNumber: string;
  contactName?: string | null;
  callType: CallType;
  startedAt: string;
  durationSeconds: number;
  simSlot: string;
}

export interface CallBatchUploadResult {
  totalReceived: number;
  inserted: number;
  duplicatesSkipped: number;
  rejectedPreConsent: number;
  rejectedConsentGap: number;
  rejectedMissingSim: number;
  rejectedWrongSim: number;
  rejectedInvalidTime: number;
  rejectedExcludedNumber?: number;
  matchedLeadsCount: number;
  syncedAt: string;
}

export interface CallSummaryAnalytics {
  period: {
    dateFrom: string;
    dateTo: string;
    timezone: 'Asia/Kolkata';
  };
  kpis: {
    totalCalls: number;
    incomingCalls: number;
    outgoingCalls: number;
    missedCalls: number;
    rejectedCalls: number;
    connectedCalls: number;
    totalTalkTimeSeconds: number;
    avgDurationSeconds: number;
    uniqueNumbersCalled: number;
  };
  callsPerDay: Array<{
    date: string; // YYYY-MM-DD (IST)
    label: string; // DD-MM-YYYY
    total: number;
    incoming: number;
    outgoing: number;
    missed: number;
    rejected: number;
    connected: number;
    talkTimeSeconds: number;
  }>;
  callsPerHour: Array<{
    hour: number; // 0..23 IST
    label: string; // e.g. '09:00'
    total: number;
    incoming: number;
    outgoing: number;
    missed: number;
  }>;
  employeeComparison: Array<{
    employeeId: string;
    employeeCode: string;
    employeeName: string;
    department: string;
    totalCalls: number;
    incomingCalls: number;
    outgoingCalls: number;
    missedCalls: number;
    connectedCalls: number;
    talkTimeSeconds: number;
    avgDurationSeconds: number;
    dailyTarget: number;
    periodTarget: number;
    targetAchievementPct: number;
    lastSyncAt: string | null;
    syncStale24h: boolean;
  }>;
  missedNotCalledBack: Array<{
    id: string;
    employeeId: string;
    employeeName: string;
    phoneNumber: string;
    phoneLast10: string;
    contactName: string | null;
    leadId: string | null;
    leadName: string | null;
    startedAt: string;
    startedAtIst: string;
    simSlot: string;
  }>;
  staleDevices: Array<{
    deviceId: string;
    employeeId: string;
    employeeCode: string;
    employeeName: string;
    phoneModel: string;
    selectedOfficeSim: string | null;
    lastSyncAt: string | null;
    hoursSinceSync: number | null;
  }>;
  trackingOffPeriods?: CallTrackingOffPeriodRecord[];
  settings: CallSettingsRecord;
}

export interface CallTrackingOffPeriodRecord {
  id: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  stoppedAt: string;
  stoppedAtIst: string;
  restartedAt: string | null;
  restartedAtIst: string | null;
  durationMinutes: number;
  durationFormatted: string;
  isCurrentlyOff: boolean;
  reason: string | null;
}

export interface CallRetentionPreviewCompany {
  companyId: string;
  retentionDays: number;
  cutoffUtc: string;
  wouldDeleteCallLogs: number;
  wouldDeleteCallNotes: number;
}

export interface CallRetentionPreviewResult {
  autoDeleteEnabled: boolean;
  mode: 'DRY_RUN_ONLY' | 'AUTO_DELETE_ENABLED';
  executedAt: string;
  totalWouldDeleteCallLogs: number;
  totalWouldDeleteCallNotes: number;
  deletedCallLogs: number;
  companies: CallRetentionPreviewCompany[];
  protectedTablesUntouched: string[];
}

export interface SuperAdminCallTrackingUsage {
  companyId: string;
  moduleEnabled: boolean;
  activeDevicesCount: number;
  consentedEmployeesCount: number;
  totalSyncedCallsCount: number;
  callsLast30DaysCount: number;
  lastSyncAt: string | null;
  retentionDays: number;
  retentionPreview: {
    autoDeleteEnabled: boolean;
    mode: 'DRY_RUN_ONLY' | 'AUTO_DELETE_ENABLED';
    wouldDeleteCallLogs: number;
    wouldDeleteCallNotes: number;
    cutoffUtc: string;
  };
}

// ============================================================================
// PART B: Daily Call Report Types
// ============================================================================

export interface CallDailyReportSettings {
  companyId: string;
  notifyEnabled: boolean;
  emailEnabled: boolean;
  sendTimeIst: string; // HH:MM (24h, default '19:00')
  updatedByName: string | null;
  updatedAt: string | null;
}

export interface CallDailyReportEmployeeRow {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  totalCalls: number;
  connectedCalls: number;
  missedCalls: number;
  missedNotCalledBack: number;
  talkTimeSeconds: number;
  talkTimeFormatted: string;
  dailyTarget: number;
  targetAchievementPct: number;
  phoneSynced: boolean;
  lastSyncAtIst: string | null;
}

export interface CallDailyReportUnsyncedPhone {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  phoneModel: string;
  lastSyncAtIst: string | null;
}

export interface CallDailyReportPayload {
  companyId: string;
  companyName: string;
  reportDate: string; // YYYY-MM-DD (IST)
  reportDateDisplay: string; // DD-MM-YYYY
  recipientEmployeeId: string;
  recipientName: string;
  recipientEmail: string | null;
  recipientRole: 'CEO' | 'Manager';
  scopeType: 'company' | 'team';
  scopeLabel: string;
  metrics: {
    totalCalls: number;
    connectedCalls: number;
    missedCalls: number;
    missedNotCalledBack: number;
    talkTimeSeconds: number;
    talkTimeFormatted: string;
    targetCalls: number;
    actualCalls: number;
    targetAchievementPct: number;
    trackedEmployeesCount: number;
    phonesNotSyncedCount: number;
  };
  incompleteDataWarning: string | null;
  phonesNotSynced: CallDailyReportUnsyncedPhone[];
  trackingOffPeriods?: CallTrackingOffPeriodRecord[];
  employeeBreakdown: CallDailyReportEmployeeRow[];
  notificationSample: {
    title: string;
    message: string;
  };
  emailSample: {
    to: string | null;
    subject: string;
    text: string;
    html: string;
  };
}

export interface CallDailyReportPreviewResponse {
  reportDate: string;
  reportDateDisplay: string;
  schedule: {
    sendTimeIst: string;
    notifyEnabled: boolean;
    emailEnabled: boolean;
    workingDays: string[];
    weekdayName: string;
    isWorkingDay: boolean;
    isHoliday: boolean;
    holidayName: string | null;
    wouldSendOnDate: boolean;
    skipReason: string | null;
  };
  companyPreview: CallDailyReportPayload | null;
  managerPreviews: CallDailyReportPayload[];
}

export interface CallDailyReportRunRecord {
  id: string;
  companyId: string;
  reportDate: string;
  reportDateDisplay: string;
  recipientEmployeeId: string;
  recipientRole: 'CEO' | 'Manager';
  recipientName: string;
  recipientEmail: string | null;
  scopeType: 'company' | 'team';
  channel: 'notification' | 'email';
  status: 'pending' | 'sent' | 'captured_local' | 'skipped_outbound_disabled' | 'failed';
  triggeredBy: string;
  summary: Record<string, unknown>;
  errorMessage: string | null;
  sentAt: string | null;
  sentAtIst: string | null;
  createdAt: string;
}

// ============================================================================
// PART C: Top Caller Ranking Types
// ============================================================================

export type CallRankingPeriod = 'today' | 'week' | 'month';
export type CallRankingSortBy = 'connected_calls' | 'talk_time' | 'target_pct';
export type CallRankingEmployeeVisibility = 'full_ranking' | 'own_only';

export interface CallRankingSettings {
  companyId: string;
  enabled: boolean;
  minDurationSeconds: number;
  excludeRepeatSameDay: boolean;
  employeeVisibility: CallRankingEmployeeVisibility;
  updatedByName: string | null;
  updatedAt: string | null;
}

export interface CallRankingEntry {
  rank: number;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  connectedCalls: number;
  talkTimeSeconds: number;
  talkTimeFormatted: string;
  periodTarget: number;
  targetAchievementPct: number;
  rawConnectedCalls: number;
  excludedShortCalls: number;
  excludedRepeatCalls: number;
  isCurrentUser: boolean;
}

export interface CallRankingResponse {
  enabled: boolean;
  period: CallRankingPeriod;
  dateFrom: string;
  dateTo: string;
  dateFromDisplay: string;
  dateToDisplay: string;
  workingDaysInPeriod: number;
  dailyTarget: number;
  periodTarget: number;
  sortBy: CallRankingSortBy;
  visibilityMode: 'company_full' | 'team_full' | 'employee_full' | 'employee_own_only';
  settings: CallRankingSettings;
  filterStats: {
    minDurationSeconds: number;
    excludeRepeatSameDay: boolean;
    totalQualifiedCalls: number;
    totalExcludedShortCalls: number;
    totalExcludedRepeatCalls: number;
  };
  totalRanked: number;
  myRank: CallRankingEntry | null;
  rankings: CallRankingEntry[];
}

// ============================================================================
// PART D: Call Recording Sync Types
// ============================================================================

export interface CallRecordingSummary {
  id: string;
  callLogId: string;
  originalFileName: string;
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds: number | null;
  phoneBrand: string;
  recordedAt: string | null;
  uploadedAt: string;
  uploadedAtIst: string;
}

export interface CallRecordingSettings {
  companyId: string;
  enabled: boolean;
  wifiOnlyDefault: boolean;
  retentionDays: number;
  autoDeleteEnabled: boolean; // Always false until explicitly approved
  maxFileSizeMb: number;
  updatedByName: string | null;
  updatedAt: string | null;
}

export interface CallRecordingStorageSummary {
  totalRecordings: number;
  totalStorageBytes: number;
  totalStorageMb: number;
  retentionPreview: {
    autoDeleteEnabled: boolean;
    mode: 'DRY_RUN_ONLY';
    retentionDays: number;
    cutoffUtc: string;
    wouldDeleteRecordings: number;
    wouldFreeBytes: number;
  };
}

export interface CallRecordingConsentRecord {
  id: string;
  companyId: string;
  employeeId: string;
  deviceId: string | null;
  consentVersion: string;
  folderLabel: string | null;
  wifiOnly: boolean;
  acceptedAt: string;
  withdrawnAt: string | null;
}

export interface CallRecordingAccessLogRecord {
  id: string;
  recordingId: string;
  callLogId: string;
  accessedByName: string;
  accessedByRole: string;
  accessType: 'play_link' | 'stream';
  accessedAt: string;
  accessedAtIst: string;
}

export interface CallRecordingPlayLinkResult {
  recordingId: string;
  callLogId: string;
  playUrl: string;
  mimeType: string;
  durationSeconds: number | null;
  fileSizeBytes: number;
  originalFileName: string;
  expiresAt: string;
  expiresInSeconds: number;
}

export interface EligibleCallForRecording {
  id: string;
  deviceCallId: string;
  phoneNumber: string;
  contactName: string | null;
  callType: 'incoming' | 'outgoing';
  startedAt: string;
  durationSeconds: number;
  simSlot: string;
}

// ============================================================================
// Excluded Numbers (Company Internal + Employee Personal)
// ============================================================================

export interface CallExcludedNumberRecord {
  id: string;
  companyId: string;
  scope: 'company' | 'personal';
  employeeId: string | null;
  phoneNumber: string;
  phoneLast10: string;
  label: string | null;
  createdByName: string | null;
  createdAt: string;
  createdAtIst: string;
}

export interface CallExcludedNumbersResponse {
  canManageCompanyNumbers: boolean;
  companyNumbers: CallExcludedNumberRecord[];
  myPersonalNumbers: CallExcludedNumberRecord[];
  teamPersonalCounts: Array<{
    employeeId: string;
    employeeCode: string;
    employeeName: string;
    department: string;
    personalExcludedCount: number;
  }>;
}
