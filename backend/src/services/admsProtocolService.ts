import { createHash } from 'node:crypto';
import type { Request } from 'express';
import {
  DEFAULT_ATTENDANCE_TIMEZONE,
} from './attendanceDayEngine.js';
import { parsePunchTimeAsiaKolkata } from './biometricSyncEngine.js';

export const ADMS_MAX_ATTLOG_BYTES = 10 * 1024 * 1024; // 10 MB (~150,000+ offline punch lines)
export const ADMS_CHUNK_SIZE = 500; // Chunk size per DB batch so 2,000+ punches never stall or get rejected
export const ADMS_FUTURE_SKEW_MINUTES = 15;
export const ADMS_MAX_AGE_DAYS = 30;
export const ADMS_MIN_VALID_YEAR = 2020;

export interface ParsedAdmsPunch {
  lineNumber: number;
  biometricCode: string;
  punchTimeRaw: string;
  punchInstant: Date;
  punchLocalDate: string;
  direction: string | null;
  verifyMode: string | null;
  sourceLogId: string;
}

export interface ParsedAdmsLineError {
  lineNumber: number;
  errorReason: string;
  lineSnippet: string;
}

export interface ParsedAdmsAttlogResult {
  punches: ParsedAdmsPunch[];
  errors: ParsedAdmsLineError[];
  totalLines: number;
}

export function normalizeAdmsSerial(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9._-]/g, '');
}

/**
 * Only ATTLOG / RTLOG are attendance punch tables.
 * Every other ADMS table (OPERLOG, BIODATA, BIOPHOTO, ATTPHOTO, USERPIC, FACE,
 * FP, FINGERTMP, USER, etc.) MUST be discarded without storing or logging.
 */
export function isAdmsAttendanceTable(tableParam: unknown): boolean {
  const norm = String(tableParam ?? '').trim().toUpperCase();
  return norm === 'ATTLOG' || norm === 'RTLOG';
}

export function normalizeIpAddress(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('::ffff:')) return s.slice(7);
  if (s === '::1') return '127.0.0.1';
  return s;
}

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const oct = Number(part);
    if (oct < 0 || oct > 255) return null;
    num = (num << 8) | oct;
  }
  return num >>> 0;
}

function isIpv4InCidr(ip: string, cidr: string): boolean {
  const [net, prefixStr] = cidr.split('/');
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  const ipNum = ipv4ToUint32(ip);
  const netNum = ipv4ToUint32(net);
  if (ipNum === null || netNum === null) return false;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

export function isPrivateDockerOrInternalProxyIp(ip: string): boolean {
  const clean = normalizeIpAddress(ip);
  if (!clean) return false;
  return (
    isIpv4InCidr(clean, '10.0.0.0/8') ||
    isIpv4InCidr(clean, '172.16.0.0/12') ||
    isIpv4InCidr(clean, '192.168.0.0/16') ||
    isIpv4InCidr(clean, '169.254.0.0/16')
  );
}

export function isLoopbackIp(ip: string): boolean {
  const clean = normalizeIpAddress(ip);
  return clean === '127.0.0.1' || clean === '::1' || isIpv4InCidr(clean, '127.0.0.0/8');
}

function getConfiguredTrustedProxies(): string[] {
  const raw = String(process.env.ADMS_TRUSTED_PROXY_IPS || '').trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((x) => normalizeIpAddress(x))
    .filter(Boolean);
}

/**
 * Resolves the real client IP safely behind Nginx without trusting client-spoofed
 * X-Forwarded-For / X-Real-IP headers:
 *
 * 1. Inspects the actual TCP socket peer (`req.socket.remoteAddress`).
 * 2. Only honors proxy-appended `X-Forwarded-For` when the immediate TCP peer is
 *    a trusted reverse proxy (private Docker bridge RFC1918 IP, or explicitly listed
 *    in `ADMS_TRUSTED_PROXY_IPS`). Direct connections from public IPs or local
 *    unproxied clients (`127.0.0.1` unless explicitly configured as a trusted proxy)
 *    IGNORE any client-supplied `X-Forwarded-For` / `X-Real-IP` headers completely.
 * 3. When behind trusted Nginx hop(s), walks `X-Forwarded-For` strictly from
 *    RIGHT to LEFT, skipping trusted proxy hops (private/loopback/configured proxies),
 *    and returns the FIRST untrusted IP from the right — making any fake IP prepended
 *    by the client on the left completely ineffective.
 */
export function resolveTrustedAdmsClientIp(
  req: Pick<Request, 'headers' | 'socket'>,
  options?: { trustedProxyIps?: string[]; overrideSocketIp?: string }
): string {
  const socketIp = normalizeIpAddress(
    options?.overrideSocketIp ?? req.socket?.remoteAddress ?? ''
  );
  const explicitTrusted = options?.trustedProxyIps ?? getConfiguredTrustedProxies();

  const isExplicitTrusted = (ip: string): boolean =>
    explicitTrusted.some((entry) =>
      entry.includes('/') ? isIpv4InCidr(ip, entry) : normalizeIpAddress(entry) === ip
    );

  const isImmediatePeerTrustedProxy =
    isPrivateDockerOrInternalProxyIp(socketIp) || isExplicitTrusted(socketIp);

  if (!isImmediatePeerTrustedProxy) {
    // Immediate TCP peer is NOT a trusted reverse proxy -> never trust client-supplied headers!
    return socketIp || 'unknown';
  }

  const rawXff = req.headers['x-forwarded-for'];
  const xffStr = Array.isArray(rawXff) ? rawXff.join(',') : String(rawXff || '');
  const hops = xffStr
    .split(',')
    .map((h) => normalizeIpAddress(h))
    .filter(Boolean);

  // Walk strictly right-to-left: Nginx appends the real remote peer at the right end.
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i];
    const isHopTrustedProxy =
      isPrivateDockerOrInternalProxyIp(hop) ||
      isLoopbackIp(hop) ||
      isExplicitTrusted(hop);
    if (!isHopTrustedProxy) {
      return hop;
    }
  }

  // Fallback to rightmost hop if every hop was an internal LAN/VPN IP
  if (hops.length > 0) {
    return hops[hops.length - 1];
  }

  return socketIp || 'unknown';
}

export function isIpAllowedByAllowlist(clientIp: string, allowedIps?: string[] | null): boolean {
  if (!allowedIps || allowedIps.length === 0) return true;
  const cleanClient = normalizeIpAddress(clientIp);
  if (!cleanClient || cleanClient === 'unknown') return false;

  for (const rawEntry of allowedIps) {
    const entry = normalizeIpAddress(rawEntry);
    if (!entry) continue;
    if (entry.includes('/')) {
      if (isIpv4InCidr(cleanClient, entry)) return true;
    } else if (entry.toLowerCase() === cleanClient.toLowerCase()) {
      return true;
    }
  }
  return false;
}

export function sanitizeAdmsErrorSnippet(line: string): string {
  // Keep printable ASCII only, collapse whitespace, cap at 200 chars (never logs binary/photos)
  return String(line || '')
    .replace(/[^\x20-\x7E\t]/g, '?')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function mapAdmsStatusCodeToDirection(statusRaw?: string): string | null {
  const s = String(statusRaw ?? '').trim();
  if (!s) return null;
  const low = s.toLowerCase();
  // eSSL / ZKTeco face terminals (e.g. AiFace Uranus) send 255 for automatic/unspecified punch state
  if (s === '255' || low === 'auto' || low === 'none' || low === 'null') return null;
  if (s === '0' || s === '4' || low === 'in') return 'IN';
  if (s === '1' || s === '5' || low === 'out') return 'OUT';
  return s.slice(0, 32);
}

/**
 * Parses an eSSL / ZKTeco ATTLOG (or RTLOG) plain-text body line by line.
 * Never aborts on a single damaged line: collects all valid punches in `punches[]`
 * and records malformed lines in `errors[]` for HR review so the machine never stalls.
 */
export function parseAdmsAttlogBody(
  rawBody: string,
  serialNumber: string,
  timeZone: string = DEFAULT_ATTENDANCE_TIMEZONE
): ParsedAdmsAttlogResult {
  const cleanSerial = normalizeAdmsSerial(serialNumber);
  const lines = String(rawBody || '').split(/\r?\n/);
  const punches: ParsedAdmsPunch[] = [];
  const errors: ParsedAdmsLineError[] = [];
  let nonEmptyCount = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    nonEmptyCount += 1;
    const lineNumber = idx + 1;

    // Ignore non-attendance command/header lines if firmware mixes them in
    const upperStart = trimmed.slice(0, 12).toUpperCase();
    if (
      upperStart.startsWith('OPLOG ') ||
      upperStart.startsWith('USER ') ||
      upperStart.startsWith('FP ') ||
      upperStart.startsWith('FACE ') ||
      upperStart.startsWith('BIODATA ') ||
      upperStart.startsWith('BIOPHOTO ') ||
      upperStart.startsWith('USERPIC ')
    ) {
      continue;
    }

    let pin = '';
    let timeStr = '';
    let statusRaw = '';
    let verifyRaw = '';

    // Support RTLOG key=value format (e.g. PIN=101\tTime=2026-12-28 09:05:12\tStatus=0)
    if (trimmed.includes('=') && /(^|\t)PIN=/i.test(trimmed)) {
      const kv: Record<string, string> = {};
      for (const part of trimmed.split('\t')) {
        const eq = part.indexOf('=');
        if (eq > 0) {
          kv[part.slice(0, eq).trim().toUpperCase()] = part.slice(eq + 1).trim();
        }
      }
      pin = kv['PIN'] || kv['USERID'] || '';
      timeStr = kv['TIME'] || kv['DATETIME'] || '';
      statusRaw = kv['STATUS'] || kv['INOUTSTATUS'] || '';
      verifyRaw = kv['VERIFY'] || kv['VERIFYTYPE'] || '';
    } else {
      // Standard ADMS ATTLOG tab-separated format:
      // <PIN>\t<YYYY-MM-DD HH:MM:SS>\t<Status>\t<Verify>\t<WorkCode>...
      let cols = rawLine.split('\t').map((c) => c.trim());
      if (cols.length < 2) {
        // Fallback: some firmware builds separate PIN and date/time by spaces
        const spaceMatch = /^([^\s]+)\s+(\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}(?::\d{2})?)(?:\s+(\S+))?(?:\s+(\S+))?/.exec(trimmed);
        if (spaceMatch) {
          cols = [spaceMatch[1], spaceMatch[2], spaceMatch[3] || '', spaceMatch[4] || ''];
        }
      }
      if (cols.length < 2) {
        errors.push({
          lineNumber,
          errorReason: 'Malformed ATTLOG line: expected at least employee code and timestamp.',
          lineSnippet: sanitizeAdmsErrorSnippet(trimmed),
        });
        continue;
      }
      pin = cols[0] || '';
      timeStr = cols[1] || '';
      statusRaw = cols[2] || '';
      verifyRaw = cols[3] || '';
    }

    if (!pin || pin.length > 64 || /[\x00-\x1F]/.test(pin)) {
      errors.push({
        lineNumber,
        errorReason: 'Invalid or missing biometric employee code.',
        lineSnippet: sanitizeAdmsErrorSnippet(trimmed),
      });
      continue;
    }

    if (!timeStr) {
      errors.push({
        lineNumber,
        errorReason: 'Missing punch timestamp.',
        lineSnippet: sanitizeAdmsErrorSnippet(trimmed),
      });
      continue;
    }

    // Strict calendar date validation before parsing (rejects impossible dates like 2026-02-31 or 2026-99-99)
    const ymdCheck = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(timeStr);
    if (ymdCheck) {
      const yr = Number(ymdCheck[1]);
      const mo = Number(ymdCheck[2]);
      const dy = Number(ymdCheck[3]);
      const hr = Number(ymdCheck[4]);
      const mi = Number(ymdCheck[5]);
      const se = Number(ymdCheck[6] || '0');
      const probe = new Date(Date.UTC(yr, mo - 1, dy));
      const calendarValid =
        mo >= 1 &&
        mo <= 12 &&
        dy >= 1 &&
        dy <= 31 &&
        hr >= 0 &&
        hr <= 23 &&
        mi >= 0 &&
        mi <= 59 &&
        se >= 0 &&
        se <= 59 &&
        probe.getUTCFullYear() === yr &&
        probe.getUTCMonth() === mo - 1 &&
        probe.getUTCDate() === dy;
      if (!calendarValid) {
        errors.push({
          lineNumber,
          errorReason: `Invalid calendar date/time '${timeStr.slice(0, 32)}'.`,
          lineSnippet: sanitizeAdmsErrorSnippet(trimmed),
        });
        continue;
      }
    }

    let parsed;
    try {
      parsed = parsePunchTimeAsiaKolkata(timeStr, timeZone);
    } catch (e: any) {
      errors.push({
        lineNumber,
        errorReason: `Unparseable punch timestamp: ${e?.message || 'invalid format'}`,
        lineSnippet: sanitizeAdmsErrorSnippet(trimmed),
      });
      continue;
    }

    const dedupeKey = `${cleanSerial}|${pin.toLowerCase()}|${parsed.instant.toISOString()}`;
    const sourceLogId = createHash('sha256').update(dedupeKey).digest('hex');

    punches.push({
      lineNumber,
      biometricCode: pin,
      punchTimeRaw: timeStr,
      punchInstant: parsed.instant,
      punchLocalDate: parsed.localDateStr,
      direction: mapAdmsStatusCodeToDirection(statusRaw),
      verifyMode: verifyRaw ? verifyRaw.slice(0, 32) : null,
      sourceLogId,
    });
  }

  return {
    punches,
    errors,
    totalLines: nonEmptyCount,
  };
}

export interface AdmsClockEvaluation {
  flagged: boolean;
  warningMessage: string | null;
}

/**
 * Flags ADMS punches with a wrong, future, or > 30-day-old clock timestamp
 * for HR review with a clear "Check machine clock" warning (Requirements #6 & #7).
 */
export function evaluateAdmsPunchClock(
  punchInstant: Date,
  punchLocalDate: string,
  nowInstant: Date = new Date()
): AdmsClockEvaluation {
  const year = Number(punchLocalDate.slice(0, 4));
  if (!Number.isFinite(year) || year < ADMS_MIN_VALID_YEAR) {
    return {
      flagged: true,
      warningMessage: `Check machine clock: Punch date (${punchLocalDate}) has an invalid year — held for HR review.`,
    };
  }

  const diffMs = punchInstant.getTime() - nowInstant.getTime();
  if (diffMs > ADMS_FUTURE_SKEW_MINUTES * 60_000) {
    return {
      flagged: true,
      warningMessage: `Check machine clock: Punch timestamp (${punchLocalDate}) is in the future — held for HR review.`,
    };
  }

  const ageMs = nowInstant.getTime() - punchInstant.getTime();
  if (ageMs > ADMS_MAX_AGE_DAYS * 24 * 60 * 60 * 1000) {
    const ageDays = Math.floor(ageMs / (24 * 60 * 60 * 1000));
    return {
      flagged: true,
      warningMessage: `Check machine clock: Punch is ${ageDays} days old (${punchLocalDate}, older than ${ADMS_MAX_AGE_DAYS} days) — held for HR review.`,
    };
  }

  return { flagged: false, warningMessage: null };
}

/**
 * Standard eSSL / ZKTeco ADMS handshake configuration reply.
 * Requests ATTLOG only (high OpStamp/PhotoStamp + TransFlag=1000000000)
 * so terminals avoid pushing fingerprint/face templates or photos.
 */
export function buildAdmsHandshakeResponse(serialNumber: string, lastStamp?: string | null): string {
  const cleanSn = normalizeAdmsSerial(serialNumber);
  const stamp = lastStamp && /^\d+$/.test(lastStamp) ? lastStamp : '0';
  return [
    `GET OPTION FROM: ${cleanSn}`,
    `Stamp=${stamp}`,
    `ATTLOGStamp=${stamp}`,
    'OpStamp=9999999999',
    'OPERLOGStamp=9999999999',
    'PhotoStamp=9999999999',
    'ATTPHOTOStamp=9999999999',
    'ErrorDelay=60',
    'Delay=30',
    'TransTimes=00:00;14:05',
    'TransInterval=1',
    'TransFlag=1000000000',
    'TimeZone=330',
    'Realtime=1',
    'Encrypt=0',
    '',
  ].join('\n');
}
