import { authService } from './authService';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '');

export type CallType = 'incoming' | 'outgoing' | 'missed' | 'rejected';
export type CallResult = 'interested' | 'not_interested' | 'call_back' | 'wrong_number';
export type CallReportType = 'daily_call' | 'employee_wise' | 'missed_calls' | 'lead_wise';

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
  startedAt: string;
  startedAtIst: string;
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
  autoDeleteEnabled: boolean;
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

export interface CallNoteRecord {
  id: string;
  callLogId: string;
  employeeId: string;
  employeeName?: string;
  note: string;
  callResult: CallResult | null;
  followUpDate: string | null;
  reminderNotificationId: string | null;
  reminderTaskId: string | null;
  createdAt: string;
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
    date: string;
    label: string;
    total: number;
    incoming: number;
    outgoing: number;
    missed: number;
    rejected: number;
    connected: number;
    talkTimeSeconds: number;
  }>;
  callsPerHour: Array<{
    hour: number;
    label: string;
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

export interface CallRetentionPreview {
  autoDeleteEnabled: boolean;
  mode: 'DRY_RUN_ONLY' | 'AUTO_DELETE_ENABLED';
  executedAt: string;
  totalWouldDeleteCallLogs: number;
  totalWouldDeleteCallNotes: number;
  deletedCallLogs: number;
  companies: Array<{
    companyId: string;
    retentionDays: number;
    cutoffUtc: string;
    wouldDeleteCallLogs: number;
    wouldDeleteCallNotes: number;
  }>;
  protectedTablesUntouched: string[];
}

export interface LeadCallHistoryResponse {
  lead: { id: string; name: string; phone: string };
  calls: CallLogItem[];
}

export interface CallReportTableResponse {
  title: string;
  period: { dateFrom: string; dateTo: string };
  columns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, string | number>>;
}

export interface CallAccessMeta {
  scope: 'all' | 'team' | 'own';
  canManageSettings: boolean;
  canExport: boolean;
  total?: number;
  page?: number;
  pageSize?: number;
}

export interface CallDailyReportSettings {
  companyId: string;
  notifyEnabled: boolean;
  emailEnabled: boolean;
  sendTimeIst: string;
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

export interface CallDailyReportPayload {
  companyId: string;
  companyName: string;
  reportDate: string;
  reportDateDisplay: string;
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
  phonesNotSynced: Array<{
    employeeId: string;
    employeeCode: string;
    employeeName: string;
    phoneModel: string;
    lastSyncAtIst: string | null;
  }>;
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
  status: string;
  triggeredBy: string;
  summary: Record<string, unknown>;
  errorMessage: string | null;
  sentAt: string | null;
  sentAtIst: string | null;
  createdAt: string;
}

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

function toFriendlyError(raw: string, status?: number): string {
  const lower = String(raw || '').toLowerCase();
  if (
    lower.includes('econnrefused') ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    status === 502 ||
    status === 503 ||
    status === 504
  ) {
    return 'Cannot connect to the server. Please try again.';
  }
  return raw || 'Something went wrong while loading Call Tracking data.';
}

async function ctRequest<T>(
  path: string,
  init: RequestInit = {}
): Promise<{ data: T; meta?: CallAccessMeta }> {
  const token = authService.getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}/call-tracking${path}`, {
      ...init,
      headers,
      credentials: 'include',
    });
  } catch (err: any) {
    throw Object.assign(new Error(toFriendlyError(err?.message || 'Network error')), { status: 0 });
  }

  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.success) {
    const msg = body?.error?.message || body?.message || `Request failed (${res.status})`;
    const code = body?.error?.code || 'CALL_TRACKING_ERROR';
    throw Object.assign(new Error(toFriendlyError(msg, res.status)), { status: res.status, code });
  }
  return { data: body.data as T, meta: body.meta as CallAccessMeta | undefined };
}

export const callTrackingService = {
  getSummary: (params: { dateFrom?: string; dateTo?: string; employeeId?: string }) => {
    const qs = new URLSearchParams();
    if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params.dateTo) qs.set('dateTo', params.dateTo);
    if (params.employeeId && params.employeeId !== 'all') qs.set('employeeId', params.employeeId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return ctRequest<CallSummaryAnalytics>(`/summary${suffix}`);
  },

  listCalls: (params: {
    dateFrom?: string;
    dateTo?: string;
    employeeId?: string;
    callType?: string;
    minDuration?: string;
    maxDuration?: string;
    result?: string;
    search?: string;
    missedNotCalledBack?: boolean;
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params.dateTo) qs.set('dateTo', params.dateTo);
    if (params.employeeId && params.employeeId !== 'all') qs.set('employeeId', params.employeeId);
    if (params.callType && params.callType !== 'all') qs.set('callType', params.callType);
    if (params.minDuration !== undefined && params.minDuration !== '') qs.set('minDuration', params.minDuration);
    if (params.maxDuration !== undefined && params.maxDuration !== '') qs.set('maxDuration', params.maxDuration);
    if (params.result && params.result !== 'all') qs.set('result', params.result);
    if (params.search && params.search.trim()) qs.set('search', params.search.trim());
    if (params.missedNotCalledBack) qs.set('missedNotCalledBack', 'true');
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return ctRequest<CallLogItem[]>(`/calls${suffix}`);
  },

  getCallById: (callId: string) =>
    ctRequest<{ call: CallLogItem; notes: CallNoteRecord[] }>(`/calls/${encodeURIComponent(callId)}`),

  addCallNote: (
    callId: string,
    payload: { note: string; callResult?: CallResult | null; followUpDate?: string | null }
  ) =>
    ctRequest<{ note: CallNoteRecord; reminderCreated: boolean }>(
      `/calls/${encodeURIComponent(callId)}/notes`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  addCallAsLead: (
    callId: string,
    payload: { name?: string; email?: string; companyName?: string; category?: 'Customers' | 'Scanned Contacts' | 'Others'; notes?: string }
  ) =>
    ctRequest<{ lead: any; created: boolean; linkedCallsCount: number }>(
      `/calls/${encodeURIComponent(callId)}/add-as-lead`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  getSettings: () => ctRequest<CallSettingsRecord>('/settings'),

  updateSettings: (payload: {
    workingHoursStart: string;
    workingHoursEnd: string;
    workingDays: string[];
    dailyCallTarget: number;
    retentionDays: number;
  }) =>
    ctRequest<CallSettingsRecord>('/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getRetentionPreview: () => ctRequest<CallRetentionPreview>('/retention-preview'),

  getLeadCallHistory: (leadId: string) =>
    ctRequest<LeadCallHistoryResponse>(`/leads/${encodeURIComponent(leadId)}/calls`),

  getReport: (
    reportType: CallReportType,
    params: { dateFrom?: string; dateTo?: string; employeeId?: string }
  ) => {
    const qs = new URLSearchParams();
    if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params.dateTo) qs.set('dateTo', params.dateTo);
    if (params.employeeId && params.employeeId !== 'all') qs.set('employeeId', params.employeeId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return ctRequest<CallReportTableResponse>(`/reports/${reportType}${suffix}`);
  },

  exportReport: async (
    reportType: CallReportType,
    format: 'xlsx' | 'pdf' | 'csv',
    params: { dateFrom?: string; dateTo?: string; employeeId?: string }
  ): Promise<void> => {
    const token = authService.getToken();
    const qs = new URLSearchParams({ format });
    if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params.dateTo) qs.set('dateTo', params.dateTo);
    if (params.employeeId && params.employeeId !== 'all') qs.set('employeeId', params.employeeId);

    const res = await fetch(`${API_BASE_URL}/call-tracking/reports/${reportType}/export?${qs.toString()}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: 'include',
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(toFriendlyError(body?.error?.message || `Export failed (${res.status})`, res.status));
    }
    const blob = await res.blob();
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^"]+)"?/i);
    const filename = match ? match[1] : `CallTracking_${reportType}.${format}`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  },

  // PART B: Daily Call Report
  getDailyReportSettings: () =>
    ctRequest<CallDailyReportSettings>('/daily-report/settings'),

  updateDailyReportSettings: (payload: {
    notifyEnabled: boolean;
    emailEnabled: boolean;
    sendTimeIst: string;
  }) =>
    ctRequest<CallDailyReportSettings>('/daily-report/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  previewDailyReport: (date?: string) => {
    const qs = date ? `?date=${encodeURIComponent(date)}` : '';
    return ctRequest<CallDailyReportPreviewResponse>(`/daily-report/preview${qs}`);
  },

  listDailyReportRuns: (limit = 25) =>
    ctRequest<CallDailyReportRunRecord[]>(`/daily-report/runs?limit=${limit}`),

  // PART C: Top Caller Ranking
  getRankingSettings: () =>
    ctRequest<CallRankingSettings>('/ranking/settings'),

  updateRankingSettings: (payload: {
    enabled: boolean;
    minDurationSeconds: number;
    excludeRepeatSameDay: boolean;
    employeeVisibility: CallRankingEmployeeVisibility;
  }) =>
    ctRequest<CallRankingSettings>('/ranking/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getTopCallerRanking: (params: {
    period: CallRankingPeriod;
    sortBy: CallRankingSortBy;
    referenceDate?: string;
  }) => {
    const qs = new URLSearchParams({
      period: params.period,
      sortBy: params.sortBy,
    });
    if (params.referenceDate) qs.set('referenceDate', params.referenceDate);
    return ctRequest<CallRankingResponse>(`/ranking?${qs.toString()}`);
  },

  // PART D: Call Recording Sync
  getRecordingSettings: () =>
    ctRequest<{ settings: CallRecordingSettings; storage: CallRecordingStorageSummary }>(
      '/recordings/settings'
    ),

  updateRecordingSettings: (payload: {
    enabled: boolean;
    wifiOnlyDefault: boolean;
    retentionDays: number;
  }) =>
    ctRequest<{ settings: CallRecordingSettings; storage: CallRecordingStorageSummary }>(
      '/recordings/settings',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  createRecordingPlayLink: (callLogId: string) =>
    ctRequest<CallRecordingPlayLinkResult>(
      `/recordings/${encodeURIComponent(callLogId)}/play-link`,
      { method: 'POST', body: JSON.stringify({}) }
    ),

  getRecordingAccessLogs: (callLogId: string) =>
    ctRequest<CallRecordingAccessLogRecord[]>(
      `/recordings/${encodeURIComponent(callLogId)}/access-logs`
    ),

  // Excluded Numbers (Company Internal + Personal)
  getExcludedNumbers: () =>
    ctRequest<CallExcludedNumbersResponse>('/excluded-numbers'),

  addExcludedNumber: (payload: {
    scope: 'company' | 'personal';
    phoneNumber: string;
    label?: string;
  }) =>
    ctRequest<CallExcludedNumberRecord>('/excluded-numbers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteExcludedNumber: (id: string) =>
    ctRequest<{ deleted: boolean }>(`/excluded-numbers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
