import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';

export const CALENDAR_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export const CALENDAR_MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function getCurrentCalendarMonthYear(): { month: string; year: string } {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      month: 'long',
      year: 'numeric',
    }).formatToParts(new Date());
    const monthPart = parts.find((p) => p.type === 'month')?.value;
    const yearPart = parts.find((p) => p.type === 'year')?.value;
    if (monthPart && yearPart && CALENDAR_MONTH_NAMES.includes(monthPart as any)) {
      return { month: monthPart, year: yearPart };
    }
  } catch {
    // Fallback to local clock if Intl timezone fails
  }
  const now = new Date();
  return {
    month: CALENDAR_MONTH_NAMES[now.getMonth()],
    year: String(now.getFullYear()),
  };
}

const currentIstYearNum = Number(getCurrentCalendarMonthYear().year) || new Date().getFullYear();

export const DEFAULT_CALENDAR_YEARS = Array.from(
  new Set([
    '2024',
    '2025',
    '2026',
    '2027',
    String(currentIstYearNum - 1),
    String(currentIstYearNum),
    String(currentIstYearNum + 1),
  ])
).sort();

export interface CalendarMonthYearFilterProps {
  month: string;
  year: string | number;
  onMonthChange: (month: string) => void;
  onYearChange: (year: string) => void;
  allowAll?: boolean;
  years?: Array<string | number>;
  className?: string;
  variant?: 'default' | 'icon';
  align?: 'left' | 'right';
}

export const CalendarMonthYearFilter: React.FC<CalendarMonthYearFilterProps> = ({
  month,
  year,
  onMonthChange,
  onYearChange,
  allowAll = true,
  years = DEFAULT_CALENDAR_YEARS,
  className = '',
  variant = 'default',
  align = 'right',
}) => {
  const currentPeriod = useMemo(() => getCurrentCalendarMonthYear(), []);
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null);

  const normalizedYears = useMemo(() => {
    const nums = years
      .map((y) => Number(y))
      .filter((n) => Number.isFinite(n) && n >= 2000 && n <= 2100);
    const activeYrNum = Number(year);
    if (Number.isFinite(activeYrNum) && activeYrNum >= 2000 && activeYrNum <= 2100) {
      nums.push(activeYrNum);
    }
    nums.push(Number(currentPeriod.year));
    return Array.from(new Set(nums)).sort((a, b) => a - b);
  }, [years, year, currentPeriod.year]);

  const [browsingYear, setBrowsingYear] = useState<number>(() => {
    const parsed = Number(year);
    return Number.isFinite(parsed) && parsed >= 2000 ? parsed : Number(currentPeriod.year);
  });

  useEffect(() => {
    const parsed = Number(year);
    if (Number.isFinite(parsed) && parsed >= 2000) {
      setBrowsingYear(parsed);
    }
  }, [year]);

  const updatePopoverPosition = () => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const popWidth = 268;
    const popHeight = 290;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    let left = align === 'right' ? rect.right - popWidth : rect.left;
    if (left < 12) left = 12;
    if (left + popWidth > viewportW - 12) left = Math.max(12, viewportW - popWidth - 12);

    let top = rect.bottom + 8;
    if (top + popHeight > viewportH - 12 && rect.top - popHeight - 8 >= 12) {
      top = rect.top - popHeight - 8;
    }

    setPopoverPos({ top, left });
  };

  useEffect(() => {
    if (!isOpen) return;
    updatePopoverPosition();

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setIsOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    const handleReposition = () => updatePopoverPosition();

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [isOpen, align]);

  if (variant === 'icon') {
    const isAllSelected = String(month) === 'ALL' && String(year) === 'ALL';
    const isCurrentMonth =
      String(month).toLowerCase() === currentPeriod.month.toLowerCase() &&
      String(year) === currentPeriod.year;

    const periodLabel = isAllSelected
      ? 'All Months'
      : String(month) === 'ALL'
      ? `All Months ${year}`
      : String(year) === 'ALL'
      ? `${month} (All Years)`
      : `${month} ${year}`;

    const minYear = Math.min(...normalizedYears, browsingYear - 1);
    const maxYear = Math.max(...normalizedYears, browsingYear + 1);

    return (
      <div
        className={`calendar-month-year-icon-filter ${className}`}
        style={{ display: 'inline-flex', alignItems: 'center', position: 'relative' }}
      >
        <button
          ref={triggerRef}
          type="button"
          onClick={() => {
            if (!isOpen) {
              const parsed = Number(year);
              setBrowsingYear(
                Number.isFinite(parsed) && parsed >= 2000 ? parsed : Number(currentPeriod.year)
              );
            }
            setIsOpen((prev) => !prev);
          }}
          title={`${periodLabel} — Click to change month & year`}
          aria-label={`Filter month and year (${periodLabel})`}
          aria-expanded={isOpen}
          aria-haspopup="dialog"
          style={{
            position: 'relative',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '38px',
            height: '38px',
            padding: 0,
            borderRadius: '10px',
            border: isOpen
              ? '1.5px solid #0E7490'
              : !isCurrentMonth
              ? '1.5px solid #0E7490'
              : '1px solid #CBD5E1',
            backgroundColor: isOpen ? '#ECFEFF' : '#FFFFFF',
            color: '#0E7490',
            cursor: 'pointer',
            boxShadow: isOpen
              ? '0 0 0 3px rgba(14, 116, 144, 0.14)'
              : '0 1px 2px rgba(15, 23, 42, 0.04)',
            transition: 'all 0.15s ease',
            flexShrink: 0,
          }}
        >
          <Calendar size={18} strokeWidth={2.1} color="#0E7490" />
          {!isCurrentMonth && (
            <span
              aria-hidden="true"
              style={{
                position: 'absolute',
                top: '5px',
                right: '5px',
                width: '7px',
                height: '7px',
                borderRadius: '9999px',
                backgroundColor: isAllSelected ? '#F59E0B' : '#0E7490',
                border: '1.5px solid #FFFFFF',
                pointerEvents: 'none',
              }}
            />
          )}
        </button>

        {isOpen &&
          popoverPos &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={popoverRef}
              role="dialog"
              aria-label="Select Month and Year"
              style={{
                position: 'fixed',
                top: `${popoverPos.top}px`,
                left: `${popoverPos.left}px`,
                width: '268px',
                backgroundColor: '#FFFFFF',
                border: '1px solid #E2E8F0',
                borderRadius: '14px',
                boxShadow:
                  '0 20px 30px -8px rgba(15, 23, 42, 0.16), 0 6px 12px -4px rgba(15, 23, 42, 0.06)',
                padding: '14px',
                zIndex: 9999,
                fontFamily: "'DM Sans', 'Plus Jakarta Sans', -apple-system, sans-serif",
              }}
            >
              {/* Year Switcher Header */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '12px',
                  paddingBottom: '10px',
                  borderBottom: '1px solid #F1F5F9',
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    const nextYr = Math.max(2020, browsingYear - 1);
                    setBrowsingYear(nextYr);
                    if (String(year) !== 'ALL') {
                      onYearChange(String(nextYr));
                    }
                  }}
                  disabled={browsingYear <= Math.min(2020, minYear)}
                  aria-label="Previous year"
                  style={{
                    width: '30px',
                    height: '30px',
                    borderRadius: '8px',
                    border: '1px solid #E2E8F0',
                    backgroundColor: '#F8FAFC',
                    color: '#334155',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  <ChevronLeft size={16} />
                </button>

                <div style={{ textAlign: 'center' }}>
                  <div
                    style={{
                      fontSize: '0.95rem',
                      fontWeight: 800,
                      color: '#0F172A',
                      lineHeight: 1.2,
                    }}
                  >
                    {browsingYear}
                  </div>
                  <div
                    style={{
                      fontSize: '0.7rem',
                      fontWeight: 600,
                      color: '#0E7490',
                      marginTop: '2px',
                    }}
                  >
                    {periodLabel}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const nextYr = Math.min(Math.max(2030, maxYear), browsingYear + 1);
                    setBrowsingYear(nextYr);
                    if (String(year) !== 'ALL') {
                      onYearChange(String(nextYr));
                    }
                  }}
                  aria-label="Next year"
                  style={{
                    width: '30px',
                    height: '30px',
                    borderRadius: '8px',
                    border: '1px solid #E2E8F0',
                    backgroundColor: '#F8FAFC',
                    color: '#334155',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  <ChevronRight size={16} />
                </button>
              </div>

              {/* 12 Months 3x4 Grid */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                  gap: '6px',
                  marginBottom: '12px',
                }}
              >
                {CALENDAR_MONTH_NAMES.map((mName, idx) => {
                  const isSelected =
                    String(month).toLowerCase() === mName.toLowerCase() &&
                    String(year) === String(browsingYear);
                  const isTodayMonth =
                    currentPeriod.month.toLowerCase() === mName.toLowerCase() &&
                    currentPeriod.year === String(browsingYear);

                  return (
                    <button
                      key={mName}
                      type="button"
                      onClick={() => {
                        onMonthChange(mName);
                        onYearChange(String(browsingYear));
                        setIsOpen(false);
                      }}
                      style={{
                        height: '34px',
                        borderRadius: '8px',
                        border: isSelected
                          ? '1px solid #0E7490'
                          : isTodayMonth
                          ? '1px solid #67E8F9'
                          : '1px solid transparent',
                        backgroundColor: isSelected
                          ? '#0E7490'
                          : isTodayMonth
                          ? '#ECFEFF'
                          : '#F8FAFC',
                        color: isSelected
                          ? '#FFFFFF'
                          : isTodayMonth
                          ? '#0E7490'
                          : '#334155',
                        fontSize: '0.8rem',
                        fontWeight: isSelected || isTodayMonth ? 700 : 600,
                        cursor: 'pointer',
                        transition: 'all 0.12s ease',
                      }}
                    >
                      {CALENDAR_MONTH_SHORT[idx]}
                    </button>
                  );
                })}
              </div>

              {/* Quick Footer Actions */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  paddingTop: '10px',
                  borderTop: '1px solid #F1F5F9',
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setBrowsingYear(Number(currentPeriod.year));
                    onMonthChange(currentPeriod.month);
                    onYearChange(currentPeriod.year);
                    setIsOpen(false);
                  }}
                  style={{
                    flex: 1,
                    height: '32px',
                    borderRadius: '8px',
                    border: isCurrentMonth ? '1px solid #0E7490' : '1px solid #CBD5E1',
                    backgroundColor: isCurrentMonth ? '#ECFEFF' : '#FFFFFF',
                    color: '#0E7490',
                    fontSize: '0.76rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  This Month
                </button>

                {allowAll && (
                  <button
                    type="button"
                    onClick={() => {
                      onMonthChange('ALL');
                      onYearChange('ALL');
                      setIsOpen(false);
                    }}
                    style={{
                      flex: 1,
                      height: '32px',
                      borderRadius: '8px',
                      border: isAllSelected ? '1px solid #0E7490' : '1px solid #CBD5E1',
                      backgroundColor: isAllSelected ? '#0E7490' : '#FFFFFF',
                      color: isAllSelected ? '#FFFFFF' : '#475569',
                      fontSize: '0.76rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    All Time
                  </button>
                )}
              </div>
            </div>,
            document.body
          )}
      </div>
    );
  }

  return (
    <div
      className={`calendar-month-year-filter ${className}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '4px 10px',
        borderRadius: '10px',
        border: '1px solid #CBD5E1',
        backgroundColor: '#FFFFFF',
        minHeight: '38px',
        boxSizing: 'border-box',
        flexWrap: 'nowrap',
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#0E7490',
          flexShrink: 0,
        }}
        title="Filter by Month and Year"
      >
        <Calendar size={15} strokeWidth={2.2} />
      </span>

      {/* Separate Month Dropdown */}
      <select
        value={month}
        onChange={(e) => onMonthChange(e.target.value)}
        aria-label="Select Month"
        style={{
          border: 'none',
          backgroundColor: 'transparent',
          color: '#0E7490',
          fontWeight: 700,
          fontSize: '0.82rem',
          cursor: 'pointer',
          outline: 'none',
          padding: '2px 4px',
        }}
      >
        {allowAll && <option value="ALL">All Months</option>}
        {CALENDAR_MONTH_NAMES.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>

      <span style={{ color: '#CBD5E1', fontSize: '0.8rem', userSelect: 'none' }}>|</span>

      {/* Separate Year Dropdown */}
      <select
        value={String(year)}
        onChange={(e) => onYearChange(e.target.value)}
        aria-label="Select Year"
        style={{
          border: 'none',
          backgroundColor: 'transparent',
          color: '#0E7490',
          fontWeight: 700,
          fontSize: '0.82rem',
          cursor: 'pointer',
          outline: 'none',
          padding: '2px 4px',
        }}
      >
        {allowAll && <option value="ALL">All Years</option>}
        {years.map((yr) => (
          <option key={String(yr)} value={String(yr)}>
            {yr}
          </option>
        ))}
      </select>
    </div>
  );
};

/**
 * Helper to check if a date string (YYYY-MM-DD, DD/MM/YYYY, ISO timestamp, or month name like "Nov 2026")
 * matches the selected Month ('ALL' or 'January'..'December') and Year ('ALL' or '2026').
 */
export function matchesCalendarMonthYear(
  dateInput: string | undefined | null,
  selectedMonth: string,
  selectedYear: string | number,
  explicitYear?: string | number
): boolean {
  const mFilter = String(selectedMonth || 'ALL').trim();
  const yFilter = String(selectedYear || 'ALL').trim();
  if (mFilter === 'ALL' && yFilter === 'ALL') return true;

  if (!dateInput && !explicitYear) return false;
  const raw = String(dateInput || '').trim();

  let parsedMonthName = '';
  let parsedYearStr = explicitYear ? String(explicitYear).trim() : '';

  // Case 1: YYYY-MM-DD or ISO string
  const isoMatch = raw.match(/^(\d{4})-(\d{1,2})/);
  if (isoMatch) {
    parsedYearStr = parsedYearStr || isoMatch[1];
    const mIdx = parseInt(isoMatch[2], 10) - 1;
    if (mIdx >= 0 && mIdx < 12) {
      parsedMonthName = CALENDAR_MONTH_NAMES[mIdx];
    }
  } else {
    // Case 2: DD/MM/YYYY or DD-MM-YYYY
    const dmyMatch = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    if (dmyMatch) {
      parsedYearStr = parsedYearStr || dmyMatch[3];
      const mIdx = parseInt(dmyMatch[2], 10) - 1;
      if (mIdx >= 0 && mIdx < 12) {
        parsedMonthName = CALENDAR_MONTH_NAMES[mIdx];
      }
    } else {
      // Case 3: Month name string (e.g. "November", "Nov 2026", "18 Dec 2026")
      const lowerRaw = raw.toLowerCase();
      for (const mName of CALENDAR_MONTH_NAMES) {
        const lowerFull = mName.toLowerCase();
        const lowerShort = lowerFull.slice(0, 3);
        const shortRegex = new RegExp(`(^|[^a-z])${lowerShort}([^a-z]|$)`);
        if (lowerRaw.includes(lowerFull) || shortRegex.test(lowerRaw)) {
          parsedMonthName = mName;
          break;
        }
      }
      const yrMatch = raw.match(/\b(20\d{2})\b/);
      if (yrMatch && !parsedYearStr) {
        parsedYearStr = yrMatch[1];
      }
    }
  }

  if (mFilter !== 'ALL') {
    if (!parsedMonthName || parsedMonthName.toLowerCase() !== mFilter.toLowerCase()) {
      return false;
    }
  }

  if (yFilter !== 'ALL') {
    if (!parsedYearStr || parsedYearStr !== yFilter) {
      return false;
    }
  }

  return true;
}

/**
 * Checks whether a date range [startDate, endDate] overlaps with the selected Month & Year.
 * Ideal for multi-day leaves or field trips spanning across month boundaries.
 */
export function matchesCalendarMonthYearRange(
  startDate: string | undefined | null,
  endDate: string | undefined | null,
  selectedMonth: string,
  selectedYear: string | number,
  fallbackDate?: string | undefined | null
): boolean {
  const mFilter = String(selectedMonth || 'ALL').trim();
  const yFilter = String(selectedYear || 'ALL').trim();
  if (mFilter === 'ALL' && yFilter === 'ALL') return true;

  if (
    matchesCalendarMonthYear(startDate, mFilter, yFilter) ||
    matchesCalendarMonthYear(endDate, mFilter, yFilter)
  ) {
    return true;
  }

  const startIso = String(startDate || '').trim().slice(0, 10);
  const endIso = String(endDate || '').trim().slice(0, 10);
  if (
    /^\d{4}-\d{2}-\d{2}$/.test(startIso) &&
    /^\d{4}-\d{2}-\d{2}$/.test(endIso) &&
    mFilter !== 'ALL' &&
    yFilter !== 'ALL'
  ) {
    const monthIdx = CALENDAR_MONTH_NAMES.findIndex(
      (m) => m.toLowerCase() === mFilter.toLowerCase()
    );
    const yrNum = Number(yFilter);
    if (monthIdx >= 0 && Number.isFinite(yrNum)) {
      const mm = String(monthIdx + 1).padStart(2, '0');
      const lastDay = new Date(yrNum, monthIdx + 1, 0).getDate();
      const periodStart = `${yrNum}-${mm}-01`;
      const periodEnd = `${yrNum}-${mm}-${String(lastDay).padStart(2, '0')}`;
      if (startIso <= periodEnd && endIso >= periodStart) {
        return true;
      }
    }
  }

  if (!startDate && !endDate && fallbackDate) {
    return matchesCalendarMonthYear(fallbackDate, mFilter, yFilter);
  }
  return false;
}
