import { z } from 'zod';

const ipOrCidrRegex =
  /^(?:(?:\d{1,3}\.){3}\d{1,3}(?:\/(?:[0-9]|[1-2][0-9]|3[0-2]))?|[0-9a-fA-F:]+)$/;

const allowedIpsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(3)
      .max(64)
      .refine((v) => ipOrCidrRegex.test(v), {
        message: 'Each allowed IP must be a valid IPv4, IPv4 CIDR (e.g. 203.0.113.0/24), or IPv6 address.',
      })
  )
  .max(20, 'Maximum 20 allowed office IPs per device')
  .optional();

export const createAdmsDeviceSchema = z.object({
  serialNumber: z
    .string()
    .trim()
    .min(3, 'Device serial number must be at least 3 characters')
    .max(64, 'Device serial number is too long')
    .regex(/^[A-Za-z0-9._-]+$/, 'Serial number may contain only letters, numbers, hyphens, dots, or underscores'),
  deviceName: z
    .string()
    .trim()
    .min(1, 'Device name is required')
    .max(100, 'Device name is too long'),
  deviceModel: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .default('eSSL AiFace Uranus'),
  isEnabled: z.boolean().optional().default(true),
  allowedIps: allowedIpsSchema.default([]),
});

export const updateAdmsDeviceSchema = z
  .object({
    deviceName: z.string().trim().min(1).max(100).optional(),
    deviceModel: z.string().trim().min(1).max(100).optional(),
    isEnabled: z.boolean().optional(),
    allowedIps: allowedIpsSchema,
  })
  .refine(
    (v) =>
      v.deviceName !== undefined ||
      v.deviceModel !== undefined ||
      v.isEnabled !== undefined ||
      v.allowedIps !== undefined,
    { message: 'Provide at least one field to update' }
  );

export const releaseAdmsSerialSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(3, 'Please provide a brief reason for releasing this serial number (at least 3 characters)')
      .max(500, 'Release reason is too long'),
  })
  .strict();

export type CreateAdmsDeviceInput = z.infer<typeof createAdmsDeviceSchema>;
export type UpdateAdmsDeviceInput = z.infer<typeof updateAdmsDeviceSchema>;
export type ReleaseAdmsSerialInput = z.infer<typeof releaseAdmsSerialSchema>;
