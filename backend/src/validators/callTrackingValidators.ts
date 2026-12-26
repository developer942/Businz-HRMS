import { z } from 'zod';

const HHMM_REGEX = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const YYYY_MM_DD_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const VALID_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export const registerDeviceSchema = z.object({
  deviceIdentifier: z.string().trim().min(2, 'deviceIdentifier is required').max(180),
  phoneModel: z.string().trim().max(150).default(''),
  androidVersion: z.string().trim().max(60).default(''),
  appVersion: z.string().trim().max(60).default(''),
  selectedOfficeSim: z.string().trim().min(1, 'Please select the office SIM').max(150).optional().nullable(),
  selectedSimSlot: z.coerce.number().int().min(1).max(2).optional().nullable(),
  selectedSimLabel: z.string().trim().max(120).optional().nullable(),
});

export const acceptConsentSchema = z.object({
  consentVersion: z.string().trim().min(1).max(40).default('1.0'),
  deviceId: z.string().uuid().optional().nullable(),
  deviceIdentifier: z.string().trim().min(2).max(180).optional().nullable(),
});

export const withdrawConsentSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const callBatchItemSchema = z.object({
  deviceCallId: z.string().trim().min(1, 'deviceCallId is required').max(160),
  phoneNumber: z.string().trim().min(3, 'phoneNumber is required').max(40),
  contactName: z.string().trim().max(180).optional().nullable(),
  callType: z.enum(['incoming', 'outgoing', 'missed', 'rejected']),
  startedAt: z.string().trim().refine((val) => !Number.isNaN(Date.parse(val)), {
    message: 'startedAt must be a valid ISO-8601 UTC timestamp',
  }),
  durationSeconds: z.coerce.number().int().min(0).max(86400),
  simSlot: z.string().trim().min(1, 'simSlot is required').max(120),
});

export const batchUploadCallsSchema = z.object({
  deviceId: z.string().uuid().optional(),
  deviceIdentifier: z.string().trim().min(2).max(180).optional(),
  calls: z
    .array(callBatchItemSchema)
    .min(1, 'At least 1 call is required in a batch')
    .max(200, 'Batch size cannot exceed 200 calls per request'),
}).refine((val) => Boolean(val.deviceId || val.deviceIdentifier), {
  message: 'Either deviceId or deviceIdentifier must be provided',
  path: ['deviceId'],
});

export const listCallsQuerySchema = z.object({
  dateFrom: z.string().trim().regex(YYYY_MM_DD_REGEX, 'dateFrom must be YYYY-MM-DD').optional(),
  dateTo: z.string().trim().regex(YYYY_MM_DD_REGEX, 'dateTo must be YYYY-MM-DD').optional(),
  employeeId: z.string().trim().max(120).optional(),
  callType: z.enum(['incoming', 'outgoing', 'missed', 'rejected', 'all']).optional(),
  minDuration: z.coerce.number().int().min(0).max(86400).optional(),
  maxDuration: z.coerce.number().int().min(0).max(86400).optional(),
  result: z.enum(['interested', 'not_interested', 'call_back', 'wrong_number', 'all']).optional(),
  search: z.string().trim().max(120).optional(),
  missedNotCalledBack: z.enum(['true', 'false']).optional(),
  leadId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
}).refine(
  (val) => !val.dateFrom || !val.dateTo || val.dateFrom <= val.dateTo,
  { message: 'dateFrom cannot be after dateTo', path: ['dateFrom'] }
);

export const summaryQuerySchema = z.object({
  dateFrom: z.string().trim().regex(YYYY_MM_DD_REGEX, 'dateFrom must be YYYY-MM-DD').optional(),
  dateTo: z.string().trim().regex(YYYY_MM_DD_REGEX, 'dateTo must be YYYY-MM-DD').optional(),
  employeeId: z.string().trim().max(120).optional(),
}).refine(
  (val) => !val.dateFrom || !val.dateTo || val.dateFrom <= val.dateTo,
  { message: 'dateFrom cannot be after dateTo', path: ['dateFrom'] }
);

export const addCallNoteSchema = z.object({
  note: z.string().trim().max(2000).default(''),
  callResult: z.enum(['interested', 'not_interested', 'call_back', 'wrong_number']).optional().nullable(),
  followUpDate: z
    .string()
    .trim()
    .refine((val) => !val || YYYY_MM_DD_REGEX.test(val) || !Number.isNaN(Date.parse(val)), {
      message: 'followUpDate must be YYYY-MM-DD or a valid ISO timestamp',
    })
    .optional()
    .nullable(),
}).refine(
  (val) => Boolean(val.note.trim() || val.callResult || val.followUpDate),
  { message: 'Please provide at least a note, a call result, or a follow-up date' }
);

export const addAsLeadSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  email: z.string().trim().email().max(160).optional().or(z.literal('')),
  companyName: z.string().trim().max(160).optional(),
  category: z.enum(['Customers', 'Scanned Contacts', 'Others']).default('Customers'),
  notes: z.string().trim().max(1000).optional(),
});

export const updateSettingsSchema = z.object({
  workingHoursStart: z.string().trim().regex(HHMM_REGEX, 'workingHoursStart must be HH:MM (24h)'),
  workingHoursEnd: z.string().trim().regex(HHMM_REGEX, 'workingHoursEnd must be HH:MM (24h)'),
  workingDays: z.array(z.enum(VALID_DAYS)).min(1, 'Select at least one working day').max(7),
  dailyCallTarget: z.coerce.number().int().min(0).max(2000),
  retentionDays: z.coerce.number().int().min(7).max(3650),
});

export const reportQuerySchema = z.object({
  dateFrom: z.string().trim().regex(YYYY_MM_DD_REGEX, 'dateFrom must be YYYY-MM-DD').optional(),
  dateTo: z.string().trim().regex(YYYY_MM_DD_REGEX, 'dateTo must be YYYY-MM-DD').optional(),
  employeeId: z.string().trim().max(120).optional(),
  format: z.enum(['xlsx', 'pdf', 'csv']).default('xlsx'),
}).refine(
  (val) => !val.dateFrom || !val.dateTo || val.dateFrom <= val.dateTo,
  { message: 'dateFrom cannot be after dateTo', path: ['dateFrom'] }
);

// PART B: Daily Report Settings & Preview
export const updateDailyReportSettingsSchema = z.object({
  notifyEnabled: z.boolean(),
  emailEnabled: z.boolean(),
  sendTimeIst: z.string().trim().regex(HHMM_REGEX, 'sendTimeIst must be HH:MM in 24-hour IST format (e.g. 19:00)'),
});

export const dailyReportPreviewQuerySchema = z.object({
  date: z.string().trim().regex(YYYY_MM_DD_REGEX, 'date must be YYYY-MM-DD').optional(),
});

// PART C: Top Caller Ranking Settings & Query
export const updateRankingSettingsSchema = z.object({
  enabled: z.boolean(),
  minDurationSeconds: z.coerce.number().int().min(0, 'Minimum duration cannot be negative').max(3600, 'Minimum duration cannot exceed 3600 seconds'),
  excludeRepeatSameDay: z.boolean(),
  employeeVisibility: z.enum(['full_ranking', 'own_only']),
});

export const rankingQuerySchema = z.object({
  period: z.enum(['today', 'week', 'month']).default('today'),
  sortBy: z.enum(['connected_calls', 'talk_time', 'target_pct']).default('connected_calls'),
  referenceDate: z.string().trim().regex(YYYY_MM_DD_REGEX, 'referenceDate must be YYYY-MM-DD').optional(),
});

// PART D: Call Recording Sync Settings, Consent & Upload
export const updateRecordingSettingsSchema = z.object({
  enabled: z.boolean(),
  wifiOnlyDefault: z.boolean(),
  retentionDays: z.coerce
    .number()
    .int()
    .min(1, 'Retention days must be at least 1')
    .max(3650, 'Retention days cannot exceed 3650'),
});

export const acceptRecordingConsentSchema = z.object({
  consentVersion: z.string().trim().min(1).max(40).default('1.0'),
  deviceId: z.string().uuid().optional().nullable(),
  deviceIdentifier: z.string().trim().min(2).max(180).optional().nullable(),
  folderLabel: z.string().trim().max(255).optional().nullable(),
  wifiOnly: z.boolean().optional(),
});

export const uploadRecordingMetaSchema = z.object({
  callLogId: z.string().uuid('callLogId must be a valid UUID'),
  deviceId: z.string().uuid().optional().nullable(),
  deviceIdentifier: z.string().trim().min(2).max(180).optional().nullable(),
  originalFileName: z.string().trim().min(1, 'originalFileName is required').max(255),
  mimeType: z.string().trim().max(100).optional(),
  durationSeconds: z.coerce.number().int().min(0).max(86400).optional().nullable(),
  phoneBrand: z.string().trim().max(64).default('unknown'),
  recordedAt: z
    .string()
    .trim()
    .refine((val) => !val || !Number.isNaN(Date.parse(val)), {
      message: 'recordedAt must be a valid ISO timestamp',
    })
    .optional()
    .nullable(),
  matchDetails: z.record(z.unknown()).optional(),
});

// Excluded Numbers (Company Internal + Employee Personal)
export const addExcludedNumberSchema = z.object({
  scope: z.enum(['company', 'personal']),
  phoneNumber: z.string().trim().min(7, 'Phone number must be at least 7 digits').max(40),
  label: z.string().trim().max(120).optional().nullable(),
});
