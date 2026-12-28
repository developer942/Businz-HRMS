import { z } from 'zod';

export const MAX_BIOMETRIC_BATCH_SIZE = 500;

export const ALLOWED_PUNCH_SOURCES = ['BOTH', 'MOBILE_ONLY', 'BIOMETRIC_ONLY'] as const;
export type AllowedPunchSource = (typeof ALLOWED_PUNCH_SOURCES)[number];

const trimmedNonEmptyString = (maxLen: number) =>
  z
    .union([z.string(), z.number()])
    .transform((v) => String(v).trim())
    .refine((v) => v.length > 0 && v.length <= maxLen, {
      message: `Must be a non-empty value up to ${maxLen} characters`,
    });

export const biometricPunchItemSchema = z.object({
  sourceTable: trimmedNonEmptyString(128),
  sourceLogId: trimmedNonEmptyString(128),
  biometricCode: trimmedNonEmptyString(64),
  punchTime: z
    .string()
    .trim()
    .min(10, 'punchTime must be a valid date/time string')
    .max(64, 'punchTime is too long'),
  direction: z
    .union([z.string(), z.number(), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === null || v === undefined ? undefined : String(v).trim().slice(0, 32) || undefined)),
  deviceId: z
    .union([z.string(), z.number(), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === null || v === undefined ? undefined : String(v).trim().slice(0, 64) || undefined)),
});

export const biometricBatchIngestSchema = z
  .object({
    source: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .optional()
      .default('etimetracklite'),
    sourceType: z
      .enum(['sql_server', 'ms_access', 'essl_etimetracklite'])
      .optional(),
    punches: z
      .array(biometricPunchItemSchema)
      .min(1, 'At least one punch is required')
      .max(MAX_BIOMETRIC_BATCH_SIZE, `Maximum ${MAX_BIOMETRIC_BATCH_SIZE} punches allowed per batch`),
  })
  .strict();

export const biometricSyncSettingsUpdateSchema = z
  .object({
    syncStartDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'syncStartDate must be in YYYY-MM-DD format')
      .optional(),
    doubleTapGapMinutes: z.coerce
      .number()
      .int('doubleTapGapMinutes must be a whole number')
      .min(0, 'doubleTapGapMinutes must be at least 0')
      .max(60, 'doubleTapGapMinutes cannot exceed 60')
      .optional(),
    isEnabled: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.syncStartDate !== undefined ||
      v.doubleTapGapMinutes !== undefined ||
      v.isEnabled !== undefined,
    { message: 'At least one setting field must be provided' }
  );

export const biometricKeyGenerateSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .default('eTimeTrackLite Office Sync'),
});

export const biometricEmployeeMappingSchema = z
  .object({
    biometricCode: z
      .union([z.string(), z.null()])
      .optional()
      .transform((v) => {
        if (v === undefined) return undefined;
        if (v === null) return null;
        const t = v.trim();
        return t.length > 0 ? t.slice(0, 64) : null;
      }),
    allowedPunchSource: z.enum(ALLOWED_PUNCH_SOURCES).optional(),
  })
  .refine(
    (v) => v.biometricCode !== undefined || v.allowedPunchSource !== undefined,
    { message: 'Provide biometricCode or allowedPunchSource to update' }
  );

export const resolveAttendanceSourceReviewSchema = z.object({
  action: z.enum(['APPROVE', 'DISMISS']),
  note: z
    .string()
    .trim()
    .max(500)
    .optional(),
});

export const biometricAutoMatchApplySchema = z
  .object({
    mappings: z
      .array(
        z
          .object({
            employeeId: z.string().trim().min(1, 'employeeId is required').max(128),
            biometricCode: z.string().trim().min(1, 'biometricCode is required').max(64),
          })
          .strict()
      )
      .min(1, 'Select at least one employee mapping to save')
      .max(1000, 'Maximum 1,000 mappings per confirmation'),
  })
  .strict();

export type BiometricPunchItemInput = z.infer<typeof biometricPunchItemSchema>;
export type BiometricBatchIngestInput = z.infer<typeof biometricBatchIngestSchema>;
export type BiometricSyncSettingsUpdateInput = z.infer<typeof biometricSyncSettingsUpdateSchema>;
export type BiometricEmployeeMappingInput = z.infer<typeof biometricEmployeeMappingSchema>;
export type ResolveAttendanceSourceReviewInput = z.infer<typeof resolveAttendanceSourceReviewSchema>;
export type BiometricAutoMatchApplyInput = z.infer<typeof biometricAutoMatchApplySchema>;
