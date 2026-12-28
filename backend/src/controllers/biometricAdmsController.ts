import type { Request, Response, NextFunction } from 'express';
import {
  ADMS_MAX_ATTLOG_BYTES,
  buildAdmsHandshakeResponse,
  isAdmsAttendanceTable,
  isIpAllowedByAllowlist,
  normalizeAdmsSerial,
  resolveTrustedAdmsClientIp,
} from '../services/admsProtocolService.js';
import {
  BiometricAdmsError,
  biometricAdmsRepository,
  type AdmsDeviceLookupResult,
} from '../repositories/biometricAdmsRepository.js';
import { isCompanyModuleEnabled } from '../middleware/tenantContext.js';
import {
  createAdmsDeviceSchema,
  updateAdmsDeviceSchema,
} from '../validators/biometricAdmsValidators.js';

const HR_ADMIN_ROLES = new Set([
  'ceo',
  'hr',
  'hr manager',
  'hr admin',
  'admin',
  'super admin',
]);

// ============================================================================
// Split In-Memory Sliding Window Rate Limiters for ADMS Push Endpoints
// - Unknown / disabled / IP-blocked traffic: STRICT per real client IP
//   (30 req / 15 min) to stop brute-force or flood attacks.
// - Registered, active, IP-allowed devices: GENEROUS backlog-safe limit
//   (600 req / 15 min per device) so offline backlog sync is NEVER blocked.
// ============================================================================
const UNKNOWN_WINDOW_MS = 15 * 60 * 1000;
const UNKNOWN_MAX_HITS = 30;
const REGISTERED_WINDOW_MS = 15 * 60 * 1000;
const REGISTERED_MAX_HITS = 600;

interface RateBucket {
  count: number;
  resetAt: number;
}

const unknownIpBuckets = new Map<string, RateBucket>();
const registeredDeviceBuckets = new Map<string, RateBucket>();

function consumeRateBucket(
  store: Map<string, RateBucket>,
  key: string,
  maxHits: number,
  windowMs: number
): boolean {
  const now = Date.now();
  // Periodic bound check so map stays small
  if (store.size > 5000) {
    for (const [k, v] of store.entries()) {
      if (v.resetAt <= now) store.delete(k);
    }
  }
  const existing = store.get(key);
  if (!existing || existing.resetAt <= now) {
    store.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (existing.count >= maxHits) {
    return false;
  }
  existing.count += 1;
  return true;
}

function shouldEnforceAdmsRateLimit(req: Request): boolean {
  if (req.headers['x-enforce-rate-limit-test'] === 'true') return true;
  return !(process.env.NODE_ENV === 'test' || process.env.VITEST === 'true');
}

/**
 * Safely drains and discards any incoming HTTP body stream into /dev/null without
 * buffering bytes into RAM or writing anything to disk/logs.
 * Guarantees huge fingerprint/face/photo uploads NEVER fail with 413 and NEVER
 * get stored or logged!
 */
function drainAndDiscardStream(req: Request): Promise<number> {
  return new Promise((resolve) => {
    if (req.readableEnded) {
      resolve(0);
      return;
    }
    let discardedBytes = 0;
    const onData = (chunk: Buffer | string) => {
      discardedBytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
    };
    const done = () => {
      req.removeListener('data', onData);
      req.removeListener('end', done);
      req.removeListener('close', done);
      req.removeListener('error', done);
      resolve(discardedBytes);
    };
    req.on('data', onData);
    req.once('end', done);
    req.once('close', done);
    req.once('error', done);
    req.resume();
  });
}

/**
 * Reads an ATTLOG plain-text body stream up to `maxBytes` (10 MB).
 */
function readAttlogTextStream(req: Request, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (typeof (req as any).body === 'string') {
      if (Buffer.byteLength((req as any).body, 'utf8') > maxBytes) {
        reject(new BiometricAdmsError('Attendance upload exceeds maximum size limit.', 413, 'PAYLOAD_TOO_LARGE'));
        return;
      }
      resolve((req as any).body);
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;

    req.on('data', (chunk: Buffer | string) => {
      if (aborted) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buf.length;
      if (total > maxBytes) {
        aborted = true;
        chunks.length = 0;
        req.resume();
        reject(new BiometricAdmsError('Attendance upload exceeds maximum size limit.', 413, 'PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(buf);
    });
    req.once('end', () => {
      if (!aborted) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.once('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

function extractSerialFromQuery(req: Request): string {
  const raw = req.query.SN ?? req.query.sn ?? req.query.Sn ?? '';
  return normalizeAdmsSerial(Array.isArray(raw) ? raw[0] : raw);
}

function extractQueryParam(req: Request, name: string): string {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(req.query || {})) {
    if (k.toLowerCase() === target) {
      return String(Array.isArray(v) ? v[0] : v ?? '').trim();
    }
  }
  return '';
}

function sendPlain(res: Response, status: number, body: string): void {
  res
    .status(status)
    .setHeader('Content-Type', 'text/plain; charset=utf-8')
    .send(body);
}

/**
 * Authenticates an incoming ADMS request strictly by registered serial number +
 * enabled flag + optional office IP allowlist (using real client IP, never client-spoofed headers).
 */
async function authenticateAdmsDeviceRequest(
  req: Request,
  res: Response
): Promise<{ device: AdmsDeviceLookupResult; clientIp: string } | null> {
  const clientIp = resolveTrustedAdmsClientIp(req);
  const serial = extractSerialFromQuery(req);
  const endpoint = `${req.method} ${req.path}`;

  if (!serial || serial.length < 3) {
    await drainAndDiscardStream(req);
    if (
      shouldEnforceAdmsRateLimit(req) &&
      !consumeRateBucket(unknownIpBuckets, `unk:${clientIp}`, UNKNOWN_MAX_HITS, UNKNOWN_WINDOW_MS)
    ) {
      sendPlain(res, 429, 'ERROR: RATE_LIMITED');
      return null;
    }
    await biometricAdmsRepository.recordSecurityAlert({
      companyId: null,
      serialNumber: 'MISSING_SN',
      alertType: 'UNKNOWN_SERIAL',
      sourceIp: clientIp,
      endpoint,
    });
    sendPlain(res, 403, 'ERROR: UNREGISTERED_DEVICE');
    return null;
  }

  const device = await biometricAdmsRepository.lookupDeviceBySerial(serial);
  if (!device) {
    await drainAndDiscardStream(req);
    if (
      shouldEnforceAdmsRateLimit(req) &&
      !consumeRateBucket(unknownIpBuckets, `unk:${clientIp}`, UNKNOWN_MAX_HITS, UNKNOWN_WINDOW_MS)
    ) {
      sendPlain(res, 429, 'ERROR: RATE_LIMITED');
      return null;
    }
    await biometricAdmsRepository.recordSecurityAlert({
      companyId: null,
      serialNumber: serial,
      alertType: 'UNKNOWN_SERIAL',
      sourceIp: clientIp,
      endpoint,
    });
    sendPlain(res, 403, 'ERROR: UNREGISTERED_DEVICE');
    return null;
  }

  // Multi-company SaaS gate: block machine punches & handshakes whenever the
  // Biometric (ADMS) module is OFF for this device's company (data preserved).
  const moduleEnabled = await isCompanyModuleEnabled(device.companyId, 'biometric_adms');
  if (!moduleEnabled) {
    await drainAndDiscardStream(req);
    if (
      shouldEnforceAdmsRateLimit(req) &&
      !consumeRateBucket(unknownIpBuckets, `mod:${clientIp}:${device.deviceId}`, UNKNOWN_MAX_HITS, UNKNOWN_WINDOW_MS)
    ) {
      sendPlain(res, 429, 'ERROR: RATE_LIMITED');
      return null;
    }
    await biometricAdmsRepository.recordSecurityAlert({
      companyId: device.companyId,
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      serialNumber: device.serialNumber,
      alertType: 'MODULE_DISABLED',
      sourceIp: clientIp,
      endpoint,
    });
    sendPlain(res, 403, 'ERROR: MODULE_DISABLED');
    return null;
  }

  if (!device.isEnabled) {
    await drainAndDiscardStream(req);
    if (
      shouldEnforceAdmsRateLimit(req) &&
      !consumeRateBucket(unknownIpBuckets, `dis:${clientIp}:${device.deviceId}`, UNKNOWN_MAX_HITS, UNKNOWN_WINDOW_MS)
    ) {
      sendPlain(res, 429, 'ERROR: RATE_LIMITED');
      return null;
    }
    await biometricAdmsRepository.recordSecurityAlert({
      companyId: device.companyId,
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      serialNumber: device.serialNumber,
      alertType: 'DISABLED_DEVICE',
      sourceIp: clientIp,
      endpoint,
    });
    sendPlain(res, 403, 'ERROR: DEVICE_DISABLED');
    return null;
  }

  if (!isIpAllowedByAllowlist(clientIp, device.allowedIps)) {
    await drainAndDiscardStream(req);
    if (
      shouldEnforceAdmsRateLimit(req) &&
      !consumeRateBucket(unknownIpBuckets, `ip:${clientIp}:${device.deviceId}`, UNKNOWN_MAX_HITS, UNKNOWN_WINDOW_MS)
    ) {
      sendPlain(res, 429, 'ERROR: RATE_LIMITED');
      return null;
    }
    await biometricAdmsRepository.recordSecurityAlert({
      companyId: device.companyId,
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      serialNumber: device.serialNumber,
      alertType: 'IP_NOT_ALLOWED',
      sourceIp: clientIp,
      endpoint,
    });
    sendPlain(res, 403, 'ERROR: IP_NOT_ALLOWED');
    return null;
  }

  // Registered, enabled, allowlisted device -> generous backlog-safe rate limiter (600 req / 15 min)
  if (
    shouldEnforceAdmsRateLimit(req) &&
    !consumeRateBucket(
      registeredDeviceBuckets,
      `dev:${device.deviceId}`,
      REGISTERED_MAX_HITS,
      REGISTERED_WINDOW_MS
    )
  ) {
    await drainAndDiscardStream(req);
    sendPlain(res, 429, 'ERROR: RATE_LIMITED');
    return null;
  }

  return { device, clientIp };
}

// ============================================================================
// 1. DEVICE ADMS PUSH PROTOCOL ENDPOINTS (/iclock/*)
// ============================================================================

export const handleAdmsCdataGet = async (req: Request, res: Response): Promise<void> => {
  try {
    const auth = await authenticateAdmsDeviceRequest(req, res);
    if (!auth) return;

    const { lastStamp } = await biometricAdmsRepository.recordDeviceContact({
      companyId: auth.device.companyId,
      deviceId: auth.device.deviceId,
      clientIp: auth.clientIp,
    });

    sendPlain(res, 200, buildAdmsHandshakeResponse(auth.device.serialNumber, lastStamp));
  } catch (err) {
    console.error('[ADMS] GET /iclock/cdata error:', (err as any)?.message || err);
    sendPlain(res, 500, 'ERROR');
  }
};

export const handleAdmsCdataPost = async (req: Request, res: Response): Promise<void> => {
  try {
    const auth = await authenticateAdmsDeviceRequest(req, res);
    if (!auth) return;

    const table = extractQueryParam(req, 'table');
    const stamp = extractQueryParam(req, 'Stamp') || null;

    // Requirement #3 & #4: For ANY non-attendance upload (BIODATA, BIOPHOTO, ATTPHOTO,
    // USERPIC, OPERLOG, FACE, FP, etc.), stream-discard immediately (even if huge!),
    // never store or log templates/photos, and reply OK so the machine never gets stuck!
    if (!isAdmsAttendanceTable(table)) {
      await drainAndDiscardStream(req);
      await biometricAdmsRepository.recordDeviceContact({
        companyId: auth.device.companyId,
        deviceId: auth.device.deviceId,
        clientIp: auth.clientIp,
      });
      sendPlain(res, 200, 'OK');
      return;
    }

    // Attendance punch upload (ATTLOG / RTLOG) — generous 10 MB backlog limit
    const rawBody = await readAttlogTextStream(req, ADMS_MAX_ATTLOG_BYTES);

    const result = await biometricAdmsRepository.ingestAdmsAttlog({
      companyId: auth.device.companyId,
      deviceId: auth.device.deviceId,
      serialNumber: auth.device.serialNumber,
      deviceName: auth.device.deviceName,
      clientIp: auth.clientIp,
      stamp,
      rawBody,
    });

    // Reply success ONLY AFTER punches are committed to PostgreSQL!
    // Even if some lines were damaged, good lines are saved and bad lines recorded for HR -> reply OK.
    sendPlain(res, 200, `OK:${result.goodLines}`);
  } catch (err: any) {
    if (err instanceof BiometricAdmsError && err.statusCode === 413) {
      sendPlain(res, 413, 'ERROR: PAYLOAD_TOO_LARGE');
      return;
    }
    console.error('[ADMS] POST /iclock/cdata error:', err?.message || err);
    // Return 500 ONLY for real server/database errors so the device retries cleanly
    sendPlain(res, 500, 'ERROR');
  }
};

export const handleAdmsGetRequest = async (req: Request, res: Response): Promise<void> => {
  try {
    const auth = await authenticateAdmsDeviceRequest(req, res);
    if (!auth) return;

    await biometricAdmsRepository.recordDeviceContact({
      companyId: auth.device.companyId,
      deviceId: auth.device.deviceId,
      clientIp: auth.clientIp,
    });

    // Requirement #4: NEVER send commands to the biometric machine
    sendPlain(res, 200, 'OK');
  } catch (err) {
    console.error('[ADMS] GET /iclock/getrequest error:', (err as any)?.message || err);
    sendPlain(res, 500, 'ERROR');
  }
};

export const handleAdmsDeviceCmd = async (req: Request, res: Response): Promise<void> => {
  try {
    const auth = await authenticateAdmsDeviceRequest(req, res);
    if (!auth) return;

    await drainAndDiscardStream(req);
    await biometricAdmsRepository.recordDeviceContact({
      companyId: auth.device.companyId,
      deviceId: auth.device.deviceId,
      clientIp: auth.clientIp,
    });

    sendPlain(res, 200, 'OK');
  } catch (err) {
    console.error('[ADMS] POST /iclock/devicecmd error:', (err as any)?.message || err);
    sendPlain(res, 500, 'ERROR');
  }
};

// ============================================================================
// 2. HR / CEO ADMS DEVICE MANAGEMENT ENDPOINTS (/api/v1/biometric-sync/adms/*)
// ============================================================================

function assertHrOrCeo(req: Request, res: Response): boolean {
  const role = String(req.user?.role || '').trim().toLowerCase();
  if (!req.user || !HR_ADMIN_ROLES.has(role)) {
    res.status(403).json({
      success: false,
      error: {
        code: 'FORBIDDEN',
        message: 'Only CEO, HR, or Admin users can manage ADMS biometric devices.',
        details: [],
      },
    });
    return false;
  }
  return true;
}

function resolveCompanyId(req: Request): string {
  return req.tenant?.companyId || req.user?.company_id || req.user?.companyId || 'company-a';
}

function resolveActor(req: Request): string {
  return req.user?.employeeId || req.user?.email || req.user?.id || 'HR Admin';
}

export const listAdmsDevices = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeo(req, res)) return;
    const data = await biometricAdmsRepository.listDevices(resolveCompanyId(req));
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const registerAdmsDevice = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeo(req, res)) return;
    const parsed = createAdmsDeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.errors[0]?.message || 'Invalid ADMS device details.',
          details: [],
        },
      });
      return;
    }
    const data = await biometricAdmsRepository.registerDevice(
      resolveCompanyId(req),
      parsed.data,
      resolveActor(req)
    );
    res.status(201).json({ success: true, data });
  } catch (err) {
    if (err instanceof BiometricAdmsError) {
      res.status(err.statusCode).json({
        success: false,
        error: { code: err.code, message: err.message, details: [] },
      });
      return;
    }
    next(err);
  }
};

export const updateAdmsDevice = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeo(req, res)) return;
    const parsed = updateAdmsDeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.errors[0]?.message || 'Invalid ADMS device update.',
          details: [],
        },
      });
      return;
    }
    const deviceId = String(req.params.deviceId || '').trim();
    const data = await biometricAdmsRepository.updateDevice(
      resolveCompanyId(req),
      deviceId,
      parsed.data,
      resolveActor(req)
    );
    res.status(200).json({ success: true, data });
  } catch (err) {
    if (err instanceof BiometricAdmsError) {
      res.status(err.statusCode).json({
        success: false,
        error: { code: err.code, message: err.message, details: [] },
      });
      return;
    }
    next(err);
  }
};

export const deleteAdmsDevice = async (
  req: Request,
  res: Response,
  _next: NextFunction
): Promise<void> => {
  if (!assertHrOrCeo(req, res)) return;
  res.status(403).json({
    success: false,
    error: {
      code: 'SERIAL_RELEASE_SUPER_ADMIN_ONLY',
      message:
        'Only Platform Super Admin can release a biometric device serial number. You can disable the machine here, or contact Super Admin to release or move it.',
      details: [],
    },
  });
};

export const clearAdmsDeviceWarnings = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!assertHrOrCeo(req, res)) return;
    const deviceId = String(req.params.deviceId || '').trim();
    await biometricAdmsRepository.clearDeviceWarnings(resolveCompanyId(req), deviceId);
    res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
};
