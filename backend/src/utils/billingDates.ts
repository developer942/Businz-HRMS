// ============================================================================
// BUSINZ HRMS — Exact UTC Calendar Billing Date Utilities
// Computes renewal dates using real calendar months and calendar years
// (never flat +30 or +365 day offsets), preserving billing anchor days
// across short months and leap years:
//   - 15 Jan + 1 month  -> 15 Feb
//   - 31 Jan + 1 month  -> 28 Feb (29 Feb in leap year) -> +1 month (anchor 31) -> 31 Mar
//   - 29 Feb 2028 + 1 yr -> 28 Feb 2029 -> ... -> 29 Feb 2032 (with anchor 29)
// ============================================================================

export type BillingPeriodType = 'MONTHLY' | 'ANNUAL' | 'YEARLY' | 'CUSTOM';

export function normalizeBillingPeriod(
  raw?: string | null,
  fallback: 'MONTHLY' | 'ANNUAL' | 'CUSTOM' = 'MONTHLY'
): 'MONTHLY' | 'ANNUAL' | 'CUSTOM' {
  const upper = String(raw || '').trim().toUpperCase();
  if (upper === 'ANNUAL' || upper === 'YEARLY') return 'ANNUAL';
  if (upper === 'MONTHLY') return 'MONTHLY';
  if (upper === 'CUSTOM') return 'CUSTOM';
  return fallback;
}

export function daysInUtcMonth(year: number, monthIndexZeroBased: number): number {
  return new Date(Date.UTC(year, monthIndexZeroBased + 1, 0)).getUTCDate();
}

export function addCalendarMonthsUtc(startUtc: Date, months: number, anchorDay?: number | null): Date {
  const start = new Date(startUtc.getTime());
  if (Number.isNaN(start.getTime())) {
    throw new Error('Invalid start date for calendar billing calculation.');
  }
  const resolvedAnchor =
    typeof anchorDay === 'number' && Number.isInteger(anchorDay) && anchorDay >= 1 && anchorDay <= 31
      ? anchorDay
      : start.getUTCDate();

  const totalMonths = start.getUTCFullYear() * 12 + start.getUTCMonth() + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const maxDay = daysInUtcMonth(targetYear, targetMonth);
  const targetDay = Math.min(resolvedAnchor, maxDay);

  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      targetDay,
      start.getUTCHours(),
      start.getUTCMinutes(),
      start.getUTCSeconds(),
      start.getUTCMilliseconds()
    )
  );
}

export function addCalendarYearsUtc(startUtc: Date, years: number, anchorDay?: number | null): Date {
  return addCalendarMonthsUtc(startUtc, years * 12, anchorDay);
}

export function calculateBillingPeriodEnd(
  startUtc: Date,
  billingPeriod: BillingPeriodType,
  options?: { anchorDay?: number | null; customDays?: number | null }
): {
  endUtc: Date;
  durationDays: number;
  anchorDay: number;
} {
  const start = new Date(startUtc.getTime());
  const anchorDay =
    typeof options?.anchorDay === 'number' &&
    Number.isInteger(options.anchorDay) &&
    options.anchorDay >= 1 &&
    options.anchorDay <= 31
      ? options.anchorDay
      : start.getUTCDate();

  const normalizedPeriod = String(billingPeriod || '').trim().toUpperCase();
  let endUtc: Date;
  if (normalizedPeriod === 'ANNUAL' || normalizedPeriod === 'YEARLY') {
    endUtc = addCalendarYearsUtc(start, 1, anchorDay);
  } else if (normalizedPeriod === 'MONTHLY') {
    endUtc = addCalendarMonthsUtc(start, 1, anchorDay);
  } else {
    const days =
      typeof options?.customDays === 'number' && Number.isFinite(options.customDays) && options.customDays > 0
        ? Math.floor(options.customDays)
        : 30;
    endUtc = new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
  }

  const durationDays = Math.max(1, Math.round((endUtc.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)));
  return { endUtc, durationDays, anchorDay };
}
