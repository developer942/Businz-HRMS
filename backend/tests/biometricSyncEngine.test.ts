import { describe, it, expect } from 'vitest';
import {
  BIOMETRIC_SYNC_KEY_PREFIX,
  buildBiometricAutoMatchPreview,
  computeMergedDayPunches,
  evaluateProvisionalBiometricCheckout,
  extractSuggestedBiometricCode,
  formatPunchSourceDisplay,
  generateBiometricSyncSecretKey,
  hashBiometricSyncSecretKey,
  isBeforeSyncStartDate,
  parsePunchTimeAsiaKolkata,
  resolveBiometricShiftDate,
} from '../src/services/biometricSyncEngine.js';
import { resolveProvisionalBiometricCheckout } from '../../frontend/src/utils/biometricCheckoutDisplay.js';
import {
  assertAttendanceTransition,
  getAttendanceState,
} from '../src/services/attendanceStateMachine.js';
import { evaluateBackendShiftAttendance } from '../src/services/shiftAttendanceEngine.js';
import {
  MAX_BIOMETRIC_BATCH_SIZE,
  biometricAutoMatchApplySchema,
  biometricBatchIngestSchema,
  biometricSyncSettingsUpdateSchema,
} from '../src/validators/biometricSyncValidators.js';
import type { AttendanceLogRecord, ShiftRecord } from '../src/types/hrms.js';

const DAY_SHIFT: ShiftRecord = {
  id: 'shift-day',
  shiftName: 'General Day Shift',
  startTime: '09:00',
  endTime: '18:00',
  breakDurationMins: 60,
  workingHours: 8,
  gracePeriodMins: 15,
  color: '#0E7490',
};

const NIGHT_SHIFT: ShiftRecord = {
  id: 'shift-night',
  shiftName: 'Night Shift',
  startTime: '22:00',
  endTime: '07:00',
  breakDurationMins: 60,
  workingHours: 8,
  gracePeriodMins: 15,
  color: '#1E293B',
};

describe('Biometric Sync Engine (Part A + Part C)', () => {
  it('generates >= 32-byte random keys and deterministic SHA-256 hashes', () => {
    const k1 = generateBiometricSyncSecretKey();
    const k2 = generateBiometricSyncSecretKey();

    expect(k1.rawKey.startsWith(BIOMETRIC_SYNC_KEY_PREFIX)).toBe(true);
    // Prefix (9 chars) + 64 hex chars (32 random bytes) = 73 chars
    expect(k1.rawKey.length).toBeGreaterThanOrEqual(73);
    expect(k1.rawKey).not.toBe(k2.rawKey);
    expect(k1.keyHash).toHaveLength(64);
    expect(k1.keyHash).toBe(hashBiometricSyncSecretKey(k1.rawKey));
    expect(k1.keyHash).not.toBe(k2.keyHash);
    expect(k1.keyPrefix.length).toBeLessThanOrEqual(16);
  });

  it('parses naive timestamps strictly as Asia/Kolkata (+05:30) and preserves ISO offsets', () => {
    const naive = parsePunchTimeAsiaKolkata('2026-12-26 09:05:12');
    expect(naive.instant.toISOString()).toBe('2026-12-26T03:35:12.000Z');
    expect(naive.localDateStr).toBe('2026-12-26');

    const dmy = parsePunchTimeAsiaKolkata('26/12/2026 22:15:00');
    expect(dmy.instant.toISOString()).toBe('2026-12-26T16:45:00.000Z');
    expect(dmy.localDateStr).toBe('2026-12-26');

    const explicitUtc = parsePunchTimeAsiaKolkata('2026-12-26T03:35:12.000Z');
    expect(explicitUtc.localDateStr).toBe('2026-12-26');
    expect(explicitUtc.wallClockDate.getHours()).toBe(9);
    expect(explicitUtc.wallClockDate.getMinutes()).toBe(5);
  });

  it('resolves shift_date accurately for day shifts, after-midnight overtime, night shifts, and late punches', () => {
    // Normal morning punch
    const morning = parsePunchTimeAsiaKolkata('2026-12-26 09:02:00').instant;
    expect(
      resolveBiometricShiftDate({ punchInstant: morning, assignedShiftToday: DAY_SHIFT })
    ).toBe('2026-12-26');

    // Late night punch at 01:30 AM IST (before 05:00 AM attendance day cutoff) -> previous shift date
    const afterMidnight = parsePunchTimeAsiaKolkata('2026-12-27 01:30:00').instant;
    expect(
      resolveBiometricShiftDate({
        punchInstant: afterMidnight,
        assignedShiftToday: DAY_SHIFT,
        assignedShiftYesterday: DAY_SHIFT,
      })
    ).toBe('2026-12-26');

    // Night shift (22:00 -> 07:00): check-in at 21:55 on Dec 26 -> 2026-12-26
    const nightIn = parsePunchTimeAsiaKolkata('2026-12-26 21:55:00').instant;
    expect(
      resolveBiometricShiftDate({
        punchInstant: nightIn,
        assignedShiftToday: NIGHT_SHIFT,
        assignedShiftYesterday: NIGHT_SHIFT,
      })
    ).toBe('2026-12-26');

    // Night shift check-out at 07:15 AM on Dec 27 (past 05:00 AM cutoff, within 09:00 AM overnight grace) -> STILL 2026-12-26
    const nightOut = parsePunchTimeAsiaKolkata('2026-12-27 07:15:00').instant;
    expect(
      resolveBiometricShiftDate({
        punchInstant: nightOut,
        assignedShiftToday: NIGHT_SHIFT,
        assignedShiftYesterday: NIGHT_SHIFT,
      })
    ).toBe('2026-12-26');
  });

  it('ignores accidental biometric double-tap within configured gap and keeps check-out null', () => {
    const p1 = parsePunchTimeAsiaKolkata('2026-12-26 09:00:05').instant;
    const p2 = parsePunchTimeAsiaKolkata('2026-12-26 09:01:40').instant; // 1m35s (< 2m)

    const merged = computeMergedDayPunches({
      punches: [
        { id: 'bio-1', source: 'Biometric', punchRole: 'AUTO', instant: p1 },
        { id: 'bio-2', source: 'Biometric', punchRole: 'AUTO', instant: p2 },
      ],
      doubleTapGapMinutes: 2,
    });

    expect(merged.checkIn?.toISOString()).toBe(p1.toISOString());
    expect(merged.checkInSource).toBe('Biometric');
    expect(merged.checkOut).toBeNull();
    expect(merged.checkOutProvisional).toBe(false);
    expect(merged.doubleTapSkippedIds).toEqual(['bio-2']);

    // Custom company setting (5 minutes): 4 min scan is also treated as double-tap
    const p3 = parsePunchTimeAsiaKolkata('2026-12-26 09:04:00').instant;
    const merged5m = computeMergedDayPunches({
      punches: [
        { id: 'bio-1', source: 'Biometric', punchRole: 'AUTO', instant: p1 },
        { id: 'bio-3', source: 'Biometric', punchRole: 'AUTO', instant: p3 },
      ],
      doubleTapGapMinutes: 5,
    });
    expect(merged5m.checkOut).toBeNull();
    expect(merged5m.doubleTapSkippedIds).toEqual(['bio-3']);
  });

  it('keeps biometric check-out provisional and merges Mobile + Biometric on same day cleanly', () => {
    const bioIn = parsePunchTimeAsiaKolkata('2026-12-26 09:00:00').instant;
    const bioLunch = parsePunchTimeAsiaKolkata('2026-12-26 13:00:00').instant;
    const mobOut = parsePunchTimeAsiaKolkata('2026-12-26 18:00:00').instant;
    const bioGateLate = parsePunchTimeAsiaKolkata('2026-12-26 18:12:00').instant;

    // 1. After lunch scan -> provisional biometric checkout
    const afterLunch = computeMergedDayPunches({
      punches: [
        { id: 'b1', source: 'Biometric', punchRole: 'AUTO', instant: bioIn },
        { id: 'b2', source: 'Biometric', punchRole: 'AUTO', instant: bioLunch },
      ],
      doubleTapGapMinutes: 2,
    });
    expect(afterLunch.checkIn?.toISOString()).toBe(bioIn.toISOString());
    expect(afterLunch.checkOut?.toISOString()).toBe(bioLunch.toISOString());
    expect(afterLunch.checkOutSource).toBe('Biometric');
    expect(afterLunch.checkOutProvisional).toBe(true);

    // 2. Later mobile punch-out at 18:00 overrides provisional lunch scan
    const afterMobOut = computeMergedDayPunches({
      punches: [
        { id: 'b1', source: 'Biometric', punchRole: 'AUTO', instant: bioIn },
        { id: 'b2', source: 'Biometric', punchRole: 'AUTO', instant: bioLunch },
        { id: 'm1', source: 'Mobile', punchRole: 'OUT', instant: mobOut },
      ],
      doubleTapGapMinutes: 2,
    });
    expect(afterMobOut.checkIn?.toISOString()).toBe(bioIn.toISOString());
    expect(afterMobOut.checkInSource).toBe('Biometric');
    expect(afterMobOut.checkOut?.toISOString()).toBe(mobOut.toISOString());
    expect(afterMobOut.checkOutSource).toBe('Mobile');
    expect(afterMobOut.checkOutProvisional).toBe(false);
    expect(afterMobOut.hasMobilePunch).toBe(true);
    expect(afterMobOut.hasBiometricPunch).toBe(true);

    // 3. Even later biometric exit scan at 18:12 advances check-out to latest punch
    const afterGate = computeMergedDayPunches({
      punches: [
        { id: 'b1', source: 'Biometric', punchRole: 'AUTO', instant: bioIn },
        { id: 'b2', source: 'Biometric', punchRole: 'AUTO', instant: bioLunch },
        { id: 'm1', source: 'Mobile', punchRole: 'OUT', instant: mobOut },
        { id: 'b3', source: 'Biometric', punchRole: 'AUTO', instant: bioGateLate },
      ],
      doubleTapGapMinutes: 2,
    });
    expect(afterGate.checkOut?.toISOString()).toBe(bioGateLate.toISOString());
    expect(afterGate.checkOutSource).toBe('Biometric');
    expect(afterGate.checkOutProvisional).toBe(true);
  });

  it('does not turn an explicit Mobile IN punch after an earlier Biometric scan into a fake check-out', () => {
    const bioIn = parsePunchTimeAsiaKolkata('2026-12-26 09:00:00').instant;
    const mobIn = parsePunchTimeAsiaKolkata('2026-12-26 09:05:00').instant;
    const merged = computeMergedDayPunches({
      punches: [
        { id: 'b1', source: 'Biometric', punchRole: 'AUTO', instant: bioIn },
        { id: 'm1', source: 'Mobile', punchRole: 'IN', instant: mobIn },
      ],
      doubleTapGapMinutes: 2,
    });
    expect(merged.checkIn?.toISOString()).toBe(bioIn.toISOString());
    expect(merged.checkOut).toBeNull();
  });

  it('allows mobile punch-out after provisional biometric check-out while keeping 60-min mobile rule', () => {
    const checkIn = parsePunchTimeAsiaKolkata('2026-12-26 09:00:00').instant;
    const earlyBioOut = parsePunchTimeAsiaKolkata('2026-12-26 09:20:00').instant;
    const at930 = parsePunchTimeAsiaKolkata('2026-12-26 09:30:00').instant;
    const at1800 = parsePunchTimeAsiaKolkata('2026-12-26 18:00:00').instant;

    const provisionalRow = {
      check_in: checkIn,
      check_out: earlyBioOut,
      check_out_provisional: true,
    };

    // At 09:30 (30 min after check-in), existing 60-minute mobile rule STILL blocks mobile Punch Out!
    expect(getAttendanceState(provisionalRow, at930)).toBe('CHECKED_IN');
    expect(() =>
      assertAttendanceTransition({
        type: 'OUT',
        row: provisionalRow,
        serverNow: at930,
        newPhotoFingerprint: 'photo-2',
        checkInPhotoFingerprint: 'photo-1',
      })
    ).toThrow(/Punch Out available at/i);

    // At 18:00 (> 60 min after check-in), mobile Punch Out is ALLOWED despite provisional biometric check-out!
    expect(getAttendanceState(provisionalRow, at1800)).toBe('CHECK_OUT_AVAILABLE');
    expect(
      assertAttendanceTransition({
        type: 'OUT',
        row: provisionalRow,
        serverNow: at1800,
        newPhotoFingerprint: 'photo-2',
        checkInPhotoFingerprint: 'photo-1',
      })
    ).toBe('CHECKED_OUT');

    // Non-provisional (final mobile) check-out still blocks duplicate mobile check-out as before
    const finalMobileRow = {
      check_in: checkIn,
      check_out: at1800,
      check_out_provisional: false,
    };
    expect(getAttendanceState(finalMobileRow, at1800)).toBe('CHECKED_OUT');
  });

  it('keeps shift-status open for Punch Out on existing mobile APK when check-out is provisional biometric', () => {
    const provisionalLog: AttendanceLogRecord = {
      id: 'att-1',
      employeeId: 'EMP-101',
      date: '2026-12-26',
      shiftDate: '2026-12-26',
      checkIn: '09:00 AM',
      checkOut: '01:05 PM',
      checkInSource: 'Biometric',
      checkOutSource: 'Biometric',
      checkOutProvisional: true,
      workingHours: 4.08,
      status: 'Present',
      method: 'Biometric',
      inGeofence: true,
    };

    const nowWall = new Date(2026, 11, 26, 17, 45, 0); // 05:45 PM IST
    const evalRes = evaluateBackendShiftAttendance({
      employeeId: 'EMP-101',
      assignedShift: DAY_SHIFT,
      attendanceLogs: [provisionalLog],
      now: nowWall,
      timeZone: 'Asia/Kolkata',
    });

    // Existing APK checks state / canCheckOut / activeAttendance.checkOut
    expect(evalRes.state).toBe('CHECKED_IN');
    expect(evalRes.canCheckOut).toBe(true);
    expect(evalRes.canCheckIn).toBe(false);
    expect(evalRes.activeAttendance?.checkOut).toBeUndefined();
    expect(evalRes.provisionalCheckOut).toBe('01:05 PM');
    expect(evalRes.provisionalCheckOutSource).toBe('Biometric');
  });

  it('enforces sync start date, source display labels, batch limit, and rejects companyId in request body', () => {
    expect(isBeforeSyncStartDate('2026-12-25', '2026-12-26')).toBe(true);
    expect(isBeforeSyncStartDate('2026-12-26', '2026-12-26')).toBe(false);
    expect(isBeforeSyncStartDate('2026-12-27', '2026-12-26')).toBe(false);

    expect(formatPunchSourceDisplay({ checkInSource: 'Biometric', checkOutSource: 'Mobile' })).toBe('Mobile + Biometric');
    expect(formatPunchSourceDisplay({ checkInSource: 'Biometric', checkOutSource: 'Biometric' })).toBe('Biometric');
    expect(formatPunchSourceDisplay({ checkInSource: 'Mobile', checkOutSource: 'Mobile' })).toBe('Mobile');

    // Rejects unknown companyId field (.strict())
    const spoofed = biometricBatchIngestSchema.safeParse({
      companyId: 'company-b',
      punches: [
        {
          sourceTable: 'DeviceLogs_12_2026',
          sourceLogId: '1',
          biometricCode: '101',
          punchTime: '2026-12-26 09:00:00',
        },
      ],
    });
    expect(spoofed.success).toBe(false);

    // Rejects batches > MAX_BIOMETRIC_BATCH_SIZE (500)
    const oversized = biometricBatchIngestSchema.safeParse({
      punches: Array.from({ length: MAX_BIOMETRIC_BATCH_SIZE + 1 }, (_, i) => ({
        sourceTable: 'DeviceLogs_12_2026',
        sourceLogId: String(i + 1),
        biometricCode: '101',
        punchTime: '2026-12-26 09:00:00',
      })),
    });
    expect(oversized.success).toBe(false);

    // Rejects invalid double-tap gap
    expect(biometricSyncSettingsUpdateSchema.safeParse({ doubleTapGapMinutes: -1 }).success).toBe(false);
    expect(biometricSyncSettingsUpdateSchema.safeParse({ doubleTapGapMinutes: 2 }).success).toBe(true);
  });

  it('extracts numeric biometric codes without leading zeros and builds conflict-safe Auto-match previews', () => {
    expect(extractSuggestedBiometricCode('VRM-012')).toBe('12');
    expect(extractSuggestedBiometricCode('VRM-001')).toBe('1');
    expect(extractSuggestedBiometricCode('EMP00045')).toBe('45');
    expect(extractSuggestedBiometricCode('108')).toBe('108');
    expect(extractSuggestedBiometricCode('VRM-000')).toBeNull();
    expect(extractSuggestedBiometricCode('CEO')).toBeNull();
    expect(extractSuggestedBiometricCode('')).toBeNull();

    const preview = buildBiometricAutoMatchPreview(
      [
        {
          employeeId: 'u-12',
          employeeCode: 'VRM-012',
          fullName: 'Arun Kumar',
          department: 'Production',
          existingBiometricCode: null,
        },
        {
          employeeId: 'u-19a',
          employeeCode: 'VRM-019',
          fullName: 'Priya S',
          department: 'Sales',
          existingBiometricCode: null,
        },
        {
          employeeId: 'u-19b',
          employeeCode: 'OPS-019',
          fullName: 'Karthik R',
          department: 'Operations',
          existingBiometricCode: null,
        },
        {
          employeeId: 'u-5',
          employeeCode: 'VRM-005',
          fullName: 'Already Mapped',
          department: 'HR',
          existingBiometricCode: '500',
        },
        {
          employeeId: 'u-500',
          employeeCode: 'VRM-500',
          fullName: 'Collides With Existing',
          department: 'Dispatch',
          existingBiometricCode: null,
        },
        {
          employeeId: 'u-ceo',
          employeeCode: 'VRM-001',
          fullName: 'Company Owner',
          department: 'Management',
          isExempt: true,
          existingBiometricCode: null,
        },
        {
          employeeId: 'u-zero',
          employeeCode: 'VRM-000',
          fullName: 'Zero Suffix',
          department: 'Admin',
          existingBiometricCode: null,
        },
      ],
      new Map([
        ['12', 4],
        ['19', 2],
      ])
    );

    // 1. Clean unique suggestion (12 = VRM-012)
    expect(preview.readyToMap).toHaveLength(1);
    expect(preview.readyToMap[0]).toMatchObject({
      employeeId: 'u-12',
      employeeCode: 'VRM-012',
      suggestedBiometricCode: '12',
      unmatchedPunchCount: 4,
    });

    // 2. Ambiguous number 19 -> placed in conflicts (NEVER guessed into readyToMap!)
    expect(preview.conflicts).toHaveLength(1);
    expect(preview.conflicts[0].suggestedBiometricCode).toBe('19');
    expect(preview.conflicts[0].unmatchedPunchCount).toBe(2);
    expect(preview.conflicts[0].employees.map((e) => e.employeeCode)).toEqual(['VRM-019', 'OPS-019']);

    // 3. Existing mapping protected
    expect(preview.alreadyMapped).toHaveLength(1);
    expect(preview.alreadyMapped[0]).toMatchObject({
      employeeCode: 'VRM-005',
      biometricCode: '500',
    });

    // 4. Skipped items (code already in use, exempt, zero suffix)
    expect(preview.skipped.map((s) => s.employeeCode)).toEqual(['VRM-500', 'VRM-001', 'VRM-000']);
    expect(preview.skipped[0].reason).toMatch(/already mapped to VRM-005/i);

    // 5. Validator checks for apply payload
    expect(biometricAutoMatchApplySchema.safeParse({ mappings: [] }).success).toBe(false);
    expect(
      biometricAutoMatchApplySchema.safeParse({
        companyId: 'spoof',
        mappings: [{ employeeId: 'u-12', biometricCode: '12' }],
      }).success
    ).toBe(false);
    expect(
      biometricAutoMatchApplySchema.safeParse({
        mappings: [{ employeeId: 'u-12', biometricCode: '12' }],
      }).success
    ).toBe(true);
  });

  it('hides temporary biometric check-out and Half Day while shift is running, and reveals final check-out after shift end (day, early leave, OT, night shift, mobile)', () => {
    const dayShift: ShiftRecord = {
      id: 'shift-day-630',
      shiftName: '9:30 TO 6:30 Shift',
      startTime: '09:30',
      endTime: '18:30',
      workingHours: 9,
      gracePeriodMins: 15,
    };
    const nightShift: ShiftRecord = {
      id: 'shift-night-22',
      shiftName: 'Night Shift',
      startTime: '22:00',
      endTime: '07:00',
      workingHours: 9,
      gracePeriodMins: 15,
    };

    const inMorning = parsePunchTimeAsiaKolkata('2026-12-30 09:30:00').instant;
    const lunchPunch = parsePunchTimeAsiaKolkata('2026-12-30 13:05:00').instant;
    const otPunch = parsePunchTimeAsiaKolkata('2026-12-30 20:15:00').instant;

    // 1. Midday lunch punch while shift is still running (checked at 14:00 IST < 18:30 IST)
    const duringShiftNow = parsePunchTimeAsiaKolkata('2026-12-30 14:00:00').instant;
    const beMid = evaluateProvisionalBiometricCheckout({
      shiftDate: '2026-12-30',
      checkIn: inMorning,
      checkOut: lunchPunch,
      checkOutProvisional: true,
      method: 'Biometric',
      status: 'Present',
      shift: dayShift,
      now: duringShiftNow,
    });
    expect(beMid.isProvisionalPending).toBe(true);
    expect(beMid.displayCheckOut).toBeNull();
    expect(beMid.displayStatusOverride).toBe('Checked In');
    expect(beMid.suppressHalfDay).toBe(true);
    expect(beMid.lastPunchTime).toBe(lunchPunch.toISOString());

    const feMid = resolveProvisionalBiometricCheckout(
      {
        date: '2026-12-30',
        shiftDate: '2026-12-30',
        shiftId: dayShift.id,
        checkIn: '09:30 AM',
        checkOut: '01:05 PM',
        checkOutProvisional: true,
        method: 'Biometric',
        status: 'Present',
      },
      { shift: dayShift as any, now: duringShiftNow }
    );
    expect(feMid.isProvisionalPending).toBe(true);
    expect(feMid.lastPunchDisplay).toBe('01:05 PM');

    // 2. Early leave: same 1:05 PM lunch punch checked AFTER shift ends (18:35 IST >= 18:30 IST) -> shows final check-out & allows Half Day
    const afterShiftEndNow = parsePunchTimeAsiaKolkata('2026-12-30 18:35:00').instant;
    const beEarlyAfter = evaluateProvisionalBiometricCheckout({
      shiftDate: '2026-12-30',
      checkIn: inMorning,
      checkOut: lunchPunch,
      checkOutProvisional: true,
      method: 'Biometric',
      status: 'Present',
      shift: dayShift,
      now: afterShiftEndNow,
    });
    expect(beEarlyAfter.isProvisionalPending).toBe(false);
    expect(beEarlyAfter.displayCheckOut).toBe(lunchPunch.toISOString());
    expect(beEarlyAfter.displayStatusOverride).toBeNull();
    expect(beEarlyAfter.suppressHalfDay).toBe(false);

    const feEarlyAfter = resolveProvisionalBiometricCheckout(
      {
        date: '2026-12-30',
        shiftDate: '2026-12-30',
        checkIn: '09:30 AM',
        checkOut: '01:05 PM',
        checkOutProvisional: true,
        method: 'Biometric',
        status: 'Present',
      },
      { shift: dayShift as any, now: afterShiftEndNow }
    );
    expect(feEarlyAfter.isProvisionalPending).toBe(false);
    expect(feEarlyAfter.lastPunchDisplay).toBeNull();

    // 3. Overtime punch at 20:15 IST after shift end -> first punch stays check-in, last punch updates check-out
    const mergedOt = computeMergedDayPunches({
      punches: [
        { id: 'p1', source: 'Biometric', punchRole: 'AUTO', instant: inMorning },
        { id: 'p2', source: 'Biometric', punchRole: 'AUTO', instant: lunchPunch },
        { id: 'p3', source: 'Biometric', punchRole: 'AUTO', instant: otPunch },
      ],
      doubleTapGapMinutes: 2,
    });
    expect(mergedOt.checkIn?.toISOString()).toBe(inMorning.toISOString());
    expect(mergedOt.checkOut?.toISOString()).toBe(otPunch.toISOString());
    const beOt = evaluateProvisionalBiometricCheckout({
      shiftDate: '2026-12-30',
      checkIn: mergedOt.checkIn,
      checkOut: mergedOt.checkOut,
      checkOutProvisional: true,
      method: 'Biometric',
      status: 'Present',
      shift: dayShift,
      now: parsePunchTimeAsiaKolkata('2026-12-30 20:20:00').instant,
    });
    expect(beOt.isProvisionalPending).toBe(false);
    expect(beOt.displayCheckOut).toBe(otPunch.toISOString());

    // 4. Night shift (22:00 -> 07:00 next morning): mid-night punch at 01:30 AM on Dec 31
    const nightIn = parsePunchTimeAsiaKolkata('2026-12-30 22:00:00').instant;
    const nightBreak = parsePunchTimeAsiaKolkata('2026-12-31 01:30:00').instant;
    const nightMidNow = parsePunchTimeAsiaKolkata('2026-12-31 02:00:00').instant; // Before 07:00 AM
    const nightAfterNow = parsePunchTimeAsiaKolkata('2026-12-31 07:05:00').instant; // After 07:00 AM

    const beNightMid = evaluateProvisionalBiometricCheckout({
      shiftDate: '2026-12-30',
      checkIn: nightIn,
      checkOut: nightBreak,
      checkOutProvisional: true,
      method: 'Biometric',
      status: 'Present',
      shift: nightShift,
      now: nightMidNow,
    });
    expect(beNightMid.isProvisionalPending).toBe(true);
    expect(beNightMid.displayStatusOverride).toBe('Checked In');
    expect(beNightMid.suppressHalfDay).toBe(true);

    const feNightMid = resolveProvisionalBiometricCheckout(
      {
        date: '2026-12-30',
        shiftDate: '2026-12-30',
        checkIn: '10:00 PM',
        checkOut: '01:30 AM',
        checkOutProvisional: true,
        method: 'Biometric',
        status: 'Present',
      },
      { shift: nightShift as any, now: nightMidNow }
    );
    expect(feNightMid.isProvisionalPending).toBe(true);
    expect(feNightMid.lastPunchDisplay).toBe('01:30 AM');

    const feNightAfter = resolveProvisionalBiometricCheckout(
      {
        date: '2026-12-30',
        shiftDate: '2026-12-30',
        checkIn: '10:00 PM',
        checkOut: '01:30 AM',
        checkOutProvisional: true,
        method: 'Biometric',
        status: 'Present',
      },
      { shift: nightShift as any, now: nightAfterNow }
    );
    expect(feNightAfter.isProvisionalPending).toBe(false);

    // 5. Mobile Punch Out (checkOutProvisional = false) and HR Manual overrides are NEVER hidden mid-shift
    const feMobileOut = resolveProvisionalBiometricCheckout(
      {
        date: '2026-12-30',
        shiftDate: '2026-12-30',
        checkIn: '09:30 AM',
        checkOut: '01:05 PM',
        checkOutProvisional: false,
        method: 'Face Scan',
        status: 'Present',
      },
      { shift: dayShift as any, now: duringShiftNow }
    );
    expect(feMobileOut.isProvisionalPending).toBe(false);

    const feManual = resolveProvisionalBiometricCheckout(
      {
        date: '2026-12-30',
        shiftDate: '2026-12-30',
        checkIn: '09:30 AM',
        checkOut: '01:05 PM',
        checkOutProvisional: true,
        isCorrected: true,
        method: 'Manual Punch',
        status: 'Half Day',
      },
      { shift: dayShift as any, now: duringShiftNow }
    );
    expect(feManual.isProvisionalPending).toBe(false);
  });
});
