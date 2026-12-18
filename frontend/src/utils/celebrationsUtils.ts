export interface CelebrationItem {
  id: string;
  name: string;
  type: 'Birthday' | 'Anniversary';
  label: string;
  dateStr: string;
  isToday: boolean;
  daysUntil: number;
}

const MS_PER_DAY = 86_400_000;

interface ParsedYmd {
  year: number;
  month: number;
  day: number;
}

function getIstCalendarDate(ref: Date = new Date()): ParsedYmd {
  try {
    const iso = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(ref);
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
      return {
        year: Number(m[1]),
        month: Number(m[2]),
        day: Number(m[3]),
      };
    }
  } catch {
    // Fallback to local date below
  }
  return {
    year: ref.getFullYear(),
    month: ref.getMonth() + 1,
    day: ref.getDate(),
  };
}

/**
 * Parses YYYY-MM-DD, ISO timestamps, or DD/MM/YYYY / DD-MM-YYYY into { year, month, day }.
 */
export function parseEmployeeDateParts(raw?: string | Date | null): ParsedYmd | null {
  if (!raw) return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return getIstCalendarDate(raw);
  }
  const s = String(raw).trim();
  if (!s || s === '-' || s === '—' || s === 'N/A') return null;

  // YYYY-MM-DD (including ISO timestamps like 1998-12-20T00:00:00.000Z)
  const ymd = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { year, month, day };
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { year, month, day };
    }
  }

  return null;
}

function getNextOccurrence(
  today: ParsedYmd,
  eventMonth: number,
  eventDay: number
): { occurrenceYear: number; month: number; day: number; daysUntil: number } {
  const todayUtcMs = Date.UTC(today.year, today.month - 1, today.day);

  const buildForYear = (year: number) => {
    const maxDay = new Date(Date.UTC(year, eventMonth, 0)).getUTCDate();
    const clampedDay = Math.min(eventDay, maxDay);
    const occUtcMs = Date.UTC(year, eventMonth - 1, clampedDay);
    const daysUntil = Math.round((occUtcMs - todayUtcMs) / MS_PER_DAY);
    return { occurrenceYear: year, month: eventMonth, day: clampedDay, daysUntil };
  };

  const thisYear = buildForYear(today.year);
  if (thisYear.daysUntil >= 0) {
    return thisYear;
  }
  // Already passed this year -> check next calendar year (handles Dec -> Jan year rollover)
  return buildForYear(today.year + 1);
}

function isInactiveEmployee(emp: any): boolean {
  if (!emp) return true;
  const s = String(emp.status || '').trim().toLowerCase();
  const as = String(emp.accountStatus || emp.account_status || '').trim().toLowerCase();
  const ps = String(emp.profile_data?.status || emp.profileData?.status || '').trim().toLowerCase();
  if (
    s === 'inactive' ||
    s === 'terminated' ||
    s === 'resigned' ||
    s === 'exited' ||
    as === 'deactivated' ||
    as === 'disabled' ||
    ps === 'inactive' ||
    emp.isActive === false ||
    emp.is_active === false
  ) {
    return true;
  }
  return false;
}

/**
 * Returns upcoming employee Birthdays & Work Anniversaries strictly within
 * `[today, today + windowDays]` (default: 7 days — 1 week ahead through today).
 *
 * - Past celebrations (even yesterday) are NEVER shown.
 * - Cross-month and cross-year rollovers (e.g., Dec 28 -> Jan 2) are supported.
 * - Sorted soonest first (Today -> Tomorrow -> 2..7 days ahead).
 */
export function getUpcomingCelebrations(
  employees: Array<Record<string, any>>,
  options?: { now?: Date; windowDays?: number }
): CelebrationItem[] {
  const windowDays = options?.windowDays ?? 7;
  const today = getIstCalendarDate(options?.now ?? new Date());
  const results: CelebrationItem[] = [];
  const seenEmpKeys = new Set<string>();

  for (const emp of employees || []) {
    if (isInactiveEmployee(emp)) continue;

    const empKey = String(emp.id || emp.employeeId || emp.employee_id || '')
      .trim()
      .toLowerCase();
    if (empKey) {
      if (seenEmpKeys.has(empKey)) continue;
      seenEmpKeys.add(empKey);
    }

    const name =
      `${emp.firstName || emp.first_name || ''} ${emp.lastName || emp.last_name || ''}`.trim() ||
      String(emp.name || '').trim() ||
      'Employee';

    const rawDob =
      emp.dob ||
      emp.dateOfBirth ||
      emp.date_of_birth ||
      emp.profile_data?.dob ||
      emp.profile_data?.dateOfBirth ||
      emp.profileData?.dob;

    const dobParts = parseEmployeeDateParts(rawDob);
    if (dobParts) {
      const next = getNextOccurrence(today, dobParts.month, dobParts.day);
      if (next.daysUntil >= 0 && next.daysUntil <= windowDays) {
        const dd = String(next.day).padStart(2, '0');
        const mm = String(next.month).padStart(2, '0');
        const isToday = next.daysUntil === 0;
        const label = isToday
          ? 'Birthday Today! 🎂'
          : next.daysUntil === 1
            ? 'Birthday Tomorrow 🎂'
            : `Birthday on ${dd}/${mm} 🎂`;
        results.push({
          id: `bday-${emp.id || emp.employeeId || name}`,
          name,
          type: 'Birthday',
          label,
          dateStr: isToday ? 'Today' : `${dd}/${mm}`,
          isToday,
          daysUntil: next.daysUntil,
        });
      }
    }

    const rawJoining =
      emp.joiningDate ||
      emp.joining_date ||
      emp.dateOfJoining ||
      emp.profile_data?.joiningDate ||
      emp.profileData?.joiningDate;

    const joinParts = parseEmployeeDateParts(rawJoining);
    if (joinParts) {
      const next = getNextOccurrence(today, joinParts.month, joinParts.day);
      const years = next.occurrenceYear - joinParts.year;
      if (years > 0 && next.daysUntil >= 0 && next.daysUntil <= windowDays) {
        const dd = String(next.day).padStart(2, '0');
        const mm = String(next.month).padStart(2, '0');
        const isToday = next.daysUntil === 0;
        const yrText = `${years} Year${years > 1 ? 's' : ''} Work Anniversary`;
        const label = isToday
          ? `${yrText} Today! 🎉`
          : next.daysUntil === 1
            ? `${yrText} Tomorrow 🎉`
            : `${yrText} on ${dd}/${mm} 🎉`;
        results.push({
          id: `anniv-${emp.id || emp.employeeId || name}`,
          name,
          type: 'Anniversary',
          label,
          dateStr: isToday ? 'Today' : `${dd}/${mm}`,
          isToday,
          daysUntil: next.daysUntil,
        });
      }
    }
  }

  results.sort((a, b) => {
    if (a.daysUntil !== b.daysUntil) return a.daysUntil - b.daysUntil;
    return a.name.localeCompare(b.name);
  });

  return results;
}
