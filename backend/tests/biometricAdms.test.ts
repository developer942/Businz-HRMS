import { describe, it, expect } from 'vitest';
import {
  buildAdmsHandshakeResponse,
  evaluateAdmsPunchClock,
  isAdmsAttendanceTable,
  isIpAllowedByAllowlist,
  parseAdmsAttlogBody,
  resolveTrustedAdmsClientIp,
} from '../src/services/admsProtocolService.js';

describe('ADMS Protocol Parser, Clock Guard, and Safe Real IP Resolver', () => {
  it('parses good ATTLOG/RTLOG lines and isolates damaged lines without aborting the batch', () => {
    const body = [
      '101\t2026-12-28 09:02:15\t0\t15\t0\t0',
      'CORRUPT_BROKEN_LINE_WITHOUT_TIMESTAMP',
      '102\t2026-02-31 09:00:00\t0\t15', // Impossible calendar date (Feb 31)
      'PIN=103\tTime=2026-12-28 18:10:00\tStatus=1\tVerify=15',
      '104\t2026-12-28 09:15:00\t0\t1',
    ].join('\n');

    const res = parseAdmsAttlogBody(body, 'URANUS-001');
    expect(res.punches).toHaveLength(3);
    expect(res.errors).toHaveLength(2);
    expect(res.punches[0].biometricCode).toBe('101');
    expect(res.punches[0].punchLocalDate).toBe('2026-12-28');
    expect(res.punches[0].punchInstant.toISOString()).toBe('2026-12-28T03:32:15.000Z');
    expect(res.punches[0].direction).toBe('IN');
    expect(res.punches[1].biometricCode).toBe('103');
    expect(res.punches[1].direction).toBe('OUT');
    expect(res.punches[2].biometricCode).toBe('104');
    expect(res.errors[0].lineNumber).toBe(2);
    expect(res.errors[1].lineNumber).toBe(3);
  });

  it('allows only ATTLOG/RTLOG as attendance tables and discards templates/photos', () => {
    expect(isAdmsAttendanceTable('ATTLOG')).toBe(true);
    expect(isAdmsAttendanceTable('attlog')).toBe(true);
    expect(isAdmsAttendanceTable('RTLOG')).toBe(true);

    for (const nonAtt of ['OPERLOG', 'BIODATA', 'BIOPHOTO', 'ATTPHOTO', 'USERPIC', 'FACE', 'FP', 'USER', '']) {
      expect(isAdmsAttendanceTable(nonAtt)).toBe(false);
    }
  });

  it('flags future punches, invalid old years, and punches older than 30 days with "Check machine clock"', () => {
    const now = new Date('2026-12-28T09:00:00.000Z'); // 14:30 IST

    // Valid punch today (5 hours ago)
    const todayPunch = new Date('2026-12-28T04:00:00.000Z');
    expect(evaluateAdmsPunchClock(todayPunch, '2026-12-28', now).flagged).toBe(false);

    // Valid punch 10 days ago (offline backlog within 30 days)
    const tenDaysAgo = new Date('2026-12-18T04:00:00.000Z');
    expect(evaluateAdmsPunchClock(tenDaysAgo, '2026-12-18', now).flagged).toBe(false);

    // Future punch (+2 hours) -> flagged
    const futurePunch = new Date('2026-12-28T11:00:00.000Z');
    const futRes = evaluateAdmsPunchClock(futurePunch, '2026-12-28', now);
    expect(futRes.flagged).toBe(true);
    expect(futRes.warningMessage).toMatch(/Check machine clock.*future/i);

    // Battery reset year 2000 -> flagged
    const year2000 = new Date('2000-01-01T03:30:00.000Z');
    const y2kRes = evaluateAdmsPunchClock(year2000, '2000-01-01', now);
    expect(y2kRes.flagged).toBe(true);
    expect(y2kRes.warningMessage).toMatch(/Check machine clock/i);

    // 45 days old (> 30 days) -> flagged with Check machine clock!
    const old45 = new Date('2026-11-13T04:00:00.000Z');
    const oldRes = evaluateAdmsPunchClock(old45, '2026-11-13', now);
    expect(oldRes.flagged).toBe(true);
    expect(oldRes.warningMessage).toMatch(/Check machine clock.*older than 30 days/i);
  });

  it('never trusts client-spoofed X-Forwarded-For / X-Real-IP headers (direct or behind Nginx)', () => {
    const allowlist = ['203.0.113.10'];

    // 1. Direct client connecting on loopback (not a trusted proxy) sending fake XFF -> IGNORED!
    const directLoopbackIp = resolveTrustedAdmsClientIp(
      {
        socket: { remoteAddress: '::ffff:127.0.0.1' } as any,
        headers: {
          'x-forwarded-for': '203.0.113.10',
          'x-real-ip': '203.0.113.10',
        },
      },
      { trustedProxyIps: [] }
    );
    expect(directLoopbackIp).toBe('127.0.0.1');
    expect(isIpAllowedByAllowlist(directLoopbackIp, allowlist)).toBe(false);

    // 2. Direct public attacker sending fake XFF -> IGNORED!
    const directPublicIp = resolveTrustedAdmsClientIp(
      {
        socket: { remoteAddress: '198.51.100.77' } as any,
        headers: {
          'x-forwarded-for': '203.0.113.10',
          'x-real-ip': '203.0.113.10',
        },
      },
      { trustedProxyIps: [] }
    );
    expect(directPublicIp).toBe('198.51.100.77');
    expect(isIpAllowedByAllowlist(directPublicIp, allowlist)).toBe(false);

    // 3. Behind Docker Nginx (172.18.0.5) where attacker prepended fake XFF:
    //    Host Nginx appended attacker real IP 198.51.100.77, container Nginx appended 172.18.0.1
    const behindNginxSpoof = resolveTrustedAdmsClientIp({
      socket: { remoteAddress: '::ffff:172.18.0.5' } as any,
      headers: {
        'x-forwarded-for': '203.0.113.10, 198.51.100.77, 172.18.0.1',
        'x-real-ip': '203.0.113.10',
      },
    });
    expect(behindNginxSpoof).toBe('198.51.100.77');
    expect(isIpAllowedByAllowlist(behindNginxSpoof, allowlist)).toBe(false);

    // 4. Legitimate office terminal behind Nginx (real IP 203.0.113.10) -> ALLOWED!
    const legitBehindNginx = resolveTrustedAdmsClientIp({
      socket: { remoteAddress: '::ffff:172.18.0.5' } as any,
      headers: {
        'x-forwarded-for': '203.0.113.10, 172.18.0.1',
      },
    });
    expect(legitBehindNginx).toBe('203.0.113.10');
    expect(isIpAllowedByAllowlist(legitBehindNginx, ['203.0.113.0/24'])).toBe(true);
  });

  it('builds a safe ADMS handshake response instructing ATTLOG-only sync', () => {
    const text = buildAdmsHandshakeResponse('URANUS-999', '1700000000');
    expect(text).toContain('GET OPTION FROM: URANUS-999');
    expect(text).toContain('Stamp=1700000000');
    expect(text).toContain('OpStamp=9999999999');
    expect(text).toContain('PhotoStamp=9999999999');
    expect(text).toContain('TransFlag=1000000000');
    expect(text).toContain('TimeZone=330');
  });
});
