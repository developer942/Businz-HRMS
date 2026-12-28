import { createHash } from 'node:crypto';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';

/**
 * Strict rate limiter for authentication endpoints to prevent brute-force attacks.
 * Allows max 20 login attempts per 15 minutes per IP.
 */
export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max:
    env.NODE_ENV !== 'production' && Number(process.env.AUTH_RATE_LIMIT_MAX) > 0
      ? Number(process.env.AUTH_RATE_LIMIT_MAX)
      : 20, // Strictly 20 requests/15m in production; configurable only in local dev/staging
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many authentication attempts. Please try again after 15 minutes.',
      details: [],
    },
  },
  skip: (req) =>
    req.headers['x-enforce-rate-limit-test'] !== 'true' &&
    (env.NODE_ENV === 'test' || process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'),
});

/**
 * Strict rate limiter for credential dispatch to prevent email flooding or abuse.
 * Allows max 10 dispatch requests per 15 minutes per IP.
 */
export const credentialDispatchRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many credential dispatch requests. Please try again after 15 minutes.',
      details: [],
    },
  },
  skip: (req) =>
    req.headers['x-enforce-rate-limit-test'] !== 'true' &&
    (env.NODE_ENV === 'test' || process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'),
});

/**
 * Dedicated rate limiter for AI OCR visiting card scanning.
 * Sized for high-volume repeated scanning and simultaneous multi-user bursts
 * (default: 120 requests per 1-minute window per authenticated user, configurable via env).
 */
export const ocrRateLimiter = rateLimit({
  windowMs: env.OCR_RATE_LIMIT_WINDOW_MS,
  max: env.OCR_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const userId = (req as any).user?.id || (req as any).user?.employeeId || (req as any).user?.email;
    return userId ? `ocr-user:${userId}` : `ocr-ip:${req.ip || 'unknown'}`;
  },
  validate: false,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many OCR card scan requests. Please wait a moment before scanning again.',
      details: [],
    },
  },
  skip: (req) =>
    req.headers['x-enforce-rate-limit-test'] !== 'true' &&
    (env.NODE_ENV === 'test' || process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'),
});

/**
 * High-capacity rate limiter for general API endpoints.
 * Allows high throughput (configured for >= 100 req/s load test capacity).
 */
export const apiRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: env.RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Rate limit exceeded. Please throttle your request rate.',
      details: [],
    },
  },
  skip: (req) => {
    // Skip in automated test environments unless explicitly testing rate limits
    if (
      req.headers['x-enforce-rate-limit-test'] !== 'true' &&
      (env.NODE_ENV === 'test' || process.env.NODE_ENV === 'test' || process.env.VITEST === 'true')
    ) {
      return true;
    }
    // Header bypass strictly allowed ONLY in local development
    if (env.NODE_ENV === 'development' && req.headers['x-internal-benchmark'] === 'vrm-benchmark-2026') return true;
    return false;
  },
});

/**
 * Dedicated rate limiter for Call Tracking batch uploads (mobile sync).
 * Allows up to 60 batch uploads per 15-minute window per authenticated employee.
 */
export const callTrackingBatchRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const companyId = (req as any).tenant?.companyId || (req as any).user?.company_id || 'unknown';
    const userId = (req as any).user?.id || (req as any).user?.employeeId || (req as any).user?.email;
    return userId ? `ct-batch:${companyId}:${userId}` : `ct-batch-ip:${req.ip || 'unknown'}`;
  },
  validate: false,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many call sync requests. Please wait a few minutes before syncing again.',
      details: [],
    },
  },
  skip: (req) =>
    req.headers['x-enforce-rate-limit-test'] !== 'true' &&
    (env.NODE_ENV === 'test' || process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'),
});

/**
 * Rate limiter for Call Tracking exports to prevent bulk data scraping / abuse.
 */
export const callTrackingExportRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const companyId = (req as any).tenant?.companyId || (req as any).user?.company_id || 'unknown';
    const userId = (req as any).user?.id || (req as any).user?.employeeId || (req as any).user?.email;
    return userId ? `ct-export:${companyId}:${userId}` : `ct-export-ip:${req.ip || 'unknown'}`;
  },
  validate: false,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many report export requests. Please wait a few minutes before exporting again.',
      details: [],
    },
  },
  skip: (req) =>
    req.headers['x-enforce-rate-limit-test'] !== 'true' &&
    (env.NODE_ENV === 'test' || process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'),
});

/**
 * Per-employee rate limiter for Call Recording Sync uploads (office Wi-Fi safe).
 * Allows up to 60 recording uploads per 15-minute window per authenticated employee.
 */
export const callTrackingRecordingUploadRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const companyId = (req as any).tenant?.companyId || (req as any).user?.company_id || 'unknown';
    const userId = (req as any).user?.id || (req as any).user?.employeeId || (req as any).user?.email;
    return userId ? `ct-rec-up:${companyId}:${userId}` : `ct-rec-up-ip:${req.ip || 'unknown'}`;
  },
  validate: false,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many recording upload requests. Please wait a few minutes before retrying.',
      details: [],
    },
  },
  skip: (req) =>
    req.headers['x-enforce-rate-limit-test'] !== 'true' &&
    (env.NODE_ENV === 'test' || process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'),
});

/**
 * Dedicated rate limiter for Office PC eTimeTrackLite biometric batch sync & ping.
 * Keyed strictly by SHA-256 hash of the sync key (never stores raw secret keys).
 * Allows up to 120 requests per 15-minute window per company sync key.
 */
export const biometricSyncBatchRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const headerKey =
      typeof req.headers['x-biometric-sync-key'] === 'string'
        ? req.headers['x-biometric-sync-key'].trim()
        : '';
    const authHeader =
      typeof req.headers.authorization === 'string' &&
      req.headers.authorization.toLowerCase().startsWith('bearer ')
        ? req.headers.authorization.slice(7).trim()
        : '';
    const raw = headerKey || authHeader;
    if (raw) {
      const digest = createHash('sha256').update(raw).digest('hex').slice(0, 24);
      return `bio-sync-key:${digest}`;
    }
    return `bio-sync-ip:${req.ip || 'unknown'}`;
  },
  validate: false,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many biometric sync requests. Please wait a few minutes before retrying.',
      details: [],
    },
  },
  skip: (req) =>
    req.headers['x-enforce-rate-limit-test'] !== 'true' &&
    (env.NODE_ENV === 'test' || process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'),
});
