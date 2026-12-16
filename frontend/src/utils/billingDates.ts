export type BillingCycleType = 'MONTHLY' | 'ANNUAL' | 'YEARLY' | 'CUSTOM';

export function daysInUtcMonth(year: number, monthIndexZeroBased: number): number {
  return new Date(Date.UTC(year, monthIndexZeroBased + 1, 0)).getUTCDate();
}

export function addCalendarMonthsUtc(startUtc: Date, months: number, anchorDay?: number | null): Date {
  const start = new Date(startUtc.getTime());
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

export function calculateCalendarBillingEnd(
  startUtc: Date,
  billingCycle: BillingCycleType,
  options?: { anchorDay?: number | null; customDays?: number | null }
): { endUtc: Date; durationDays: number } {
  const start = new Date(startUtc.getTime());
  const normalizedCycle = String(billingCycle || '').trim().toUpperCase();
  const endUtc =
    normalizedCycle === 'ANNUAL' || normalizedCycle === 'YEARLY'
      ? addCalendarMonthsUtc(start, 12, options?.anchorDay)
      : normalizedCycle === 'MONTHLY'
        ? addCalendarMonthsUtc(start, 1, options?.anchorDay)
        : new Date(start.getTime() + Math.max(1, Number(options?.customDays || 30)) * 24 * 60 * 60 * 1000);
  const durationDays = Math.max(1, Math.round((endUtc.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)));
  return { endUtc, durationDays };
}
