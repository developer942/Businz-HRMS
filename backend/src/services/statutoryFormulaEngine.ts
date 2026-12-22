/**
 * BUSINZ HRMS — Canonical Shared Dynamic Statutory & Formula Calculation Engine
 *
 * ZERO external dependencies. Uses exact integer-scaled BigInt decimal arithmetic
 * (scale = 10^12 = 12 fractional decimal digits) identically across Backend and Frontend.
 * Strictly NO eval() and NO new Function().
 */

export const DECIMAL_SCALE_DIGITS = 12;
export const DECIMAL_SCALE = 1_000_000_000_000n; // 10^12
export const HALF_SCALE = 500_000_000_000n;

export type StatutoryWageType = 'INCLUDED' | 'EXCLUDED' | 'NOT_COUNTED';
export type StatutorySettingUnit = 'PERCENT' | 'INR' | 'NUMBER';

export interface StatutorySettingRecord {
  id: string;
  sequenceNo?: number;
  settingKey: string;
  label: string;
  value: number;
  unit: StatutorySettingUnit;
  effectiveFrom: string; // YYYY-MM-DD
  notes?: string | null;
  changedByUserId?: string | null;
  changedByName: string;
  changedByEmail?: string | null;
  createdAt: string; // ISO timestamp
}

export interface ResolvedStatutorySettings {
  asOfDate: string; // YYYY-MM-DD (last day of payroll month)
  values: Record<string, number>;
  records: Record<string, StatutorySettingRecord>;
}

export interface StatutoryWageComponentInput {
  code: string;
  name?: string;
  type?: 'EARNING' | 'DEDUCTION' | string;
  active?: boolean;
  statutoryWageType?: StatutoryWageType | null;
  calculationMethod?: string;
  formula?: string;
  eligibilityType?: string;
  eligibilityBase?: string;
}

export interface StatutoryWagesBreakdown {
  wages: number;
  wagesScaled: bigint;
  includedTotal: number;
  excludedTotal: number;
  totalRemuneration: number;
  wagePercentUsed: number;
  wageFloorAmount: number;
  includedComponents: { code: string; name: string; amount: number }[];
  excludedComponents: { code: string; name: string; amount: number }[];
  notCountedComponents: { code: string; name: string; amount: number }[];
  missingWageTypeComponents: { code: string; name: string }[];
}

export interface EsicContributionPeriodInfo {
  periodKey: string; // e.g. '2026-APR-SEP' or '2026-2027-OCT-MAR'
  label: string; // e.g. 'Apr–Sep 2026' or 'Oct 2026–Mar 2027'
  half: 'APR_SEP' | 'OCT_MAR';
  startMonth: number;
  startYear: number;
  endMonth: number;
  endYear: number;
  startDateIso: string;
  endDateIso: string;
  priorMonths: { month: number; year: number }[];
}

export class FormulaEngineError extends Error {
  public readonly code: string;
  public readonly details?: unknown;

  constructor(message: string, code = 'FORMULA_ERROR', details?: unknown) {
    super(message);
    this.name = 'FormulaEngineError';
    this.code = code;
    this.details = details;
  }
}

export const STATUTORY_SETTING_KEYS = [
  'WAGE_PERCENT',
  'EPF_RATE',
  'EPF_LIMIT',
  'ESIC_RATE',
  'ESIC_LIMIT',
] as const;

export const SUPPORTED_FORMULA_FUNCTIONS = ['MIN', 'MAX', 'CEIL'] as const;

export const STANDARD_INCLUDED_EARNING_CODES = new Set(['BASIC', 'DA']);
export const STANDARD_EXCLUDED_EARNING_CODES = new Set(['HRA', 'CONV', 'CONVEYANCE', 'OT', 'OVERTIME']);

/**
 * Default seed history matching Migration 059.
 * Used as fallback ONLY when DB rows have not yet been fetched (e.g. offline/unit tests).
 */
export const DEFAULT_STATUTORY_SETTING_HISTORY: StatutorySettingRecord[] = [
  {
    id: 'seed-wage-percent-2000',
    sequenceNo: 1,
    settingKey: 'WAGE_PERCENT',
    label: 'Statutory Wage Floor Percentage',
    value: 50,
    unit: 'PERCENT',
    effectiveFrom: '2000-01-01',
    notes: 'Code on Wages 50% statutory wage floor',
    changedByName: 'System Seed',
    createdAt: '2000-01-01T00:00:00.000Z',
  },
  {
    id: 'seed-epf-rate-2000',
    sequenceNo: 2,
    settingKey: 'EPF_RATE',
    label: 'EPF Employee Contribution Rate',
    value: 12,
    unit: 'PERCENT',
    effectiveFrom: '2000-01-01',
    notes: 'Standard EPF employee contribution percentage',
    changedByName: 'System Seed',
    createdAt: '2000-01-01T00:00:00.000Z',
  },
  {
    id: 'seed-epf-limit-2000',
    sequenceNo: 3,
    settingKey: 'EPF_LIMIT',
    label: 'EPF Statutory Wage Ceiling',
    value: 15000,
    unit: 'INR',
    effectiveFrom: '2000-01-01',
    notes: 'EPF statutory monthly wage ceiling up to 2026-09-16',
    changedByName: 'System Seed',
    createdAt: '2000-01-01T00:00:00.000Z',
  },
  {
    id: 'seed-epf-limit-2026-09-17',
    sequenceNo: 4,
    settingKey: 'EPF_LIMIT',
    label: 'EPF Statutory Wage Ceiling',
    value: 25000,
    unit: 'INR',
    effectiveFrom: '2026-09-17',
    notes: 'Revised EPF statutory monthly wage ceiling effective 2026-09-17',
    changedByName: 'System Seed',
    createdAt: '2026-09-17T00:00:00.000Z',
  },
  {
    id: 'seed-esic-rate-2000',
    sequenceNo: 5,
    settingKey: 'ESIC_RATE',
    label: 'ESIC Employee Contribution Rate',
    value: 0.75,
    unit: 'PERCENT',
    effectiveFrom: '2000-01-01',
    notes: 'Standard ESIC employee contribution percentage',
    changedByName: 'System Seed',
    createdAt: '2000-01-01T00:00:00.000Z',
  },
  {
    id: 'seed-esic-limit-2000',
    sequenceNo: 6,
    settingKey: 'ESIC_LIMIT',
    label: 'ESIC Statutory Wage Ceiling',
    value: 21000,
    unit: 'INR',
    effectiveFrom: '2000-01-01',
    notes: 'Standard ESIC statutory monthly wage ceiling',
    changedByName: 'System Seed',
    createdAt: '2000-01-01T00:00:00.000Z',
  },
];

// ============================================================================
// 1. PURE INTEGER-SCALED BIGINT DECIMAL ARITHMETIC (NO FLOATING-POINT DRIFT)
// ============================================================================

const pow10BigInt = (exp: number): bigint => {
  let r = 1n;
  for (let i = 0; i < exp; i++) r *= 10n;
  return r;
};

/**
 * Parses a decimal string or finite number into exact BigInt scaled by 10^12.
 * Never performs intermediate binary floating-point multiplication.
 */
export const toScaled = (input: number | string | bigint): bigint => {
  if (typeof input === 'bigint') return input;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new FormulaEngineError('Non-finite numeric value encountered.', 'FORMULA_NON_FINITE');
    }
    if (input === 0) return 0n;
    // Use exact decimal representation; expand exponential notation if needed
    const raw = Object.is(input, -0) ? '0' : String(input);
    if (/[eE]/.test(raw)) {
      return toScaled(input.toFixed(DECIMAL_SCALE_DIGITS));
    }
    return toScaled(raw);
  }

  const s = String(input ?? '').trim();
  if (!s) return 0n;
  const match = s.match(/^([+-])?(\d*)(?:\.(\d*))?$/);
  if (!match || (!match[2] && !match[3])) {
    throw new FormulaEngineError(`Invalid numeric literal "${s}".`, 'FORMULA_SYNTAX_ERROR');
  }
  const neg = match[1] === '-';
  const intPart = match[2] || '0';
  const fracRaw = match[3] || '';

  let scaled: bigint;
  if (fracRaw.length <= DECIMAL_SCALE_DIGITS) {
    const padded = fracRaw.padEnd(DECIMAL_SCALE_DIGITS, '0');
    scaled = BigInt(intPart) * DECIMAL_SCALE + BigInt(padded);
  } else {
    // Round HALF_UP at 12th fractional digit
    const kept = fracRaw.slice(0, DECIMAL_SCALE_DIGITS);
    const nextDigit = Number(fracRaw[DECIMAL_SCALE_DIGITS] || '0');
    scaled = BigInt(intPart) * DECIMAL_SCALE + BigInt(kept) + (nextDigit >= 5 ? 1n : 0n);
  }
  return neg ? -scaled : scaled;
};

/**
 * Exact BigInt division with HALF_UP rounding away from zero.
 */
export const divRoundHalfUp = (numerator: bigint, denominator: bigint): bigint => {
  if (denominator === 0n) {
    throw new FormulaEngineError('Division by zero in formula.', 'FORMULA_DIVISION_BY_ZERO');
  }
  const negative = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const quotient = absNum / absDen;
  const remainder = absNum % absDen;
  const rounded = remainder * 2n >= absDen ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
};

export const addScaled = (a: bigint, b: bigint): bigint => a + b;
export const subScaled = (a: bigint, b: bigint): bigint => a - b;
export const mulScaled = (a: bigint, b: bigint): bigint => divRoundHalfUp(a * b, DECIMAL_SCALE);
export const divScaled = (a: bigint, b: bigint): bigint => {
  if (b === 0n) {
    throw new FormulaEngineError('Division by zero in formula.', 'FORMULA_DIVISION_BY_ZERO');
  }
  return divRoundHalfUp(a * DECIMAL_SCALE, b);
};

/**
 * Rounds an integer-scaled BigInt value to `decimalPlaces` (0..12) using HALF_UP,
 * returning a BigInt still at DECIMAL_SCALE (10^12).
 */
export const roundScaled = (val: bigint, decimalPlaces: number): bigint => {
  const dp = Math.max(0, Math.min(DECIMAL_SCALE_DIGITS, Math.floor(decimalPlaces)));
  if (dp === DECIMAL_SCALE_DIGITS) return val;
  const factor = pow10BigInt(DECIMAL_SCALE_DIGITS - dp);
  return divRoundHalfUp(val, factor) * factor;
};

/**
 * Requirement 4: Round to 6 decimals before CEIL so repeating fractions (e.g. 75.000000000001)
 * never bump an exact integer up by 1. Returns an exact integer scaled by 10^12.
 */
export const ceilScaledAfter6Decimals = (val: bigint): bigint => {
  const rounded6 = roundScaled(val, 6);
  const remainder = rounded6 % DECIMAL_SCALE;
  if (remainder === 0n) return rounded6;
  return remainder > 0n ? rounded6 - remainder + DECIMAL_SCALE : rounded6 - remainder;
};

export const formatScaled = (val: bigint, decimalPlaces = 2): string => {
  const dp = Math.max(0, Math.min(DECIMAL_SCALE_DIGITS, Math.floor(decimalPlaces)));
  const rounded = roundScaled(val, dp);
  const neg = rounded < 0n;
  const abs = neg ? -rounded : rounded;
  const intPart = abs / DECIMAL_SCALE;
  if (dp === 0) return `${neg ? '-' : ''}${intPart.toString()}`;
  const factor = pow10BigInt(DECIMAL_SCALE_DIGITS - dp);
  const fracPart = (abs % DECIMAL_SCALE) / factor;
  return `${neg ? '-' : ''}${intPart.toString()}.${fracPart.toString().padStart(dp, '0')}`;
};

export const fromScaled = (val: bigint, decimalPlaces = 2): number => {
  const num = Number(formatScaled(val, decimalPlaces));
  return Object.is(num, -0) ? 0 : num;
};

// ============================================================================
// 2. EFFECTIVE-DATED STATUTORY SETTINGS RESOLUTION
// ============================================================================

/**
 * Returns the exact last calendar day of the given payroll month (YYYY-MM-DD),
 * handling 28/29/30/31-day months and leap years deterministically.
 */
export const getPayrollMonthEndDateIso = (month: number, year: number): string => {
  const safeYear = Math.max(1970, Math.min(2200, Math.floor(Number(year) || new Date().getFullYear())));
  const safeMonth = Math.max(1, Math.min(12, Math.floor(Number(month) || 1)));
  const lastDay = new Date(Date.UTC(safeYear, safeMonth, 0)).getUTCDate();
  return `${safeYear}-${String(safeMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
};

/**
 * Resolves active statutory settings as of `asOfDateIso` (YYYY-MM-DD, typically the last day
 * of the payroll month). For identical (settingKey, effectiveFrom) rows (e.g. a wrong-entry
 * correction), the latest created row (createdAt DESC, sequenceNo DESC) ALWAYS wins while
 * old rows remain preserved in history.
 */
export const resolveStatutorySettingsAsOf = (
  historyRows: StatutorySettingRecord[] | null | undefined,
  asOfDateIso: string
): ResolvedStatutorySettings => {
  const cleanAsOf = String(asOfDateIso || '').trim().slice(0, 10) || new Date().toISOString().slice(0, 10);
  const sourceRows = Array.isArray(historyRows) && historyRows.length > 0
    ? historyRows
    : DEFAULT_STATUTORY_SETTING_HISTORY;

  const eligibleByKey = new Map<string, StatutorySettingRecord[]>();
  for (const row of sourceRows) {
    if (!row || !row.settingKey) continue;
    const key = String(row.settingKey).trim().toUpperCase();
    const eff = String(row.effectiveFrom || '').trim().slice(0, 10);
    if (!key || !eff || eff > cleanAsOf) continue;
    const list = eligibleByKey.get(key) || [];
    list.push({
      ...row,
      settingKey: key,
      effectiveFrom: eff,
      value: Number(row.value),
    });
    eligibleByKey.set(key, list);
  }

  const values: Record<string, number> = {};
  const records: Record<string, StatutorySettingRecord> = {};

  for (const [key, list] of eligibleByKey.entries()) {
    list.sort((a, b) => {
      // 1. Most recent effective_from <= asOfDate wins
      const effCmp = b.effectiveFrom.localeCompare(a.effectiveFrom);
      if (effCmp !== 0) return effCmp;
      // 2. For same effective_from (correction row), latest created_at wins
      const createdCmp = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      if (createdCmp !== 0) return createdCmp;
      // 3. Deterministic tie-breaker via sequence_no / id
      const seqDiff = Number(b.sequenceNo || 0) - Number(a.sequenceNo || 0);
      if (seqDiff !== 0) return seqDiff;
      return String(b.id || '').localeCompare(String(a.id || ''));
    });
    const winner = list[0];
    if (winner && Number.isFinite(winner.value)) {
      values[key] = winner.value;
      records[key] = winner;
    }
  }

  return { asOfDate: cleanAsOf, values, records };
};

// ============================================================================
// 3. STATUTORY WAGE TYPE CLASSIFICATION & AUTO VARIABLE WAGES
// ============================================================================

/**
 * Resolves an earning component's statutory wage type:
 * - Explicit setting ('INCLUDED' | 'EXCLUDED' | 'NOT_COUNTED') always wins.
 * - Default ONLY for standard codes: BASIC/DA -> INCLUDED; HRA/CONV/OT -> EXCLUDED.
 * - Returns null for any other custom earning component (DO NOT GUESS).
 */
export const resolveEffectiveStatutoryWageType = (
  component: Pick<StatutoryWageComponentInput, 'code' | 'type' | 'statutoryWageType'>
): StatutoryWageType | null => {
  if (component.type && String(component.type).toUpperCase() !== 'EARNING') {
    return null;
  }
  const explicit = String(component.statutoryWageType || '').trim().toUpperCase();
  if (explicit === 'INCLUDED' || explicit === 'EXCLUDED' || explicit === 'NOT_COUNTED') {
    return explicit;
  }
  const code = String(component.code || '').trim().toUpperCase();
  if (STANDARD_INCLUDED_EARNING_CODES.has(code)) return 'INCLUDED';
  if (STANDARD_EXCLUDED_EARNING_CODES.has(code)) return 'EXCLUDED';
  return null;
};

/**
 * Finds active earning components that do not have a resolved statutory wage type.
 */
export const findEarningsMissingStatutoryWageType = (
  components: StatutoryWageComponentInput[] | undefined | null
): { code: string; name: string }[] => {
  const missing: { code: string; name: string }[] = [];
  for (const comp of components || []) {
    if (!comp || comp.active === false) continue;
    if (String(comp.type || '').toUpperCase() !== 'EARNING') continue;
    if (resolveEffectiveStatutoryWageType(comp) === null) {
      missing.push({
        code: String(comp.code || '').trim().toUpperCase(),
        name: String(comp.name || comp.code || 'Unnamed Component').trim(),
      });
    }
  }
  return missing;
};

/**
 * Extracts all uppercase variable identifiers referenced in a formula (excluding function names MIN/MAX/CEIL).
 */
export const extractFormulaVariables = (formula: string): string[] => {
  if (!formula || typeof formula !== 'string') return [];
  const fnSet = new Set<string>(SUPPORTED_FORMULA_FUNCTIONS);
  const found = new Set<string>();
  const re = /\b([A-Za-z_][A-Za-z0-9_]*)\b(\s*\()?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(formula)) !== null) {
    const ident = m[1].toUpperCase();
    const isCall = Boolean(m[2]);
    if (isCall && fnSet.has(ident)) continue;
    found.add(ident);
  }
  return Array.from(found);
};

/**
 * Returns true if any active component uses WAGES in its formula OR in its salary eligibility condition.
 */
export const doesAnyActiveComponentUseWages = (
  components: StatutoryWageComponentInput[] | undefined | null
): boolean => {
  for (const comp of components || []) {
    if (!comp || comp.active === false) continue;
    if (
      String(comp.eligibilityType || '').toUpperCase() === 'SALARY_CONDITION' &&
      String(comp.eligibilityBase || '').toUpperCase() === 'WAGES'
    ) {
      return true;
    }
    if (String(comp.calculationMethod || '').toUpperCase() === 'FORMULA' && comp.formula) {
      const vars = extractFormulaVariables(comp.formula);
      if (vars.includes('WAGES')) return true;
    }
  }
  return false;
};

/**
 * Computes statutory WAGES dynamically using exact integer-scaled BigInt decimal math:
 *   WAGES = MAX(Total Included, (Total Included + Total Excluded) * WAGE_PERCENT / 100)
 *
 * Works for any company, custom earning codes, and arbitrary salary percentages.
 */
export const computeStatutoryWages = (params: {
  earningAmounts: Record<string, number | undefined>;
  components?: StatutoryWageComponentInput[] | null;
  wagePercent: number;
  requireCompleteWageTypes?: boolean;
}): StatutoryWagesBreakdown => {
  const { earningAmounts, components, wagePercent, requireCompleteWageTypes = false } = params;
  const wagePctScaled = toScaled(Number.isFinite(Number(wagePercent)) ? Number(wagePercent) : 0);

  // Normalize amounts by uppercase code without double-counting aliases (CONV/CONVEYANCE, OT/OVERTIME)
  const amountByCode = new Map<string, number>();
  for (const [k, v] of Object.entries(earningAmounts || {})) {
    if (v === undefined || v === null || !Number.isFinite(Number(v))) continue;
    const upper = k.trim().toUpperCase();
    if (!upper) continue;
    amountByCode.set(upper, Number(v));
  }

  const activeEarnings: StatutoryWageComponentInput[] = [];
  const seenCodes = new Set<string>();

  for (const comp of components || []) {
    if (!comp || comp.active === false) continue;
    if (String(comp.type || '').toUpperCase() !== 'EARNING') continue;
    const code = String(comp.code || '').trim().toUpperCase();
    if (!code || seenCodes.has(code)) continue;
    seenCodes.add(code);
    activeEarnings.push({ ...comp, code });
  }

  // Ensure standard core codes present in earningAmounts are accounted for even if components list is empty
  // or OT is passed as a payroll earning without an explicit earning component row.
  const ensureStandard = (code: string, name: string, alias?: string) => {
    if (seenCodes.has(code) || (alias && seenCodes.has(alias))) return;
    const hasVal = amountByCode.has(code) || (alias ? amountByCode.has(alias) : false);
    if (hasVal) {
      seenCodes.add(code);
      activeEarnings.push({ code, name, type: 'EARNING', active: true });
    }
  };
  if (activeEarnings.length === 0) {
    ensureStandard('BASIC', 'Basic Salary');
    ensureStandard('DA', 'Dearness Allowance');
    ensureStandard('HRA', 'House Rent Allowance');
    ensureStandard('CONV', 'Conveyance Allowance', 'CONVEYANCE');
  }
  // Always ensure OT is recognized when present in earningAmounts (Excluded by default unless overridden)
  ensureStandard('OT', 'Overtime', 'OVERTIME');

  const includedComponents: { code: string; name: string; amount: number }[] = [];
  const excludedComponents: { code: string; name: string; amount: number }[] = [];
  const notCountedComponents: { code: string; name: string; amount: number }[] = [];
  const missingWageTypeComponents: { code: string; name: string }[] = [];

  let includedScaled = 0n;
  let excludedScaled = 0n;

  for (const comp of activeEarnings) {
    const code = comp.code.toUpperCase();
    let amt = amountByCode.get(code);
    if (amt === undefined) {
      if (code === 'CONV') amt = amountByCode.get('CONVEYANCE');
      else if (code === 'CONVEYANCE') amt = amountByCode.get('CONV');
      else if (code === 'OT') amt = amountByCode.get('OVERTIME');
      else if (code === 'OVERTIME') amt = amountByCode.get('OT');
    }
    const safeAmt = Math.max(0, Number(amt || 0));
    const wageType = resolveEffectiveStatutoryWageType(comp);

    if (wageType === null) {
      missingWageTypeComponents.push({ code, name: comp.name || code });
      continue;
    }

    const amtScaled = toScaled(safeAmt);
    if (wageType === 'INCLUDED') {
      includedScaled = addScaled(includedScaled, amtScaled);
      includedComponents.push({ code, name: comp.name || code, amount: fromScaled(amtScaled, 2) });
    } else if (wageType === 'EXCLUDED') {
      excludedScaled = addScaled(excludedScaled, amtScaled);
      excludedComponents.push({ code, name: comp.name || code, amount: fromScaled(amtScaled, 2) });
    } else {
      notCountedComponents.push({ code, name: comp.name || code, amount: fromScaled(amtScaled, 2) });
    }
  }

  if (requireCompleteWageTypes && missingWageTypeComponents.length > 0) {
    const listStr = missingWageTypeComponents.map((c) => `${c.name} (${c.code})`).join(', ');
    throw new FormulaEngineError(
      `Cannot calculate WAGES: Statutory wage type is required for earning component(s): ${listStr}. Please choose Included, Excluded, or Not counted in Payroll Settings.`,
      'MISSING_STATUTORY_WAGE_TYPE',
      missingWageTypeComponents
    );
  }

  const totalRemunerationScaled = addScaled(includedScaled, excludedScaled);
  const wageFloorScaled = divScaled(mulScaled(totalRemunerationScaled, wagePctScaled), toScaled(100));
  const wagesScaled = includedScaled >= wageFloorScaled ? includedScaled : wageFloorScaled;

  return {
    wages: fromScaled(wagesScaled, 2),
    wagesScaled,
    includedTotal: fromScaled(includedScaled, 2),
    excludedTotal: fromScaled(excludedScaled, 2),
    totalRemuneration: fromScaled(totalRemunerationScaled, 2),
    wagePercentUsed: fromScaled(wagePctScaled, 4),
    wageFloorAmount: fromScaled(wageFloorScaled, 2),
    includedComponents,
    excludedComponents,
    notCountedComponents,
    missingWageTypeComponents,
  };
};

// ============================================================================
// 4. SAFE RECURSIVE-DESCENT FORMULA PARSER & EVALUATOR (MIN, MAX, CEIL)
// ============================================================================

type Token =
  | { type: 'NUM'; raw: string; value: bigint }
  | { type: 'IDENT'; name: string }
  | { type: 'OP'; value: '+' | '-' | '*' | '/' }
  | { type: 'LPAREN' }
  | { type: 'RPAREN' }
  | { type: 'COMMA' };

const tokenizeFormula = (formula: string): Token[] => {
  const trimmed = String(formula || '').trim();
  if (!trimmed) {
    throw new FormulaEngineError('Formula cannot be empty.', 'FORMULA_EMPTY');
  }
  const allowedPattern = /^[A-Za-z0-9_.+\-*/,() \t\r\n]+$/;
  if (!allowedPattern.test(trimmed)) {
    throw new FormulaEngineError(
      `Formula "${trimmed}" contains unsupported characters.`,
      'FORMULA_SYNTAX_ERROR'
    );
  }

  const tokens: Token[] = [];
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'LPAREN' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN' });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA' });
      i++;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ type: 'OP', value: ch });
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      let dots = 0;
      while (i < trimmed.length && /[0-9.]/.test(trimmed[i])) {
        if (trimmed[i] === '.') dots++;
        numStr += trimmed[i];
        i++;
      }
      if (dots > 1 || numStr === '.') {
        throw new FormulaEngineError(
          `Invalid numeric literal "${numStr}" in formula.`,
          'FORMULA_SYNTAX_ERROR'
        );
      }
      tokens.push({ type: 'NUM', raw: numStr, value: toScaled(numStr) });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let ident = '';
      while (i < trimmed.length && /[A-Za-z0-9_]/.test(trimmed[i])) {
        ident += trimmed[i];
        i++;
      }
      tokens.push({ type: 'IDENT', name: ident.toUpperCase() });
      continue;
    }
    throw new FormulaEngineError(`Unexpected character "${ch}" in formula.`, 'FORMULA_SYNTAX_ERROR');
  }

  if (tokens.length === 0) {
    throw new FormulaEngineError('Formula cannot be empty.', 'FORMULA_EMPTY');
  }
  return tokens;
};

export interface EvaluatedFormulaResult {
  scaled: bigint;
  /** Exact 6-decimal string representation for audit snapshots */
  rawFormatted: string;
  /** True when the outermost operation is CEIL(...), guaranteeing an exact integer result */
  isCeilResult: boolean;
  /** Final numeric result (exact integer when isCeilResult, else 2-decimal HALF_UP) */
  roundedValue: number;
  /** Variables actually referenced during evaluation */
  referencedVariables: string[];
  /** Functions actually invoked during evaluation */
  referencedFunctions: string[];
}

/**
 * Safely parses and evaluates a payroll formula using exact integer-scaled BigInt math.
 * Supports: MIN(a,b,...), MAX(a,b,...), CEIL(a), arbitrary nesting, +, -, *, /, unary +/-, brackets.
 * Strictly NO eval() or new Function().
 */
export const evaluateStatutoryFormula = (
  formula: string,
  context: Record<string, number | bigint | undefined>
): EvaluatedFormulaResult => {
  const tokens = tokenizeFormula(formula);

  // Normalize context to uppercase BigInt scaled values with standard aliases
  const upperCtx: Record<string, bigint> = {};
  for (const [k, v] of Object.entries(context || {})) {
    if (v === undefined || v === null) continue;
    const key = k.trim().toUpperCase();
    if (!key) continue;
    upperCtx[key] = typeof v === 'bigint' ? v : toScaled(Number(v));
  }
  if (upperCtx.ERF !== undefined && upperCtx.EPF === undefined) upperCtx.EPF = upperCtx.ERF;
  if (upperCtx.EPF !== undefined && upperCtx.ERF === undefined) upperCtx.ERF = upperCtx.EPF;
  if (upperCtx.CONV !== undefined && upperCtx.CONVEYANCE === undefined) upperCtx.CONVEYANCE = upperCtx.CONV;
  if (upperCtx.CONVEYANCE !== undefined && upperCtx.CONV === undefined) upperCtx.CONV = upperCtx.CONVEYANCE;
  if (upperCtx.OT !== undefined && upperCtx.OVERTIME === undefined) upperCtx.OVERTIME = upperCtx.OT;
  if (upperCtx.OVERTIME !== undefined && upperCtx.OT === undefined) upperCtx.OT = upperCtx.OVERTIME;

  const referencedVariables = new Set<string>();
  const referencedFunctions = new Set<string>();
  const fnSet = new Set<string>(SUPPORTED_FORMULA_FUNCTIONS);

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  type ExprNodeResult = { value: bigint; isCeil: boolean };

  const parseFactor = (): ExprNodeResult => {
    const tok = peek();
    if (!tok) {
      throw new FormulaEngineError('Unexpected end of formula.', 'FORMULA_SYNTAX_ERROR');
    }

    if (tok.type === 'LPAREN') {
      consume();
      if (peek()?.type === 'RPAREN') {
        throw new FormulaEngineError('Formula contains empty parentheses ().', 'FORMULA_SYNTAX_ERROR');
      }
      const inner = parseExpression();
      const closeTok = peek();
      if (!closeTok || closeTok.type !== 'RPAREN') {
        throw new FormulaEngineError('Unclosed parenthesis in formula.', 'FORMULA_SYNTAX_ERROR');
      }
      consume();
      return inner;
    }

    if (tok.type === 'OP' && (tok.value === '+' || tok.value === '-')) {
      consume();
      const inner = parseFactor();
      return {
        value: tok.value === '-' ? -inner.value : inner.value,
        isCeil: false,
      };
    }

    if (tok.type === 'NUM') {
      consume();
      return { value: tok.value, isCeil: false };
    }

    if (tok.type === 'IDENT') {
      consume();
      const next = peek();
      // Function call: IDENT '(' arg1, arg2, ... ')'
      if (next && next.type === 'LPAREN') {
        if (!fnSet.has(tok.name)) {
          throw new FormulaEngineError(
            `Unknown function "${tok.name}()". Supported functions: MIN, MAX, CEIL.`,
            'FORMULA_UNKNOWN_FUNCTION',
            { fn: tok.name }
          );
        }
        referencedFunctions.add(tok.name);
        consume(); // '('
        if (peek()?.type === 'RPAREN') {
          throw new FormulaEngineError(
            `Function ${tok.name}() requires arguments.`,
            'FORMULA_INVALID_ARGS',
            { fn: tok.name }
          );
        }

        const args: bigint[] = [];
        while (true) {
          const argRes = parseExpression();
          args.push(argRes.value);
          const sep = peek();
          if (sep && sep.type === 'COMMA') {
            consume();
            if (!peek() || peek()?.type === 'RPAREN' || peek()?.type === 'COMMA') {
              throw new FormulaEngineError(
                `Missing argument after comma in ${tok.name}().`,
                'FORMULA_INVALID_ARGS',
                { fn: tok.name }
              );
            }
            continue;
          }
          if (sep && sep.type === 'RPAREN') {
            consume();
            break;
          }
          throw new FormulaEngineError(
            `Missing closing parenthesis ")" in ${tok.name}().`,
            'FORMULA_SYNTAX_ERROR',
            { fn: tok.name }
          );
        }

        if (tok.name === 'CEIL') {
          if (args.length !== 1) {
            throw new FormulaEngineError(
              `CEIL() requires exactly 1 argument (received ${args.length}).`,
              'FORMULA_INVALID_ARGS',
              { fn: 'CEIL', count: args.length }
            );
          }
          return { value: ceilScaledAfter6Decimals(args[0]), isCeil: true };
        }

        if (tok.name === 'MIN') {
          if (args.length < 2) {
            throw new FormulaEngineError(
              `MIN() requires at least 2 arguments (received ${args.length}).`,
              'FORMULA_INVALID_ARGS',
              { fn: 'MIN', count: args.length }
            );
          }
          let minVal = args[0];
          for (let k = 1; k < args.length; k++) {
            if (args[k] < minVal) minVal = args[k];
          }
          return { value: minVal, isCeil: false };
        }

        if (tok.name === 'MAX') {
          if (args.length < 2) {
            throw new FormulaEngineError(
              `MAX() requires at least 2 arguments (received ${args.length}).`,
              'FORMULA_INVALID_ARGS',
              { fn: 'MAX', count: args.length }
            );
          }
          let maxVal = args[0];
          for (let k = 1; k < args.length; k++) {
            if (args[k] > maxVal) maxVal = args[k];
          }
          return { value: maxVal, isCeil: false };
        }
      }

      // Bare function name used as variable without '('
      if (fnSet.has(tok.name) && upperCtx[tok.name] === undefined) {
        throw new FormulaEngineError(
          `Function "${tok.name}" must be followed by parentheses, e.g. ${tok.name}(...).`,
          'FORMULA_SYNTAX_ERROR'
        );
      }

      // Variable reference
      referencedVariables.add(tok.name);
      if (upperCtx[tok.name] === undefined) {
        throw new FormulaEngineError(
          `Unknown or unresolved variable "${tok.name}" in formula.`,
          'FORMULA_UNKNOWN_VARIABLE',
          { variable: tok.name }
        );
      }
      return { value: upperCtx[tok.name], isCeil: false };
    }

    if (tok.type === 'COMMA') {
      throw new FormulaEngineError('Unexpected comma "," outside of a function call.', 'FORMULA_SYNTAX_ERROR');
    }
    if (tok.type === 'RPAREN') {
      throw new FormulaEngineError('Unexpected closing parenthesis ")" in formula.', 'FORMULA_SYNTAX_ERROR');
    }
    throw new FormulaEngineError(`Unexpected operator "${tok.value}" in formula.`, 'FORMULA_SYNTAX_ERROR');
  };

  const parseTerm = (): ExprNodeResult => {
    let left = parseFactor();
    while (pos < tokens.length) {
      const tok = peek();
      if (tok && tok.type === 'OP' && (tok.value === '*' || tok.value === '/')) {
        consume();
        const right = parseFactor();
        left = {
          value: tok.value === '*' ? mulScaled(left.value, right.value) : divScaled(left.value, right.value),
          isCeil: false,
        };
      } else {
        break;
      }
    }
    return left;
  };

  const parseExpression = (): ExprNodeResult => {
    let left = parseTerm();
    while (pos < tokens.length) {
      const tok = peek();
      if (tok && tok.type === 'OP' && (tok.value === '+' || tok.value === '-')) {
        consume();
        const right = parseTerm();
        left = {
          value: tok.value === '+' ? addScaled(left.value, right.value) : subScaled(left.value, right.value),
          isCeil: false,
        };
      } else {
        break;
      }
    }
    return left;
  };

  const result = parseExpression();
  if (pos < tokens.length) {
    const leftover = peek();
    if (leftover?.type === 'RPAREN') {
      throw new FormulaEngineError('Unbalanced closing parenthesis ")" in formula.', 'FORMULA_SYNTAX_ERROR');
    }
    if (leftover?.type === 'COMMA') {
      throw new FormulaEngineError('Unexpected comma "," outside of a function call.', 'FORMULA_SYNTAX_ERROR');
    }
    throw new FormulaEngineError('Unexpected trailing tokens in formula (check missing operators).', 'FORMULA_SYNTAX_ERROR');
  }

  // Requirement 4: If CEIL was the outer operation, result is an exact integer and no later rounding may alter it.
  const roundedValue = result.isCeil
    ? fromScaled(result.value, 0)
    : fromScaled(result.value, 2);

  return {
    scaled: result.value,
    rawFormatted: formatScaled(result.value, 6),
    isCeilResult: result.isCeil,
    roundedValue,
    referencedVariables: Array.from(referencedVariables),
    referencedFunctions: Array.from(referencedFunctions),
  };
};

export interface StatutoryFormulaValidationResult {
  isValid: boolean;
  error?: string;
  warning?: string;
  sampleResult?: number;
  referencedVariables: string[];
  referencedFunctions: string[];
}

export const STANDARD_FORMULA_VARIABLE_LIST: readonly string[] = [
  'BASIC',
  'HRA',
  'DA',
  'CONV',
  'CONVEYANCE',
  'OT',
  'OVERTIME',
  'GROSS',
  'CTC',
  'WAGES',
  'WAGE_PERCENT',
  'EPF_RATE',
  'EPF_LIMIT',
  'ESIC_RATE',
  'ESIC_LIMIT',
  'DAILY_SALARY',
  'WORKING_DAYS',
  'PAID_DAYS',
  'UNPAID_DAYS',
  'LATE_COUNT',
  'LEAVE_DAYS',
  'INCENTIVE',
  'BONUS',
  'REWARD',
  'ATTENDANCE_BONUS',
];

/**
 * Validates syntax, function signatures, unknown variables, circular component dependencies,
 * and test-evaluates using exact integer-scaled BigInt math.
 */
export const validateStatutoryFormula = (
  formula: string,
  options?: {
    allowedVariables?: string[];
    statutorySettingValues?: Record<string, number>;
    currentComponentCode?: string;
    allComponents?: { code: string; formula?: string; calculationMethod?: string }[];
    statutoryKind?: 'PF' | 'ESIC' | 'PT' | null;
    previewContext?: Record<string, number>;
  }
): StatutoryFormulaValidationResult => {
  if (!formula || !formula.trim()) {
    return {
      isValid: false,
      error: 'Formula cannot be empty.',
      referencedVariables: [],
      referencedFunctions: [],
    };
  }

  const trimmed = formula.trim();

  // Build allowed variable set
  const allowedSet = new Set<string>(STANDARD_FORMULA_VARIABLE_LIST);
  if (options?.statutorySettingValues) {
    for (const k of Object.keys(options.statutorySettingValues)) {
      if (k) allowedSet.add(k.trim().toUpperCase());
    }
  }
  if (options?.allowedVariables) {
    for (const v of options.allowedVariables) {
      if (v) allowedSet.add(v.trim().toUpperCase());
    }
  }
  if (options?.allComponents) {
    for (const c of options.allComponents) {
      if (c?.code) allowedSet.add(c.code.trim().toUpperCase());
    }
  }

  // Test context with positive sample values + active statutory settings
  const defaultResolved = resolveStatutorySettingsAsOf(
    DEFAULT_STATUTORY_SETTING_HISTORY,
    new Date().toISOString().slice(0, 10)
  );
  const testCtx: Record<string, number> = {
    BASIC: 6000,
    DA: 3000,
    HRA: 5250,
    CONV: 750,
    CONVEYANCE: 750,
    OT: 0,
    OVERTIME: 0,
    GROSS: 15000,
    CTC: 15000,
    WAGES: 9000,
    DAILY_SALARY: 500,
    WORKING_DAYS: 30,
    PAID_DAYS: 30,
    UNPAID_DAYS: 0,
    LATE_COUNT: 0,
    LEAVE_DAYS: 0,
    INCENTIVE: 0,
    BONUS: 0,
    REWARD: 0,
    ATTENDANCE_BONUS: 0,
    ...defaultResolved.values,
    ...(options?.statutorySettingValues || {}),
  };
  for (const v of allowedSet) {
    if (testCtx[v] === undefined) {
      testCtx[v] = 100;
    }
  }
  if (options?.previewContext) {
    for (const [k, v] of Object.entries(options.previewContext)) {
      if (v !== undefined && Number.isFinite(Number(v))) {
        testCtx[k.trim().toUpperCase()] = Number(v);
      }
    }
  }

  let evalRes: EvaluatedFormulaResult;
  try {
    evalRes = evaluateStatutoryFormula(trimmed, testCtx);
  } catch (err: any) {
    return {
      isValid: false,
      error: err?.message || 'Invalid formula syntax.',
      referencedVariables: extractFormulaVariables(trimmed),
      referencedFunctions: [],
    };
  }

  const unknownVars = evalRes.referencedVariables.filter((v) => !allowedSet.has(v));
  if (unknownVars.length > 0) {
    return {
      isValid: false,
      error: `Unknown variable${unknownVars.length > 1 ? 's' : ''}: ${unknownVars.join(', ')}`,
      referencedVariables: evalRes.referencedVariables,
      referencedFunctions: evalRes.referencedFunctions,
    };
  }

  // Circular dependency detection across formula components
  const selfCode = options?.currentComponentCode?.trim().toUpperCase();
  if (selfCode) {
    if (evalRes.referencedVariables.includes(selfCode)) {
      return {
        isValid: false,
        error: `Circular dependency detected: ${selfCode} cannot reference itself.`,
        referencedVariables: evalRes.referencedVariables,
        referencedFunctions: evalRes.referencedFunctions,
      };
    }

    if (options?.allComponents && options.allComponents.length > 0) {
      const compMap = new Map<string, string[]>();
      for (const c of options.allComponents) {
        const code = (c.code || '').trim().toUpperCase();
        if (!code) continue;
        const fStr = code === selfCode ? trimmed : (c.calculationMethod === 'FORMULA' ? (c.formula || '') : '');
        compMap.set(code, extractFormulaVariables(fStr));
      }
      compMap.set(selfCode, evalRes.referencedVariables);

      const visited = new Set<string>();
      const visiting = new Set<string>();
      const findCycle = (node: string, path: string[]): string[] | null => {
        if (visiting.has(node)) return [...path, node];
        if (visited.has(node)) return null;
        visiting.add(node);
        for (const next of compMap.get(node) || []) {
          if (compMap.has(next)) {
            const cycle = findCycle(next, [...path, node]);
            if (cycle) return cycle;
          }
        }
        visiting.delete(node);
        visited.add(node);
        return null;
      };
      const cycle = findCycle(selfCode, []);
      if (cycle) {
        return {
          isValid: false,
          error: `Circular dependency detected: ${cycle.join(' → ')}`,
          referencedVariables: evalRes.referencedVariables,
          referencedFunctions: evalRes.referencedFunctions,
        };
      }
    }
  }

  let warning: string | undefined;
  if (
    options?.statutoryKind === 'PF' &&
    (evalRes.referencedVariables.includes('OT') || evalRes.referencedVariables.includes('OVERTIME'))
  ) {
    warning = 'Statutory note: Ordinary overtime allowance (OT) is generally excluded from PF wages unless captured via WAGES.';
  }

  return {
    isValid: true,
    warning,
    sampleResult: evalRes.roundedValue,
    referencedVariables: evalRes.referencedVariables,
    referencedFunctions: evalRes.referencedFunctions,
  };
};

// ============================================================================
// 5. ESIC HALF-YEARLY CONTRIBUTION PERIOD HELPERS (APR–SEP, OCT–MAR)
// ============================================================================

/**
 * Returns the ESIC contribution period for a given (month, year):
 * - Apr (4) to Sep (9): APR_SEP of `year`
 * - Oct (10) to Dec (12): OCT_MAR spanning `year` -> `year + 1`
 * - Jan (1) to Mar (3): OCT_MAR spanning `year - 1` -> `year`
 */
export const getEsicContributionPeriod = (month: number, year: number): EsicContributionPeriodInfo => {
  const m = Math.max(1, Math.min(12, Math.floor(Number(month) || 1)));
  const y = Math.floor(Number(year) || new Date().getFullYear());

  if (m >= 4 && m <= 9) {
    const priorMonths: { month: number; year: number }[] = [];
    for (let pm = 4; pm < m; pm++) {
      priorMonths.push({ month: pm, year: y });
    }
    return {
      periodKey: `${y}-APR-SEP`,
      label: `Apr–Sep ${y}`,
      half: 'APR_SEP',
      startMonth: 4,
      startYear: y,
      endMonth: 9,
      endYear: y,
      startDateIso: `${y}-04-01`,
      endDateIso: `${y}-09-30`,
      priorMonths,
    };
  }

  const startYear = m >= 10 ? y : y - 1;
  const endYear = startYear + 1;
  const sequence: { month: number; year: number }[] = [
    { month: 10, year: startYear },
    { month: 11, year: startYear },
    { month: 12, year: startYear },
    { month: 1, year: endYear },
    { month: 2, year: endYear },
    { month: 3, year: endYear },
  ];
  const idx = sequence.findIndex((p) => p.month === m && p.year === y);
  return {
    periodKey: `${startYear}-${endYear}-OCT-MAR`,
    label: `Oct ${startYear}–Mar ${endYear}`,
    half: 'OCT_MAR',
    startMonth: 10,
    startYear,
    endMonth: 3,
    endYear,
    startDateIso: `${startYear}-10-01`,
    endDateIso: `${endYear}-03-31`,
    priorMonths: idx > 0 ? sequence.slice(0, idx) : [],
  };
};
