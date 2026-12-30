import { getSupabaseAdmin, isRealSupabaseConfigured } from '../config/supabase.js';
import {
  PayrollRunModel,
  PayrollRunStatus,
  FullPayrollCalculationResult,
  PayslipResponseData,
} from '../types/payroll.js';
import { getCalendarDaysInMonth, countWeeklyOffDaysInMonth, isCeoOrOwnerEmployee } from '../services/calculationEngine.js';
import { getEsicContributionPeriod, type EsicContributionPeriodInfo } from '../services/statutoryFormulaEngine.js';
import { amountToIndianWords } from '../utils/amountInWords.js';
import { employeeRepository } from './employeeRepository.js';
import { settingsRepository } from './settingsRepository.js';
import { randomUUID } from 'crypto';
import { query, withTransaction, hasDatabaseColumn } from '../config/database.js';

// In-memory data store for payroll runs & processed records during active session
const inMemoryRuns: PayrollRunModel[] = [];
const inMemoryRecords: Map<string, FullPayrollCalculationResult[]> = new Map();

const mapPayrollRecord = (row: any): FullPayrollCalculationResult => {
  let payrollMonth = Number(row.payroll_month);
  let payrollYear = Number(row.payroll_year);
  if (!Number.isFinite(payrollMonth) || payrollMonth < 1 || payrollMonth > 12) {
    const rawDate = row.payroll_month instanceof Date
      ? row.payroll_month
      : new Date(String(row.payroll_month || ''));
    if (!Number.isNaN(rawDate.getTime())) {
      payrollMonth = rawDate.getUTCMonth() + 1;
      payrollYear = Number.isFinite(payrollYear) && payrollYear > 2000 ? payrollYear : rawDate.getUTCFullYear();
    } else {
      payrollMonth = new Date().getMonth() + 1;
      payrollYear = new Date().getFullYear();
    }
  }
  if (!Number.isFinite(payrollYear) || payrollYear < 2000) {
    payrollYear = new Date().getFullYear();
  }

  const snapshot = row.calculation_snapshot && typeof row.calculation_snapshot === 'object' ? row.calculation_snapshot : null;
  const calendarDays = Number(row.calendar_days_in_month ?? snapshot?.calendarDaysInMonth ?? snapshot?.calendarDays) > 0
    ? Number(row.calendar_days_in_month ?? snapshot?.calendarDaysInMonth ?? snapshot?.calendarDays)
    : getCalendarDaysInMonth(payrollMonth, payrollYear);
  const lopDays = Number(row.lop_days ?? row.unpaid_leaves ?? snapshot?.lopDays) || 0;
  const defaultWeekOffs = countWeeklyOffDaysInMonth(payrollMonth, payrollYear, 0);
  const scheduledWorkingDays = Number(row.working_days ?? snapshot?.workingDays ?? snapshot?.scheduledWorkingDays) > 0 && Number(row.working_days ?? snapshot?.workingDays ?? snapshot?.scheduledWorkingDays) <= calendarDays
    ? Number(row.working_days ?? snapshot?.workingDays ?? snapshot?.scheduledWorkingDays)
    : Math.max(0, calendarDays - defaultWeekOffs);
  const paidLeaveDays = Number(row.paid_leave_days ?? row.paid_leaves ?? snapshot?.paidLeaveDays) || 0;
  const paidHolidayDays = Number(row.paid_holiday_days ?? snapshot?.paidHolidayDays) || 0;
  const paidWeekOffDays = Number(row.paid_week_off_days ?? snapshot?.paidWeekOffDays ?? defaultWeekOffs);
  const paidDays = Number(snapshot?.paidDays ?? snapshot?.totalPaidDays) > 0
    ? Number(snapshot?.paidDays ?? snapshot?.totalPaidDays)
    : Math.max(0, calendarDays - lopDays);
  const presentDays = row.present_days !== undefined && row.present_days !== null
    ? Number(row.present_days)
    : (snapshot?.presentDays !== undefined ? Number(snapshot.presentDays) : Math.max(0, scheduledWorkingDays - paidLeaveDays - lopDays));

  const basicSalary = Number(row.basic_salary ?? snapshot?.basicSalary) || 0;
  const da = Number(row.da ?? snapshot?.da) || 0;
  const conveyance = Number(row.conveyance ?? snapshot?.conveyance) || 0;
  const hra = Number(row.hra ?? snapshot?.hra ?? row.allowances) || 0;
  const bonus = Number(row.bonus ?? snapshot?.bonus) || 0;
  const attendanceBonus = Number(row.attendance_bonus ?? snapshot?.attendanceBonus) || 0;
  const incentive = Number(row.incentive ?? snapshot?.incentive) || 0;
  const commission = Number(row.commission ?? snapshot?.commission) || 0;
  const otherEarnings = Number(row.other_earnings ?? snapshot?.otherEarnings) || 0;
  const overtimeAmount = Number(row.overtime_amount ?? row.ot_variable_amount ?? snapshot?.overtimeAmount) || 0;
  const fixedGross = snapshot?.fixedGross !== undefined ? Number(snapshot.fixedGross) : (basicSalary + da + conveyance + hra);
  const grossSalary = row.gross_salary !== undefined && row.gross_salary !== null
    ? Number(row.gross_salary)
    : (snapshot?.grossSalary !== undefined && snapshot?.grossSalary !== null
      ? Number(snapshot.grossSalary)
      : fixedGross + bonus + overtimeAmount + attendanceBonus + incentive + commission + otherEarnings);
  const pfAmount = Number(row.pf_amount ?? snapshot?.pfAmount ?? snapshot?.epfDeduction ?? row.employer_pf_contribution) || 0;
  const esicAmount = Number(row.esic_amount ?? snapshot?.esicAmount ?? snapshot?.esiDeduction ?? row.employer_esic_contribution) || 0;
  const lopAmount = Number(row.lop_amount ?? row.leave_deduction ?? snapshot?.lopAmount) || 0;
  // IMPORTANT: Never map legacy SQL `tax_deduction` into `professionalTax` because Web persists
  // total statutory deductions (EPF + ESIC + PT combined) inside `payroll_records.tax_deduction`.
  const professionalTax = Number(row.professional_tax ?? snapshot?.professionalTax ?? 0) || 0;
  const advanceRecovery = Number(row.advance_recovery ?? snapshot?.advanceRecovery ?? 0) || 0;
  const loanRecovery = Number(row.loan_recovery ?? snapshot?.loanRecovery ?? 0) || 0;
  const otherDeductions = Number(row.other_deductions ?? snapshot?.otherDeductions ?? 0) || 0;
  const totalDeductions = row.total_deductions !== undefined && row.total_deductions !== null
    ? Number(row.total_deductions)
    : (snapshot?.totalDeductions !== undefined && snapshot?.totalDeductions !== null
      ? Number(snapshot.totalDeductions)
      : Math.max(
          0,
          Number(((grossSalary - (Number(row.net_salary) || 0))).toFixed(2)) ||
            (pfAmount + esicAmount + professionalTax + advanceRecovery + loanRecovery + otherDeductions)
        ));
  const lateAttendanceDeduction = Number(row.late_attendance_deduction ?? snapshot?.lateAttendanceDeduction ?? 0) || 0;
  const netSalary = Number(row.net_salary ?? snapshot?.netSalary) || 0;
  const withPf = typeof row.with_pf === 'boolean'
    ? row.with_pf
    : (typeof snapshot?.withPf === 'boolean' ? snapshot.withPf : undefined);

  return {
    employeeId: row.employee_code || row.employee_id,
    ...(row.employee_name ? { employeeName: row.employee_name } : {}),
    ...(row.designation ? { designation: row.designation } : {}),
    ...(row.department_name ? { department: row.department_name } : {}),
    status: row.status,
    payrollMonth,
    payrollYear,
    ...(typeof withPf === 'boolean' ? { withPf } : {}),
    monthlySalary: Number(row.monthly_salary ?? snapshot?.monthlySalary ?? grossSalary),
    basicSalary,
    da,
    conveyance,
    hra,
    fixedGross,
    attendanceBonus,
    overtimeHours: Number(row.overtime_hours ?? snapshot?.overtimeHours ?? 0) || 0,
    overtimeRate: Number(row.overtime_rate ?? snapshot?.overtimeRate ?? 0) || 0,
    overtimeAmount,
    bonus,
    incentive,
    commission,
    otherEarnings,
    grossSalary,
    pfBase: Number(row.pf_base ?? snapshot?.pfBase) || 0,
    pfRate: Number(row.pf_rate ?? snapshot?.pfRate ?? row.employer_pf_rate) || 0,
    pfAmount,
    employerPfRate: Number(row.employer_pf_rate ?? snapshot?.employerPfRate ?? 12) || 0,
    employerPfAmount: Number(row.employer_pf_contribution ?? snapshot?.employerPfAmount ?? 0) || 0,
    esicBase: Number(row.esic_base ?? snapshot?.esicBase) || 0,
    esicRate: Number(row.esic_rate ?? snapshot?.esicRate ?? row.employer_esic_rate) || 0,
    esicAmount,
    employerEsicRate: Number(row.employer_esic_rate ?? snapshot?.employerEsicRate ?? 3.25) || 0,
    employerEsicAmount: Number(row.employer_esic_contribution ?? snapshot?.employerEsicAmount ?? 0) || 0,
    otVariableAmount: Number(row.ot_variable_amount ?? snapshot?.otVariableAmount ?? overtimeAmount) || 0,
    professionalTax,
    calendarDays,
    calendarDaysInMonth: calendarDays,
    eligibleDays: Number(snapshot?.eligibleDays ?? calendarDays) || calendarDays,
    workingDays: scheduledWorkingDays,
    scheduledWorkingDays,
    presentDays,
    paidWeekOffDays,
    paidHolidayDays,
    paidLeaveDays,
    lopDays,
    paidDays,
    totalPaidDays: paidDays,
    dailySalary: snapshot?.dailySalary !== undefined
      ? Number(snapshot.dailySalary)
      : (calendarDays > 0 ? Number((Number(row.monthly_salary ?? grossSalary) / calendarDays).toFixed(2)) : 0),
    lopAmount,
    lateAttendanceDeduction,
    lateCount: Number(row.late_count ?? snapshot?.lateCount ?? 0) || 0,
    latePolicyDetails: row.late_policy_details ?? snapshot?.latePolicyDetails ?? undefined,
    advanceRecovery,
    loanRecovery,
    otherDeductions,
    totalDeductions,
    netSalary,
    amountInWords: snapshot?.amountInWords || amountToIndianWords(netSalary),
    needsRecalculation: Boolean(row.needs_recalculation),
    recalculationReason: row.recalculation_reason || undefined,
    calculationVersion: Number(row.calculation_version ?? snapshot?.calculationVersion ?? 1),
    settingsVersion: Number(row.settings_version ?? snapshot?.settingsVersion ?? 1),
    wages: snapshot?.wages !== undefined ? Number(snapshot.wages) : undefined,
    fullMonthWages: snapshot?.fullMonthWages !== undefined ? Number(snapshot.fullMonthWages) : undefined,
    statutorySnapshot: snapshot?.statutorySnapshot || snapshot?.calculationAudit?.statutorySnapshot || undefined,
    calculationAudit: snapshot?.calculationAudit || undefined,
    earningsBreakdown: Array.isArray(snapshot?.earningsBreakdown) && snapshot.earningsBreakdown.length > 0
      ? snapshot.earningsBreakdown
      : [],
    deductionsBreakdown: Array.isArray(snapshot?.deductionsBreakdown) && snapshot.deductionsBreakdown.length > 0
      ? snapshot.deductionsBreakdown
      : [],
  } as FullPayrollCalculationResult;
};

const MONTH_NAME_MAP: Record<string, number> = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};

export function parsePayrollMonthYear(raw: any): { payrollMonth: number; payrollYear: number } {
  let payrollMonth = Number(raw?.payrollMonth ?? raw?.payroll_month);
  let payrollYear = Number(raw?.payrollYear ?? raw?.payroll_year ?? raw?.year);

  if ((!Number.isFinite(payrollMonth) || payrollMonth < 1 || payrollMonth > 12) && typeof raw?.month === 'string') {
    const tokens = raw.month.trim().toLowerCase().split(/\s+/);
    const m = MONTH_NAME_MAP[tokens[0]];
    if (m) payrollMonth = m;
    const y = Number(tokens[1]);
    if (Number.isFinite(y) && y > 2000 && (!Number.isFinite(payrollYear) || payrollYear < 2000)) {
      payrollYear = y;
    }
  }
  if (!Number.isFinite(payrollMonth) || payrollMonth < 1 || payrollMonth > 12) {
    const rawDate = new Date(String(raw?.payroll_month || raw?.month || ''));
    if (!Number.isNaN(rawDate.getTime())) {
      payrollMonth = rawDate.getUTCMonth() + 1;
      if (!Number.isFinite(payrollYear) || payrollYear < 2000) payrollYear = rawDate.getUTCFullYear();
    } else {
      payrollMonth = new Date().getMonth() + 1;
    }
  }
  if (!Number.isFinite(payrollYear) || payrollYear < 2000) {
    payrollYear = new Date().getFullYear();
  }
  return { payrollMonth, payrollYear };
}

export function mapSettingsPayrollRecord(raw: any): FullPayrollCalculationResult {
  const { payrollMonth, payrollYear } = parsePayrollMonthYear(raw);
  const calendarDays = Number(raw.calendarDays ?? raw.calendarDaysInMonth) > 0
    ? Number(raw.calendarDays ?? raw.calendarDaysInMonth)
    : getCalendarDaysInMonth(payrollMonth, payrollYear);
  const lopDays = Number(raw.lopDays ?? raw.unpaidLeaves ?? 0) || 0;
  const paidWeekOffDays = Number(raw.paidWeekOffDays ?? countWeeklyOffDaysInMonth(payrollMonth, payrollYear, 0)) || 0;
  const paidHolidayDays = Number(raw.paidHolidayDays ?? 0) || 0;
  const paidLeaveDays = Number(raw.paidLeaveDays ?? raw.paidLeaves ?? 0) || 0;
  const workingDays = Number(raw.workingDays ?? raw.scheduledWorkingDays ?? Math.max(0, calendarDays - paidWeekOffDays)) || 0;
  const presentDays = Number(raw.presentDays ?? 0) || 0;
  const totalPaidDays = Number(raw.totalPaidDays ?? raw.paidDays ?? Math.max(0, calendarDays - lopDays)) || 0;

  const basicSalary = Number(raw.basicSalary ?? raw.basic_salary ?? 0) || 0;
  const hra = Number(raw.hra ?? 0) || 0;
  const da = Number(raw.da ?? 0) || 0;
  const conveyance = Number(raw.conveyance ?? 0) || 0;
  const bonus = Number(raw.bonus ?? 0) || 0;
  const overtimeAmount = Number(raw.overtimeAmount ?? raw.otVariableAmount ?? 0) || 0;
  const attendanceBonus = Number(raw.attendanceBonus ?? 0) || 0;
  const incentive = Number(raw.incentive ?? 0) || 0;
  const commission = Number(raw.commission ?? 0) || 0;
  const otherEarnings = Number(raw.otherEarnings ?? 0) || 0;
  const fixedGross = basicSalary + hra + da + conveyance;
  const grossSalary = Number(raw.grossSalary ?? (fixedGross + bonus + overtimeAmount + attendanceBonus + incentive + commission + otherEarnings)) || 0;
  const monthlySalary = Number(raw.monthlySalary ?? raw.monthlyCtc ?? raw.ctc ?? grossSalary) || 0;

  const pfAmount = Number(raw.pfAmount ?? raw.epfDeduction ?? 0) || 0;
  const esicAmount = Number(raw.esicAmount ?? raw.esiDeduction ?? 0) || 0;
  // IMPORTANT: Never map Web `taxDeduction` to `professionalTax` — `taxDeduction` stores combined
  // statutory deductions (EPF + ESIC + PT), which previously showed PF/ESIC under Professional Tax.
  const professionalTax = Number(raw.professionalTax ?? 0) || 0;
  const withPf = typeof raw.withPf === 'boolean' ? raw.withPf : undefined;
  const lopAmount = Number(raw.lopAmount ?? raw.leaveDeduction ?? 0) || 0;
  const lateAttendanceDeduction = Number(raw.lateAttendanceDeduction ?? 0) || 0;
  const advanceRecovery = Number(raw.advanceRecovery ?? raw.advanceDeduction ?? 0) || 0;
  const loanRecovery = Number(raw.loanRecovery ?? raw.loanDeduction ?? 0) || 0;
  const otherDeductions = Number(raw.otherDeductions ?? 0) || 0;
  const netSalary = Number(raw.netSalary ?? raw.net_salary ?? 0) || 0;
  const totalDeductions = raw.totalDeductions !== undefined && raw.totalDeductions !== null
    ? Number(raw.totalDeductions)
    : Math.max(0, Number((grossSalary - netSalary).toFixed(2)));

  return {
    employeeId: String(raw.employeeId || raw.employee_id || '').trim(),
    ...(raw.employeeName ? { employeeName: raw.employeeName } : {}),
    ...(raw.designation ? { designation: raw.designation } : {}),
    ...(raw.department ? { department: raw.department } : {}),
    ...(raw.id ? { id: raw.id } : {}),
    status: raw.status || 'Processed',
    payrollMonth,
    payrollYear,
    ...(typeof withPf === 'boolean' ? { withPf } : {}),
    monthlySalary,
    basicSalary,
    da,
    conveyance,
    hra,
    fixedGross,
    attendanceBonus,
    overtimeHours: Number(raw.overtimeHours ?? raw.otHours ?? 0) || 0,
    overtimeRate: Number(raw.overtimeRate ?? 0) || 0,
    overtimeAmount,
    bonus,
    incentive,
    commission,
    otherEarnings,
    grossSalary,
    pfBase: Number(raw.pfBase ?? 0) || 0,
    pfRate: Number(raw.pfRate ?? 0) || 0,
    pfAmount,
    esicBase: Number(raw.esicBase ?? 0) || 0,
    esicRate: Number(raw.esicRate ?? 0) || 0,
    esicAmount,
    professionalTax,
    calendarDays,
    calendarDaysInMonth: calendarDays,
    eligibleDays: Number(raw.eligibleDays ?? calendarDays) || calendarDays,
    workingDays,
    scheduledWorkingDays: workingDays,
    presentDays,
    paidWeekOffDays,
    paidHolidayDays,
    paidLeaveDays,
    lopDays,
    paidDays: totalPaidDays,
    totalPaidDays,
    dailySalary: calendarDays > 0 ? Number((monthlySalary / calendarDays).toFixed(2)) : 0,
    lopAmount,
    lateAttendanceDeduction,
    advanceRecovery,
    loanRecovery,
    otherDeductions: otherDeductions + (lateAttendanceDeduction > 0 ? 0 : 0),
    totalDeductions,
    netSalary,
    wages: raw.wages !== undefined ? Number(raw.wages) : undefined,
    fullMonthWages: raw.fullMonthWages !== undefined ? Number(raw.fullMonthWages) : undefined,
    statutorySnapshot: raw.statutorySnapshot || undefined,
    earningsBreakdown: Array.isArray(raw.earningsBreakdown) ? raw.earningsBreakdown : [],
    deductionsBreakdown: Array.isArray(raw.deductionsBreakdown) ? raw.deductionsBreakdown : [],
  } as FullPayrollCalculationResult & { lateAttendanceDeduction?: number };
}

export class PayrollRepository {
  async getRunByMonth(month: number, year: number, companyId = 'company-a'): Promise<PayrollRunModel | null> {
    const cleanCompany = String(companyId || '').trim() || 'company-a';

    // Prefer authoritative direct PostgreSQL first (avoids stale in-memory runs and dead Supabase HTTP timeouts)
    try {
      const pgRes = await query<any>(
        `SELECT * FROM public.payroll_runs WHERE payroll_month = $1 AND payroll_year = $2 AND company_id = $3 LIMIT 1`,
        [month, year, cleanCompany]
      );
      const data = pgRes.rows?.[0];
      if (data) {
        return {
          id: data.id,
          companyId: data.company_id || cleanCompany,
          payrollMonth: data.payroll_month,
          payrollYear: data.payroll_year,
          status: data.status,
          totalEmployees: data.total_employees,
          totalGross: Number(data.total_gross),
          totalDeductions: Number(data.total_deductions),
          totalNet: Number(data.total_net),
          processedBy: data.processed_by_name || data.processed_by,
          approvedBy: data.approved_by_name || data.approved_by,
          processedAt: data.processed_at,
          approvedAt: data.approved_at,
          paidAt: data.paid_at,
          createdAt: data.created_at,
          updatedAt: data.updated_at,
        };
      }
      if (Array.isArray(pgRes.rows)) {
        return null;
      }
    } catch {
      // Fall through only when PostgreSQL is unavailable (e.g. unit tests without DB)
    }

    const found = inMemoryRuns.find(
      r => r.payrollMonth === month && r.payrollYear === year && (r.companyId || 'company-a') === cleanCompany
    );
    if (found) return found;

    if (isRealSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase
          .from('payroll_runs')
          .select('*')
          .eq('payroll_month', month)
          .eq('payroll_year', year)
          .eq('company_id', cleanCompany)
          .maybeSingle();

        if (data && !error) {
          return {
            id: data.id,
            companyId: data.company_id || cleanCompany,
            payrollMonth: data.payroll_month,
            payrollYear: data.payroll_year,
            status: data.status,
            totalEmployees: data.total_employees,
            totalGross: Number(data.total_gross),
            totalDeductions: Number(data.total_deductions),
            totalNet: Number(data.total_net),
            processedBy: data.processed_by_name || data.processed_by,
            approvedBy: data.approved_by_name || data.approved_by,
            processedAt: data.processed_at,
            approvedAt: data.approved_at,
            paidAt: data.paid_at,
            createdAt: data.created_at,
            updatedAt: data.updated_at,
          };
        }
      } catch (err) {
        console.warn('Database error in getRunByMonth:', err);
      }
    }

    return null;
  }

  async getRunById(id: string, companyId?: string): Promise<PayrollRunModel | null> {
    const cleanCompany = companyId ? String(companyId).trim() : undefined;

    // Prefer authoritative direct PostgreSQL first
    try {
      const sql = cleanCompany
        ? `SELECT * FROM public.payroll_runs WHERE id = $1 AND company_id = $2 LIMIT 1`
        : `SELECT * FROM public.payroll_runs WHERE id = $1 LIMIT 1`;
      const params = cleanCompany ? [id, cleanCompany] : [id];
      const pgRes = await query<any>(sql, params);
      const data = pgRes.rows?.[0];
      if (data) {
        return {
          id: data.id,
          companyId: data.company_id || 'company-a',
          payrollMonth: data.payroll_month,
          payrollYear: data.payroll_year,
          status: data.status,
          totalEmployees: data.total_employees,
          totalGross: Number(data.total_gross),
          totalDeductions: Number(data.total_deductions),
          totalNet: Number(data.total_net),
          processedBy: data.processed_by_name || data.processed_by,
          approvedBy: data.approved_by_name || data.approved_by,
          processedAt: data.processed_at,
          approvedAt: data.approved_at,
          paidAt: data.paid_at,
          createdAt: data.created_at,
          updatedAt: data.updated_at,
        };
      }
      if (Array.isArray(pgRes.rows)) {
        return null;
      }
    } catch {
      // Fall through only when PostgreSQL is unavailable
    }

    const memory = inMemoryRuns.find(r => r.id === id && (!cleanCompany || (r.companyId || 'company-a') === cleanCompany));
    if (memory) return memory;

    if (isRealSupabaseConfigured()) {
      let qb = getSupabaseAdmin().from('payroll_runs').select('*').eq('id', id);
      if (cleanCompany) qb = qb.eq('company_id', cleanCompany);
      const { data, error } = await qb.maybeSingle();
      if (error) throw new Error(`Payroll run lookup failed: ${error.message}`);
      if (data) return {
        id: data.id, companyId: data.company_id || 'company-a', payrollMonth: data.payroll_month, payrollYear: data.payroll_year, status: data.status,
        totalEmployees: data.total_employees, totalGross: Number(data.total_gross),
        totalDeductions: Number(data.total_deductions), totalNet: Number(data.total_net),
        processedBy: data.processed_by_name || data.processed_by, approvedBy: data.approved_by_name || data.approved_by,
        processedAt: data.processed_at, approvedAt: data.approved_at, paidAt: data.paid_at,
        createdAt: data.created_at, updatedAt: data.updated_at,
      };
    }
    return null;
  }

  async getAllRuns(companyId = 'company-a'): Promise<PayrollRunModel[]> {
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    try {
      const pgRes = await query<any>(
        `SELECT * FROM public.payroll_runs WHERE company_id = $1 ORDER BY payroll_year DESC, payroll_month DESC`,
        [cleanCompany]
      );
      if (Array.isArray(pgRes.rows)) {
        return pgRes.rows.map(d => ({
          id: d.id,
          companyId: d.company_id || cleanCompany,
          payrollMonth: d.payroll_month,
          payrollYear: d.payroll_year,
          status: d.status,
          totalEmployees: d.total_employees,
          totalGross: Number(d.total_gross),
          totalDeductions: Number(d.total_deductions),
          totalNet: Number(d.total_net),
          processedBy: d.processed_by_name || d.processed_by,
          approvedBy: d.approved_by_name || d.approved_by,
          processedAt: d.processed_at,
          approvedAt: d.approved_at,
          paidAt: d.paid_at,
          createdAt: d.created_at,
          updatedAt: d.updated_at,
        }));
      }
    } catch {
      // Fallback only when PostgreSQL is unavailable
    }

    if (isRealSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase
          .from('payroll_runs')
          .select('*')
          .eq('company_id', cleanCompany)
          .order('payroll_year', { ascending: false })
          .order('payroll_month', { ascending: false });

        if (data && !error && data.length > 0) {
          return data.map(d => ({
            id: d.id,
            companyId: d.company_id || cleanCompany,
            payrollMonth: d.payroll_month,
            payrollYear: d.payroll_year,
            status: d.status,
            totalEmployees: d.total_employees,
            totalGross: Number(d.total_gross),
            totalDeductions: Number(d.total_deductions),
            totalNet: Number(d.total_net),
            processedBy: d.processed_by_name || d.processed_by,
            approvedBy: d.approved_by_name || d.approved_by,
            processedAt: d.processed_at,
            approvedAt: d.approved_at,
            paidAt: d.paid_at,
            createdAt: d.created_at,
            updatedAt: d.updated_at,
          }));
        }
      } catch (err) {
        console.warn('Database error in getAllRuns:', err);
      }
    }

    return inMemoryRuns.filter(r => (r.companyId || 'company-a') === cleanCompany);
  }

  async createRun(month: number, year: number, companyId = 'company-a'): Promise<PayrollRunModel> {
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    const existing = await this.getRunByMonth(month, year, cleanCompany);
    if (existing) {
      throw new Error(`Payroll run for ${month}/${year} already exists with status ${existing.status}`);
    }

    const id = randomUUID();
    const newRun: PayrollRunModel = {
      id,
      companyId: cleanCompany,
      payrollMonth: month,
      payrollYear: year,
      status: 'DRAFT',
      totalEmployees: 0,
      totalGross: 0,
      totalDeductions: 0,
      totalNet: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    inMemoryRuns.unshift(newRun);

    let savedDirectPg = false;
    try {
      await query(
        `INSERT INTO public.payroll_runs (
           id, payroll_month, payroll_year, status, total_employees, total_gross, total_deductions, total_net, company_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          newRun.id,
          newRun.payrollMonth,
          newRun.payrollYear,
          newRun.status,
          newRun.totalEmployees,
          newRun.totalGross,
          newRun.totalDeductions,
          newRun.totalNet,
          cleanCompany,
        ]
      );
      savedDirectPg = true;
    } catch (pgErr: any) {
      if (isRealSupabaseConfigured()) {
        console.warn('[PayrollRepository] Direct PG createRun fallback notice:', pgErr?.message || pgErr);
      }
    }

    if (!savedDirectPg && isRealSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        const { error } = await supabase.from('payroll_runs').insert({
          id: newRun.id,
          company_id: cleanCompany,
          payroll_month: newRun.payrollMonth,
          payroll_year: newRun.payrollYear,
          status: newRun.status,
          total_employees: newRun.totalEmployees,
          total_gross: newRun.totalGross,
          total_deductions: newRun.totalDeductions,
          total_net: newRun.totalNet,
        });
        if (error) throw new Error(`Payroll run was not saved: ${error.message}`);
      } catch (err) {
        inMemoryRuns.splice(inMemoryRuns.findIndex(item => item.id === newRun.id), 1);
        throw err;
      }
    }

    return newRun;
  }

  /**
   * Lightweight single-query loader for ESIC contribution-period continuation check.
   * Fetches only prior months in the same Apr-Sep / Oct-Mar contribution half instead of scanning all payroll history.
   */
  async getEsicPriorPeriodRecords(month: number, year: number, companyId = 'company-a'): Promise<FullPayrollCalculationResult[]> {
    const period = getEsicContributionPeriod(month, year);
    if (!period.priorMonths.length) return [];
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    const priorMonthDates = period.priorMonths.map(pm => `${pm.year}-${String(pm.month).padStart(2, '0')}-01`);

    try {
      const hasPayrollYear = await hasDatabaseColumn('payroll_records', 'payroll_year').catch(() => false);
      const sql = hasPayrollYear
        ? `SELECT pr.employee_id, e.employee_id AS employee_code, pr.payroll_month, pr.payroll_year,
                  pr.esic_amount, pr.esic_coverage_status, pr.calculation_snapshot
             FROM public.payroll_records pr
             JOIN public.employees e ON e.id = pr.employee_id
            WHERE pr.company_id = $1
              AND pr.status::text IN ('PROCESSED','APPROVED','PAID','Processed','Paid','Verified')`
        : `SELECT pr.employee_id, e.employee_id AS employee_code, pr.payroll_month,
                  pr.esic_coverage_status, pr.employer_esic_contribution, pr.calculation_snapshot
             FROM public.payroll_records pr
             JOIN public.employees e ON e.id = pr.employee_id
            WHERE pr.company_id = $1
              AND pr.payroll_month = ANY($2::date[])
              AND pr.status::text IN ('PROCESSED','APPROVED','PAID','Processed','Paid','Verified')`;
      const res = await query<any>(sql, hasPayrollYear ? [cleanCompany] : [cleanCompany, priorMonthDates]);
      return (res.rows || []).map((r: any) => {
        const snap = r.calculation_snapshot && typeof r.calculation_snapshot === 'object' ? r.calculation_snapshot : null;
        let pm = Number(r.payroll_month);
        let py = Number(r.payroll_year);
        if (!Number.isFinite(pm) || pm < 1 || pm > 12) {
          const dt = r.payroll_month instanceof Date ? r.payroll_month : new Date(String(r.payroll_month || ''));
          if (!Number.isNaN(dt.getTime())) {
            pm = dt.getUTCMonth() + 1;
            py = dt.getUTCFullYear();
          }
        }
        const esicAmt = Number(r.esic_amount ?? snap?.esicAmount ?? snap?.esiDeduction ?? 0) || 0;
        const esicCov = Boolean(r.esic_coverage_status || esicAmt > 0 || snap?.esicCovered);
        return {
          employeeId: r.employee_code || r.employee_id,
          payrollMonth: pm,
          payrollYear: py,
          esicAmount: esicAmt,
          esicCovered: esicCov,
        } as FullPayrollCalculationResult;
      });
    } catch {
      return [];
    }
  }

  /**
   * Returns lowercase employee codes and UUIDs that already have a Paid or locked
   * payroll_records row for the given company and month, so batch processing never
   * overwrites or double-deducts finalized salary records.
   */
  async getLockedEmployeeIdsForPeriod(month: number, year: number, companyId = 'company-a'): Promise<Set<string>> {
    const locked = new Set<string>();
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    const monthIso = `${year}-${String(month).padStart(2, '0')}-01`;
    try {
      const [hasPayrollYear, hasIsLocked] = await Promise.all([
        hasDatabaseColumn('payroll_records', 'payroll_year').catch(() => false),
        hasDatabaseColumn('payroll_records', 'is_locked').catch(() => false),
      ]);
      const lockedCond = hasIsLocked
        ? `(LOWER(pr.status::text) = 'paid' OR COALESCE(pr.is_locked, FALSE) = TRUE)`
        : `LOWER(pr.status::text) = 'paid'`;
      const sql = hasPayrollYear
        ? `SELECT pr.employee_id::text AS emp_uuid, e.employee_id AS emp_code
             FROM public.payroll_records pr
             LEFT JOIN public.employees e ON e.id = pr.employee_id
            WHERE pr.company_id = $1 AND pr.payroll_month = $2 AND pr.payroll_year = $3 AND ${lockedCond}`
        : `SELECT pr.employee_id::text AS emp_uuid, e.employee_id AS emp_code
             FROM public.payroll_records pr
             LEFT JOIN public.employees e ON e.id = pr.employee_id
            WHERE pr.company_id = $1 AND pr.payroll_month = $2::date AND ${lockedCond}`;
      const params = hasPayrollYear ? [cleanCompany, month, year] : [cleanCompany, monthIso];
      const res = await query<{ emp_uuid?: string; emp_code?: string }>(sql, params);
      for (const row of res.rows || []) {
        if (row.emp_uuid) locked.add(String(row.emp_uuid).trim().toLowerCase());
        if (row.emp_code) locked.add(String(row.emp_code).trim().toLowerCase());
      }
    } catch {
      // Non-fatal fallback
    }
    return locked;
  }

  async saveProcessedRun(
    runId: string,
    records: FullPayrollCalculationResult[],
    processorName: string,
    options?: { allowRecalculateProcessed?: boolean; forceApproved?: boolean; companyId?: string }
  ): Promise<PayrollRunModel> {
    const scopedCompany = options?.companyId ? String(options.companyId).trim() : undefined;
    let run: PayrollRunModel | null = await this.getRunById(runId, scopedCompany);
    if (!run) {
      run = inMemoryRuns.find(
        r => r.id === runId && (!scopedCompany || (r.companyId || 'company-a') === scopedCompany)
      ) || null;
    }
    if (!run) {
      throw new Error(`Payroll run ${runId} not found`);
    }
    const cleanCompany = scopedCompany || run.companyId || 'company-a';

    if (run.status === 'PAID') {
      throw new Error('Cannot re-process an already PAID payroll run');
    }
    if (run.status === 'APPROVED' && !options?.forceApproved) {
      throw new Error('Approved payroll run is locked and cannot be reprocessed without explicit authorization');
    }
    const previousRun = { ...run };

    const totalGross = records.reduce((acc, r) => acc + r.grossSalary, 0);
    const totalDeductions = records.reduce((acc, r) => acc + r.totalDeductions, 0);
    const totalNet = records.reduce((acc, r) => acc + r.netSalary, 0);

    run.status = 'PROCESSED';
    run.companyId = cleanCompany;
    run.totalEmployees = records.length;
    run.totalGross = Number(totalGross.toFixed(2));
    run.totalDeductions = Number(totalDeductions.toFixed(2));
    run.totalNet = Number(totalNet.toFixed(2));
    run.processedBy = processorName;
    run.processedAt = new Date().toISOString();
    run.updatedAt = new Date().toISOString();

    inMemoryRecords.set(runId, records.map(r => ({ ...r, companyId: cleanCompany })));

    const hasPgRun = await query<{ id: string }>(
      `SELECT id FROM public.payroll_runs WHERE id = $1 AND company_id = $2 LIMIT 1`,
      [runId, cleanCompany]
    ).then(r => Boolean(r.rows?.[0]?.id)).catch(() => false);

    if (hasPgRun) {
      try {
        const [
          hasPayrollYear,
          hasPayrollRunId,
          hasSalaryStructureId,
          hasCalcSnapshot,
          hasIsLocked,
        ] = await Promise.all([
          hasDatabaseColumn('payroll_records', 'payroll_year').catch(() => false),
          hasDatabaseColumn('payroll_records', 'payroll_run_id').catch(() => false),
          hasDatabaseColumn('payroll_records', 'salary_structure_id').catch(() => false),
          hasDatabaseColumn('payroll_records', 'calculation_snapshot').catch(() => false),
          hasDatabaseColumn('payroll_records', 'is_locked').catch(() => false),
        ]);

        const round2 = (v: unknown): number => {
          const n = Number(v);
          return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
        };

        await withTransaction(async client => {
          const locked = await client.query(
            `SELECT status FROM public.payroll_runs WHERE id=$1 AND company_id=$2 FOR UPDATE`,
            [runId, cleanCompany]
          );
          if (!locked.rows[0]) throw new Error(`Payroll run ${runId} not found in PostgreSQL`);
          const dbStatus = locked.rows[0].status;
          if (dbStatus === 'PAID' || (dbStatus === 'APPROVED' && !options?.forceApproved)) {
            throw new Error(`Finalized payroll run ${runId} (${dbStatus}) cannot be reprocessed`);
          }

          if (records.length > 0) {
            // Bulk-preload company employees and active salary structures ONCE (eliminates 2N queries)
            const [empRowsRes, ssRowsRes] = await Promise.all([
              client.query<{ id: string; employee_id: string }>(
                `SELECT id, employee_id FROM public.employees WHERE company_id = $1`,
                [cleanCompany]
              ),
              client.query<{ id: string; employee_id: string; effective_from: any; effective_to: any }>(
                `SELECT id, employee_id, effective_from, effective_to
                   FROM public.salary_structures
                  WHERE company_id = $1 AND is_active = TRUE
                  ORDER BY effective_from DESC, updated_at DESC NULLS LAST`,
                [cleanCompany]
              ),
            ]);

            const empUuidByCode = new Map<string, string>();
            for (const er of empRowsRes.rows || []) {
              if (er.employee_id) empUuidByCode.set(String(er.employee_id).trim().toLowerCase(), er.id);
              if (er.id) empUuidByCode.set(String(er.id).trim().toLowerCase(), er.id);
            }

            const ssByEmpUuid = new Map<string, Array<{ id: string; from: string | null; to: string | null }>>();
            const toIsoDate = (v: any): string | null => {
              if (!v) return null;
              if (v instanceof Date) return v.toISOString().slice(0, 10);
              return String(v).slice(0, 10);
            };
            for (const sr of ssRowsRes.rows || []) {
              const k = String(sr.employee_id || '').trim().toLowerCase();
              if (!k) continue;
              const entry = { id: sr.id, from: toIsoDate(sr.effective_from), to: toIsoDate(sr.effective_to) };
              const list = ssByEmpUuid.get(k);
              if (list) list.push(entry);
              else ssByEmpUuid.set(k, [entry]);
            }

            const resolveStructureId = (empUuid: string, periodStartIso: string, periodEndIso: string): string | null => {
              const list = ssByEmpUuid.get(empUuid.toLowerCase()) || [];
              const hit = list.find(s => (!s.from || s.from <= periodEndIso) && (!s.to || s.to >= periodStartIso));
              return hit?.id || list[0]?.id || null;
            };

            if (!hasPayrollYear) {
              // Production & staging schema: payroll_month is DATE ('YYYY-MM-01'), UNIQUE (employee_id, payroll_month),
              // status is hr_payroll_status enum ('Pending' | 'Verified' | 'Processed' | 'Paid').
              const allowedRealStatuses = options?.forceApproved
                ? `('Pending', 'Processed', 'Verified')`
                : `('Pending', 'Processed')`;
              const lockGuard = hasIsLocked ? ` AND COALESCE(public.payroll_records.is_locked, FALSE) = FALSE` : '';

              const prepared: Array<{
                empUuid: string;
                structureId: string | null;
                monthDateIso: string;
                rec: FullPayrollCalculationResult;
              }> = [];

              for (const record of records) {
                const empUuid = empUuidByCode.get(String(record.employeeId || '').trim().toLowerCase());
                if (!empUuid) throw new Error(`Employee ${record.employeeId} not found while saving payroll`);
                const calDaysRec = getCalendarDaysInMonth(record.payrollMonth, record.payrollYear);
                const monthDateIso = `${record.payrollYear}-${String(record.payrollMonth).padStart(2, '0')}-01`;
                const periodEndIso = `${record.payrollYear}-${String(record.payrollMonth).padStart(2, '0')}-${String(calDaysRec).padStart(2, '0')}`;
                prepared.push({
                  empUuid,
                  structureId: resolveStructureId(empUuid, monthDateIso, periodEndIso),
                  monthDateIso,
                  rec: record,
                });
              }

              // Batch UPSERT in chunks of 50 rows for high throughput (500 employees = 10 SQL statements)
              const CHUNK_SIZE = 50;
              for (let offset = 0; offset < prepared.length; offset += CHUNK_SIZE) {
                const chunk = prepared.slice(offset, offset + CHUNK_SIZE);
                const cols = [
                  ...(hasPayrollRunId ? ['payroll_run_id'] : []),
                  ...(hasSalaryStructureId ? ['salary_structure_id'] : []),
                  'employee_id',
                  'payroll_month',
                  'basic_salary',
                  'allowances',
                  'bonus',
                  'tax_deduction',
                  'leave_deduction',
                  'working_days',
                  'present_days',
                  'paid_leaves',
                  'unpaid_leaves',
                  'overtime_hours',
                  'overtime_rate',
                  'ot_variable_amount',
                  'calendar_days_in_month',
                  'salary_divisor_used',
                  'salary_divisor_mode',
                  'employer_pf_rate',
                  'employer_pf_contribution',
                  'employer_esic_rate',
                  'employer_esic_contribution',
                  'esic_coverage_status',
                  'late_attendance_deduction',
                  'late_count',
                  'late_policy_details',
                  'net_salary',
                  'status',
                  'needs_recalculation',
                  'calculation_version',
                  'settings_version',
                  ...(hasCalcSnapshot ? ['calculation_snapshot'] : []),
                  'company_id',
                ];

                const valuesSql: string[] = [];
                const params: any[] = [];
                for (const item of chunk) {
                  const r = item.rec;
                  const allowances = round2(
                    (r.da || 0) +
                    (r.conveyance || 0) +
                    (r.hra || 0) +
                    (r.attendanceBonus || 0) +
                    (r.incentive || 0) +
                    (r.commission || 0) +
                    (r.otherEarnings || 0)
                  );
                  const statutoryCombined = round2((r.pfAmount || 0) + (r.esicAmount || 0) + (r.professionalTax || 0));
                  const rowValues: Array<{ val: any; cast?: string }> = [
                    ...(hasPayrollRunId ? [{ val: runId }] : []),
                    ...(hasSalaryStructureId ? [{ val: item.structureId, cast: '::uuid' }] : []),
                    { val: item.empUuid, cast: '::uuid' },
                    { val: item.monthDateIso, cast: '::date' },
                    { val: round2(r.basicSalary) },
                    { val: allowances },
                    { val: round2(r.bonus) },
                    { val: statutoryCombined },
                    { val: round2(r.lopAmount) },
                    { val: round2(r.workingDays) },
                    { val: round2(r.presentDays) },
                    { val: round2(r.paidLeaveDays) },
                    { val: round2(r.lopDays) },
                    { val: round2(r.overtimeHours) },
                    { val: round2(r.overtimeRate) },
                    { val: round2(r.otVariableAmount ?? r.overtimeAmount) },
                    { val: Number(r.calendarDaysInMonth ?? r.calendarDays) || 30 },
                    { val: round2(r.salaryDivisorUsed ?? r.calendarDaysInMonth ?? r.calendarDays ?? 30) },
                    { val: String(r.salaryDivisorMode || 'CALENDAR_DAYS') },
                    { val: round2(r.employerPfRate ?? 12) },
                    { val: round2(r.employerPfAmount ?? 0) },
                    { val: round2(r.employerEsicRate ?? 3.25) },
                    { val: round2(r.employerEsicAmount ?? 0) },
                    { val: Boolean((r.esicAmount || 0) > 0 || r.esicCovered) },
                    { val: round2(r.lateAttendanceDeduction ?? 0) },
                    { val: Math.max(0, Math.round(Number(r.lateCount ?? 0) || 0)) },
                    { val: r.latePolicyDetails ?? null },
                    { val: round2(r.netSalary) },
                    { val: 'Processed', cast: '::hr_payroll_status' },
                    { val: false },
                    { val: 1 },
                    { val: Number(r.settingsVersion ?? 1) || 1 },
                    ...(hasCalcSnapshot ? [{ val: JSON.stringify(r), cast: '::jsonb' }] : []),
                    { val: cleanCompany },
                  ];

                  const placeholders = rowValues.map((rv) => {
                    params.push(rv.val);
                    return `$${params.length}${rv.cast || ''}`;
                  });
                  valuesSql.push(`(${placeholders.join(',')})`);
                }

                const updateCols = [
                  ...(hasPayrollRunId ? ['payroll_run_id = EXCLUDED.payroll_run_id'] : []),
                  ...(hasSalaryStructureId ? ['salary_structure_id = EXCLUDED.salary_structure_id'] : []),
                  'basic_salary = EXCLUDED.basic_salary',
                  'allowances = EXCLUDED.allowances',
                  'bonus = EXCLUDED.bonus',
                  'tax_deduction = EXCLUDED.tax_deduction',
                  'leave_deduction = EXCLUDED.leave_deduction',
                  'working_days = EXCLUDED.working_days',
                  'present_days = EXCLUDED.present_days',
                  'paid_leaves = EXCLUDED.paid_leaves',
                  'unpaid_leaves = EXCLUDED.unpaid_leaves',
                  'overtime_hours = EXCLUDED.overtime_hours',
                  'overtime_rate = EXCLUDED.overtime_rate',
                  'ot_variable_amount = EXCLUDED.ot_variable_amount',
                  'calendar_days_in_month = EXCLUDED.calendar_days_in_month',
                  'salary_divisor_used = EXCLUDED.salary_divisor_used',
                  'salary_divisor_mode = EXCLUDED.salary_divisor_mode',
                  'employer_pf_rate = EXCLUDED.employer_pf_rate',
                  'employer_pf_contribution = EXCLUDED.employer_pf_contribution',
                  'employer_esic_rate = EXCLUDED.employer_esic_rate',
                  'employer_esic_contribution = EXCLUDED.employer_esic_contribution',
                  'esic_coverage_status = EXCLUDED.esic_coverage_status',
                  'late_attendance_deduction = EXCLUDED.late_attendance_deduction',
                  'late_count = EXCLUDED.late_count',
                  'late_policy_details = EXCLUDED.late_policy_details',
                  'net_salary = EXCLUDED.net_salary',
                  `status = 'Processed'::hr_payroll_status`,
                  'needs_recalculation = FALSE',
                  'calculation_version = COALESCE(public.payroll_records.calculation_version, 1) + 1',
                  'settings_version = EXCLUDED.settings_version',
                  ...(hasCalcSnapshot ? ['calculation_snapshot = EXCLUDED.calculation_snapshot'] : []),
                  'company_id = EXCLUDED.company_id',
                  'updated_at = NOW()',
                ];

                await client.query(
                  `INSERT INTO public.payroll_records (${cols.join(', ')})
                   VALUES ${valuesSql.join(', ')}
                   ON CONFLICT (employee_id, payroll_month) DO UPDATE SET
                     ${updateCols.join(', ')}
                   WHERE public.payroll_records.status::text IN ${allowedRealStatuses}${lockGuard}`,
                  params
                );
              }
            } else {
              // Legacy 001 schema path (where payroll_year integer column exists)
              const allowedUpdateStatuses = options?.forceApproved
                ? `('DRAFT', 'PROCESSED', 'APPROVED')`
                : options?.allowRecalculateProcessed !== false
                  ? `('DRAFT', 'PROCESSED')`
                  : `('DRAFT')`;
              for (const record of records) {
                const empUuid = empUuidByCode.get(String(record.employeeId || '').trim().toLowerCase());
                if (!empUuid) throw new Error(`Employee ${record.employeeId} not found while saving payroll`);
                const calDaysRec = getCalendarDaysInMonth(record.payrollMonth, record.payrollYear);
                const periodStartIso = `${record.payrollYear}-${String(record.payrollMonth).padStart(2, '0')}-01`;
                const periodEndIso = `${record.payrollYear}-${String(record.payrollMonth).padStart(2, '0')}-${String(calDaysRec).padStart(2, '0')}`;
                const structureId = resolveStructureId(empUuid, periodStartIso, periodEndIso);
                if (hasCalcSnapshot) {
                  await client.query(
                    `INSERT INTO public.payroll_records(payroll_run_id,employee_id,salary_structure_id,payroll_month,payroll_year,
                       basic_salary,da,conveyance,hra,attendance_bonus,overtime_amount,overtime_hours,overtime_rate,ot_variable_amount,
                       bonus,incentive,commission,other_earnings,gross_salary,pf_base,pf_rate,pf_amount,esic_base,esic_rate,esic_amount,
                       professional_tax,lop_days,lop_amount,late_attendance_deduction,late_count,late_policy_details,
                       advance_recovery,loan_recovery,other_deductions,total_deductions,net_salary,status,needs_recalculation,
                       calculation_version,settings_version,calculation_snapshot,company_id)
                     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,'PROCESSED',FALSE,1,$37,$38::jsonb,$39)
                     ON CONFLICT(employee_id,payroll_month,payroll_year) DO UPDATE SET
                       payroll_run_id=EXCLUDED.payroll_run_id,salary_structure_id=EXCLUDED.salary_structure_id,
                       basic_salary=EXCLUDED.basic_salary,da=EXCLUDED.da,conveyance=EXCLUDED.conveyance,hra=EXCLUDED.hra,
                       attendance_bonus=EXCLUDED.attendance_bonus,overtime_amount=EXCLUDED.overtime_amount,
                       overtime_hours=EXCLUDED.overtime_hours,overtime_rate=EXCLUDED.overtime_rate,ot_variable_amount=EXCLUDED.ot_variable_amount,
                       bonus=EXCLUDED.bonus,incentive=EXCLUDED.incentive,commission=EXCLUDED.commission,other_earnings=EXCLUDED.other_earnings,
                       gross_salary=EXCLUDED.gross_salary,pf_base=EXCLUDED.pf_base,pf_rate=EXCLUDED.pf_rate,pf_amount=EXCLUDED.pf_amount,
                       esic_base=EXCLUDED.esic_base,esic_rate=EXCLUDED.esic_rate,esic_amount=EXCLUDED.esic_amount,
                       professional_tax=EXCLUDED.professional_tax,lop_days=EXCLUDED.lop_days,lop_amount=EXCLUDED.lop_amount,
                       late_attendance_deduction=EXCLUDED.late_attendance_deduction,late_count=EXCLUDED.late_count,late_policy_details=EXCLUDED.late_policy_details,
                       advance_recovery=EXCLUDED.advance_recovery,loan_recovery=EXCLUDED.loan_recovery,
                       other_deductions=EXCLUDED.other_deductions,total_deductions=EXCLUDED.total_deductions,
                       net_salary=EXCLUDED.net_salary,status='PROCESSED',needs_recalculation=FALSE,
                       calculation_version=COALESCE(public.payroll_records.calculation_version, 1) + 1,
                       settings_version=EXCLUDED.settings_version,calculation_snapshot=EXCLUDED.calculation_snapshot,
                       company_id=EXCLUDED.company_id,updated_at=NOW()
                     WHERE public.payroll_records.status IN ${allowedUpdateStatuses}`,
                    [
                      runId, empUuid, structureId, record.payrollMonth, record.payrollYear,
                      record.basicSalary, record.da, record.conveyance, record.hra, record.attendanceBonus,
                      record.overtimeAmount, record.overtimeHours, record.overtimeRate, record.otVariableAmount ?? record.overtimeAmount,
                      record.bonus, record.incentive, record.commission, record.otherEarnings, record.grossSalary,
                      record.pfBase, record.pfRate, record.pfAmount, record.esicBase, record.esicRate, record.esicAmount,
                      record.professionalTax, record.lopDays, record.lopAmount,
                      record.lateAttendanceDeduction ?? 0, record.lateCount ?? 0, record.latePolicyDetails ?? null,
                      record.advanceRecovery, record.loanRecovery, record.otherDeductions, record.totalDeductions, record.netSalary,
                      record.settingsVersion ?? 1, JSON.stringify(record), cleanCompany,
                    ]
                  );
                } else {
                  await client.query(
                    `INSERT INTO public.payroll_records(payroll_run_id,employee_id,salary_structure_id,payroll_month,payroll_year,
                       basic_salary,da,conveyance,hra,attendance_bonus,overtime_amount,bonus,incentive,commission,other_earnings,
                       gross_salary,pf_base,pf_rate,pf_amount,esic_base,esic_rate,esic_amount,professional_tax,lop_days,lop_amount,
                       advance_recovery,loan_recovery,other_deductions,total_deductions,net_salary,status,needs_recalculation,company_id)
                     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,'PROCESSED',FALSE,$31)
                     ON CONFLICT(employee_id,payroll_month,payroll_year) DO UPDATE SET
                       payroll_run_id=EXCLUDED.payroll_run_id,salary_structure_id=EXCLUDED.salary_structure_id,
                       basic_salary=EXCLUDED.basic_salary,da=EXCLUDED.da,conveyance=EXCLUDED.conveyance,hra=EXCLUDED.hra,
                       attendance_bonus=EXCLUDED.attendance_bonus,overtime_amount=EXCLUDED.overtime_amount,bonus=EXCLUDED.bonus,
                       incentive=EXCLUDED.incentive,commission=EXCLUDED.commission,other_earnings=EXCLUDED.other_earnings,
                       gross_salary=EXCLUDED.gross_salary,pf_base=EXCLUDED.pf_base,pf_rate=EXCLUDED.pf_rate,pf_amount=EXCLUDED.pf_amount,
                       esic_base=EXCLUDED.esic_base,esic_rate=EXCLUDED.esic_rate,esic_amount=EXCLUDED.esic_amount,
                       professional_tax=EXCLUDED.professional_tax,lop_days=EXCLUDED.lop_days,lop_amount=EXCLUDED.lop_amount,
                       advance_recovery=EXCLUDED.advance_recovery,loan_recovery=EXCLUDED.loan_recovery,
                       other_deductions=EXCLUDED.other_deductions,total_deductions=EXCLUDED.total_deductions,
                       net_salary=EXCLUDED.net_salary,status='PROCESSED',needs_recalculation=FALSE,company_id=EXCLUDED.company_id,updated_at=NOW()
                     WHERE public.payroll_records.status IN ${allowedUpdateStatuses}`,
                    [runId, empUuid, structureId, record.payrollMonth, record.payrollYear,
                      record.basicSalary, record.da, record.conveyance, record.hra, record.attendanceBonus, record.overtimeAmount,
                      record.bonus, record.incentive, record.commission, record.otherEarnings, record.grossSalary,
                      record.pfBase, record.pfRate, record.pfAmount, record.esicBase, record.esicRate, record.esicAmount,
                      record.professionalTax, record.lopDays, record.lopAmount, record.advanceRecovery, record.loanRecovery,
                      record.otherDeductions, record.totalDeductions, record.netSalary, cleanCompany]
                  );
                }
              }
            }
          }

          await client.query(
            `UPDATE public.payroll_runs SET status='PROCESSED',total_employees=$2,total_gross=$3,
               total_deductions=$4,total_net=$5,processed_by_name=$6,processed_at=$7,updated_at=NOW() WHERE id=$1 AND company_id=$8`,
            [runId, run.totalEmployees, run.totalGross, run.totalDeductions, run.totalNet, processorName, run.processedAt, cleanCompany]
          );

          // Sync company_settings.payroll_records_data inside the SAME transaction client (saves 2 extra pool checkouts)
          try {
            const csRes = await client.query<{ id: string; setting_val: any }>(
              `SELECT id, setting_val FROM public.company_settings WHERE setting_key = 'payroll_records_data' AND company_id = $1 LIMIT 1`,
              [cleanCompany]
            );
            const csData = csRes.rows?.[0] || null;

            const currentRecords: any[] = Array.isArray(csData?.setting_val) ? csData!.setting_val : [];
            const lockedCurrent = currentRecords.filter(
              cr => cr && (cr.status === 'Paid' || cr.status === 'PAID' || cr.status === 'APPROVED' || cr.isLocked) && !options?.forceApproved
            );
            const parseMonthNumSafe = (v: unknown): number => {
              const n = Number(v);
              if (Number.isFinite(n) && n >= 1 && n <= 12) return n;
              const names = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
              const low = String(v || '').trim().toLowerCase();
              const idx = names.findIndex(m => low.startsWith(m.slice(0, 3)));
              return idx >= 0 ? idx + 1 : 0;
            };
            const nonLockedUpdated = records.filter(
              r => !lockedCurrent.some(lc =>
                lc.employeeId === r.employeeId &&
                parseMonthNumSafe(lc.payrollMonth ?? lc.month) === r.payrollMonth &&
                Number(lc.payrollYear ?? lc.year) === r.payrollYear
              )
            );
            const mergedRecords = [
              ...lockedCurrent,
              ...nonLockedUpdated,
              ...currentRecords.filter(
                cr =>
                  !lockedCurrent.includes(cr) &&
                  !nonLockedUpdated.some(r =>
                    r.employeeId === cr.employeeId &&
                    r.payrollMonth === parseMonthNumSafe(cr.payrollMonth ?? cr.month) &&
                    r.payrollYear === Number(cr.payrollYear ?? cr.year)
                  )
              ),
            ];

            if (csData?.id) {
              await client.query(
                `UPDATE public.company_settings SET setting_val = $1::jsonb, updated_at = NOW() WHERE id = $2`,
                [JSON.stringify(mergedRecords), csData.id]
              );
            } else {
              await client.query(
                `INSERT INTO public.company_settings (company_id, setting_key, setting_val) VALUES ($2, 'payroll_records_data', $1::jsonb)
                 ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_val = EXCLUDED.setting_val, updated_at = NOW()`,
                [JSON.stringify(mergedRecords), cleanCompany]
              );
            }
          } catch {
            // Non-fatal compatibility sync
          }
        });
      } catch (err) {
        Object.assign(run, previousRun);
        inMemoryRecords.delete(runId);
        throw err;
      }
    }

    return run;
  }

  async updateRunStatus(runId: string, status: PayrollRunStatus, approverName?: string, companyId?: string): Promise<PayrollRunModel> {
    const scopedCompany = companyId ? String(companyId).trim() : undefined;
    let run: PayrollRunModel | null = await this.getRunById(runId, scopedCompany);
    if (!run) {
      run = inMemoryRuns.find(
        r => r.id === runId && (!scopedCompany || (r.companyId || 'company-a') === scopedCompany)
      ) || null;
    }
    if (!run) {
      throw new Error(`Payroll run ${runId} not found`);
    }
    const cleanCompany = scopedCompany || run.companyId || 'company-a';

    if (run.status === 'PAID' && status !== 'PAID') {
      throw new Error('Cannot change status of an already PAID payroll run');
    }

    if (status === 'PAID' && run.status !== 'APPROVED') {
      throw new Error('Payroll run must be APPROVED before it can be marked as PAID');
    }
    const previousRun = { ...run };

    run.status = status;
    run.updatedAt = new Date().toISOString();

    if (status === 'APPROVED') {
      run.approvedBy = approverName || 'Authorized Signatory';
      run.approvedAt = new Date().toISOString();
    } else if (status === 'PAID') {
      run.paidAt = new Date().toISOString();
    }

    // Direct PostgreSQL status update when persisted in PG
    let updatedDirectPg = false;
    try {
      const updRun = await query(
        `UPDATE public.payroll_runs
            SET status = $2,
                approved_by_name = COALESCE($3, approved_by_name),
                approved_at = COALESCE($4::timestamptz, approved_at),
                paid_at = COALESCE($5::timestamptz, paid_at),
                updated_at = NOW()
          WHERE id = $1 AND company_id = $6
          RETURNING id`,
        [runId, run.status, run.approvedBy || null, run.approvedAt || null, run.paidAt || null, cleanCompany]
      );
      if (updRun.rows?.[0]?.id) {
        updatedDirectPg = true;
        if (status === 'APPROVED' || status === 'PAID') {
          const [hasPayrollYear, hasPayrollRunId, hasIsLocked] = await Promise.all([
            hasDatabaseColumn('payroll_records', 'payroll_year').catch(() => false),
            hasDatabaseColumn('payroll_records', 'payroll_run_id').catch(() => false),
            hasDatabaseColumn('payroll_records', 'is_locked').catch(() => false),
          ]);
          if (hasPayrollYear) {
            await query(
              `UPDATE public.payroll_records SET status = $2, updated_at = NOW() WHERE payroll_run_id = $1 AND company_id = $3`,
              [runId, status, cleanCompany]
            );
          } else {
            const enumStatus = status === 'PAID' ? 'Paid' : 'Verified';
            const monthIso = `${run.payrollYear}-${String(run.payrollMonth).padStart(2, '0')}-01`;
            const updParams: any[] = [enumStatus, cleanCompany, monthIso];
            let lockClause = '';
            if (status === 'PAID' && hasIsLocked) {
              updParams.push(approverName || run.approvedBy || 'Authorized Signatory');
              lockClause = `, is_locked = TRUE, locked_at = COALESCE(locked_at, NOW()), locked_by = COALESCE(locked_by, $${updParams.length})`;
            }
            let matchClause = `payroll_month = $3::date`;
            if (hasPayrollRunId) {
              updParams.push(runId);
              matchClause = `(payroll_run_id = $${updParams.length} OR payroll_month = $3::date)`;
            }
            await query(
              `UPDATE public.payroll_records
                  SET status = $1::hr_payroll_status${lockClause}, updated_at = NOW()
                WHERE company_id = $2
                  AND ${matchClause}
                  AND LOWER(status::text) != 'paid'`,
              updParams
            );
          }
          try {
            const csRes = await query<{ id: string; setting_val: any }>(
              `SELECT id, setting_val FROM public.company_settings WHERE setting_key = 'payroll_records_data' AND company_id = $1 LIMIT 1`,
              [cleanCompany]
            );
            const csData = csRes.rows?.[0];
            if (csData?.id && Array.isArray(csData.setting_val)) {
              const displayStatus = status === 'PAID' ? 'Paid' : 'APPROVED';
              const updatedList = csData.setting_val.map((entry: any) => {
                if (!entry || typeof entry !== 'object') return entry;
                const entryMonth = Number(entry.payrollMonth ?? 0);
                const entryYear = Number(entry.payrollYear ?? entry.year ?? 0);
                if (entryMonth === run!.payrollMonth && entryYear === run!.payrollYear) {
                  return {
                    ...entry,
                    status: displayStatus,
                    isLocked: status === 'PAID' ? true : entry.isLocked,
                    updatedAt: run!.updatedAt,
                  };
                }
                return entry;
              });
              await query(
                `UPDATE public.company_settings SET setting_val = $1::jsonb, updated_at = NOW() WHERE id = $2`,
                [JSON.stringify(updatedList), csData.id]
              );
            }
          } catch {
            // Non-fatal compatibility sync
          }
        }
      }
    } catch {
      // Fall through to Supabase client fallback
    }

    if (!updatedDirectPg && isRealSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        const payload: any = {
          status: run.status,
          updated_at: run.updatedAt,
        };
        if (run.approvedBy) payload.approved_by_name = run.approvedBy;
        if (run.approvedAt) payload.approved_at = run.approvedAt;
        if (run.paidAt) payload.paid_at = run.paidAt;

        const { error } = await supabase
          .from('payroll_runs')
          .update(payload)
          .eq('id', runId)
          .eq('company_id', cleanCompany);
        if (error) throw new Error(`Payroll status update failed: ${error.message}`);
        if (status === 'APPROVED' || status === 'PAID') {
          const { error: recordError } = await supabase
            .from('payroll_records')
            .update({ status, updated_at: run.updatedAt })
            .eq('payroll_run_id', runId)
            .eq('company_id', cleanCompany);
          if (recordError) throw new Error(`Payroll record finalization failed: ${recordError.message}`);
          // Keep company_settings.payroll_records_data synchronized with authoritative run status
          try {
            const { data: csData } = await supabase
              .from('company_settings')
              .select('id, setting_val')
              .eq('company_id', cleanCompany)
              .eq('setting_key', 'payroll_records_data')
              .maybeSingle();
            if (csData?.id && Array.isArray(csData.setting_val)) {
              const displayStatus = status === 'PAID' ? 'Paid' : 'APPROVED';
              const updatedList = csData.setting_val.map((entry: any) => {
                if (!entry || typeof entry !== 'object') return entry;
                const entryMonth = Number(entry.payrollMonth ?? 0);
                const entryYear = Number(entry.payrollYear ?? entry.year ?? 0);
                if (entryMonth === run!.payrollMonth && entryYear === run!.payrollYear) {
                  return {
                    ...entry,
                    status: displayStatus,
                    isLocked: status === 'PAID' ? true : entry.isLocked,
                    updatedAt: run!.updatedAt,
                  };
                }
                return entry;
              });
              await supabase
                .from('company_settings')
                .update({ setting_val: updatedList, updated_at: run.updatedAt })
                .eq('id', csData.id);
            }
          } catch {
            // Non-fatal compatibility sync
          }
        }
      } catch (err) {
        Object.assign(run, previousRun);
        throw err;
      }
    }

    return run;
  }

  async getRecordsForRun(runId: string, companyId?: string): Promise<FullPayrollCalculationResult[]> {
    const cleanCompany = companyId ? String(companyId).trim() : undefined;
    try {
      const [hasPayrollRunId, hasSalaryStructureId, hasPayrollAttendance] = await Promise.all([
        hasDatabaseColumn('payroll_records', 'payroll_run_id').catch(() => false),
        hasDatabaseColumn('payroll_records', 'salary_structure_id').catch(() => false),
        hasDatabaseColumn('payroll_attendance', 'payroll_record_id').catch(() => false),
      ]);
      if (hasPayrollRunId) {
        const ssSelect = hasSalaryStructureId ? ', ss.monthly_salary' : '';
        const ssJoin = hasSalaryStructureId ? 'LEFT JOIN public.salary_structures ss ON ss.id = pr.salary_structure_id' : '';
        const paSelect = hasPayrollAttendance ? ', pa.working_days, pa.present_days, pa.overtime_hours' : '';
        const paJoin = hasPayrollAttendance ? 'LEFT JOIN public.payroll_attendance pa ON pa.payroll_record_id = pr.id' : '';
        const companyFilter = cleanCompany ? 'AND pr.company_id = $2' : '';
        const sql = `SELECT pr.*, e.employee_id AS employee_code, e.status AS employee_status,
                            TRIM(COALESCE(e.first_name, '') || ' ' || COALESCE(e.last_name, '')) AS employee_name,
                            e.designation, d.name AS department_name${ssSelect}${paSelect}
                       FROM public.payroll_records pr
                       JOIN public.employees e ON e.id = pr.employee_id
                       LEFT JOIN public.departments d ON d.id = e.department_id
                       ${ssJoin}
                       ${paJoin}
                      WHERE pr.payroll_run_id = $1
                        ${companyFilter}
                        AND LOWER(COALESCE(e.status::text, 'active')) = 'active'
                      ORDER BY e.employee_id`;
        const result = await query(sql, cleanCompany ? [runId, cleanCompany] : [runId]);
        if (Array.isArray(result.rows)) {
          return result.rows
            .filter(row => !isCeoOrOwnerEmployee({ employeeId: row.employee_code, designation: row.designation }))
            .map(mapPayrollRecord)
            .filter(r => r.employeeId !== 'VRM-001' && r.employeeId !== 'EMP-000');
        }
      }
    } catch (err) {
      if (isRealSupabaseConfigured()) throw err;
    }
    const mem = inMemoryRecords.get(runId) || [];
    return cleanCompany ? mem.filter(r => (r.companyId || 'company-a') === cleanCompany) : mem;
  }

  async getAllProcessedRecords(companyId = 'company-a'): Promise<FullPayrollCalculationResult[]> {
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    // Build authoritative SQL-Active non-CEO employee set for this company so Inactive/CEO/cross-tenant records never leak
    const activeEmpSet = new Set<string>();
    let hasActiveDirectory = false;
    try {
      const activeEmps = await employeeRepository.getAllEmployees({ includeInactive: false, companyId: cleanCompany });
      hasActiveDirectory = true;
      for (const emp of activeEmps) {
        const st = String(emp.status || 'Active').trim().toLowerCase();
        if (st !== 'active' || isCeoOrOwnerEmployee(emp as any)) continue;
        if (emp.employeeId) activeEmpSet.add(String(emp.employeeId).trim().toUpperCase());
        if (emp.id) activeEmpSet.add(String(emp.id).trim().toUpperCase());
      }
    } catch (err) {
      console.warn('[PayrollRepository] active employee lookup warning:', err);
    }

    const isAllowedActiveEmployee = (code: string, row?: any): boolean => {
      if (!code || code === 'VRM-001' || code === 'EMP-000') return false;
      if (row && isCeoOrOwnerEmployee({ employeeId: code, designation: row.designation, departmentName: row.department_name || row.department })) {
        return false;
      }
      if (hasActiveDirectory) {
        return activeEmpSet.has(code);
      }
      return true;
    };

    // Pre-load Web company_settings payroll_records_data indexed by (CODE_YEAR_MONTH)
    const settingsByKey = new Map<string, FullPayrollCalculationResult>();
    try {
      const settingsRes = await query(
        `SELECT setting_val FROM public.company_settings WHERE setting_key = 'payroll_records_data' AND company_id = $1 LIMIT 1`,
        [cleanCompany]
      );
      const val = settingsRes.rows[0]?.setting_val;
      if (Array.isArray(val)) {
        for (const raw of val) {
          if (!raw || typeof raw !== 'object') continue;
          const mapped = mapSettingsPayrollRecord(raw);
          mapped.companyId = cleanCompany;
          const code = (mapped.employeeId || '').toUpperCase();
          if (!isAllowedActiveEmployee(code, raw)) continue;
          const key = `${code}_${mapped.payrollYear}_${mapped.payrollMonth}`;
          settingsByKey.set(key, mapped);
        }
      }
    } catch (err) {
      console.warn('[PayrollRepository] company_settings payroll_records_data read warning:', err);
    }

    const merged = new Map<string, FullPayrollCalculationResult>();
    try {
      const [hasPayrollYear, hasSalaryStructureId, hasPayrollAttendance] = await Promise.all([
        hasDatabaseColumn('payroll_records', 'payroll_year').catch(() => false),
        hasDatabaseColumn('payroll_records', 'salary_structure_id').catch(() => false),
        hasDatabaseColumn('payroll_attendance', 'payroll_record_id').catch(() => false),
      ]);
      const sql = hasPayrollYear && hasSalaryStructureId && hasPayrollAttendance
        ? `SELECT pr.*, e.employee_id AS employee_code, e.status AS employee_status,
                  TRIM(COALESCE(e.first_name, '') || ' ' || COALESCE(e.last_name, '')) AS employee_name,
                  e.designation, d.name AS department_name,
                  ss.monthly_salary, pa.working_days, pa.present_days, pa.overtime_hours
             FROM public.payroll_records pr
             JOIN public.employees e ON e.id = pr.employee_id
             LEFT JOIN public.departments d ON d.id = e.department_id
             LEFT JOIN public.salary_structures ss ON ss.id = pr.salary_structure_id
             LEFT JOIN public.payroll_attendance pa ON pa.payroll_record_id = pr.id
            WHERE pr.status::text IN ('PROCESSED','APPROVED','PAID','Processed','Paid','Verified')
              AND LOWER(COALESCE(e.status::text, 'active')) = 'active'
              AND pr.company_id = $1
              AND e.company_id = $1
            ORDER BY pr.payroll_year DESC, pr.payroll_month DESC, e.employee_id`
        : `SELECT pr.*, e.employee_id AS employee_code, e.status AS employee_status,
                  TRIM(COALESCE(e.first_name, '') || ' ' || COALESCE(e.last_name, '')) AS employee_name,
                  e.designation, d.name AS department_name
             FROM public.payroll_records pr
             JOIN public.employees e ON e.id = pr.employee_id
             LEFT JOIN public.departments d ON d.id = e.department_id
            WHERE pr.status::text IN ('PROCESSED','APPROVED','PAID','Processed','Paid','Verified','Pending')
              AND LOWER(COALESCE(e.status::text, 'active')) = 'active'
              AND pr.company_id = $1
              AND e.company_id = $1
            ORDER BY pr.payroll_month DESC, e.employee_id`;
      const result = await query(sql, [cleanCompany]);
      for (const row of result.rows) {
        const mapped = mapPayrollRecord(row);
        mapped.companyId = cleanCompany;
        const code = (mapped.employeeId || '').toUpperCase();
        if (!isAllowedActiveEmployee(code, row)) continue;
        const periodKey = `${mapped.payrollYear}_${mapped.payrollMonth}`;
        const key = `${code}_${periodKey}`;
        const savedOverlay = settingsByKey.get(key);
        if (!merged.has(key)) {
          if (savedOverlay) {
            const statusRank = (s: unknown): number => {
              const up = String(s || '').trim().toUpperCase();
              if (up === 'PAID') return 4;
              if (up === 'SENT TO ACCOUNTS') return 3;
              if (up === 'APPROVED' || up === 'VERIFIED') return 2;
              if (up === 'PROCESSED') return 1;
              return 0;
            };
            const authoritativeStatus =
              statusRank((mapped as any).status) > statusRank((savedOverlay as any).status)
                ? (mapped as any).status
                : (savedOverlay as any).status;
            // Overlay Web's authoritative `company_settings.payroll_records_data` ON TOP of legacy SQL
            // `payroll_records` so complete earnings/deductions breakdowns (Basic/HRA/DA/Conv, EPF, ESIC,
            // PT, Late, calendar day summary, withPf) are never overwritten by legacy SQL zero/lumped columns.
            const hasRichMappedBreakdown =
              Array.isArray(mapped.earningsBreakdown) && mapped.earningsBreakdown.length > 0;
            merged.set(key, {
              ...mapped,
              ...savedOverlay,
              ...(hasRichMappedBreakdown ? mapped : {}),
              employeeId: mapped.employeeId || savedOverlay.employeeId,
              ...((mapped as any).employeeName ? { employeeName: (mapped as any).employeeName } : {}),
              ...((mapped as any).designation ? { designation: (mapped as any).designation } : {}),
              ...((mapped as any).department ? { department: (mapped as any).department } : {}),
              companyId: cleanCompany,
              earningsBreakdown: hasRichMappedBreakdown
                ? mapped.earningsBreakdown
                : (savedOverlay.earningsBreakdown || []),
              deductionsBreakdown: (hasRichMappedBreakdown && Array.isArray(mapped.deductionsBreakdown) && mapped.deductionsBreakdown.length > 0)
                ? mapped.deductionsBreakdown
                : (savedOverlay.deductionsBreakdown || []),
              status: authoritativeStatus,
            });
          } else {
            merged.set(key, mapped);
          }
        }
      }
    } catch (err) {
      if (settingsByKey.size === 0 && isRealSupabaseConfigured()) throw err;
      if (isRealSupabaseConfigured()) {
        console.warn('[PayrollRepository] relational payroll_records read warning:', err);
      }
    }

    for (const [key, rec] of settingsByKey.entries()) {
      if (!merged.has(key)) {
        merged.set(key, rec);
      }
    }

    if (merged.size > 0) {
      return Array.from(merged.values()).sort((a, b) =>
        b.payrollYear - a.payrollYear ||
        b.payrollMonth - a.payrollMonth ||
        String(a.employeeId).localeCompare(String(b.employeeId))
      );
    }

    const all: FullPayrollCalculationResult[] = [];
    for (const recs of inMemoryRecords.values()) {
      for (const r of recs) {
        if ((r.companyId || 'company-a') === cleanCompany) {
          all.push(r);
        }
      }
    }
    return all;
  }

  async getRecordForEmployee(
    employeeId: string,
    month?: number,
    year?: number,
    companyId = 'company-a'
  ): Promise<FullPayrollCalculationResult | null> {
    const all = await this.getAllProcessedRecords(companyId);
    return (
      all.find(r => {
        const matchesEmp = r.employeeId?.toLowerCase().trim() === employeeId.toLowerCase().trim();
        if (!month || !year) return matchesEmp;
        return matchesEmp && r.payrollMonth === month && r.payrollYear === year;
      }) || null
    );
  }

  /**
   * Checks whether an employee was already covered under ESIC in an earlier month
   * of the SAME half-yearly ESIC contribution period (Apr-Sep or Oct-Mar).
   * Used to enforce the statutory ESIC contribution-period continuation rule.
   */
  async wasEmployeeEsicCoveredInPeriod(
    employeeId: string,
    month: number,
    year: number,
    companyId = 'company-a',
    preloadedRecords?: FullPayrollCalculationResult[]
  ): Promise<{
    covered: boolean;
    period: EsicContributionPeriodInfo;
    matchedMonth?: { month: number; year: number };
  }> {
    const period = getEsicContributionPeriod(month, year);
    if (!period.priorMonths.length) {
      return { covered: false, period };
    }
    const targetEmp = String(employeeId || '').trim().toLowerCase();
    if (!targetEmp) {
      return { covered: false, period };
    }
    const records = preloadedRecords ?? await this.getAllProcessedRecords(companyId).catch(() => []);
    for (const pm of period.priorMonths) {
      const hit = records.find(r =>
        String(r.employeeId || '').trim().toLowerCase() === targetEmp &&
        Number(r.payrollMonth) === pm.month &&
        Number(r.payrollYear) === pm.year &&
        (Number(r.esicAmount || 0) > 0 || r.esicCovered === true)
      );
      if (hit) {
        return { covered: true, period, matchedMonth: pm };
      }
    }
    return { covered: false, period };
  }

  async generatePayslip(employeeId: string, month?: number, year?: number, companyId = 'company-a'): Promise<PayslipResponseData | null> {
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    const record = await this.getRecordForEmployee(employeeId, month, year, cleanCompany);
    if (!record) return null;

    const emp = await employeeRepository.getEmployeeById(employeeId, cleanCompany);
    if (!emp) return null;

    const targetCompanyId = (emp as any).companyId || (emp as any).company_id || cleanCompany || 'company-a';
    const compSettings = await settingsRepository.getCompanySettings(targetCompanyId);

    const months = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'
    ];

    const empAny = emp as any;
    const empSalaryDetails = empAny.salaryDetails || empAny.profile_data?.salaryDetails || {};
    const empBankDetails = empAny.bankDetails || empAny.profile_data?.bankDetails || {};
    const resolvedMonthlyCtc =
      Number(empSalaryDetails.monthlyCtc || empAny.monthlyCtc || 0) ||
      (Number(empAny.basicSalary || 0) > 0 ? Math.round(Number(empAny.basicSalary) / 0.4) : 0) ||
      Number(record.monthlySalary || 0) ||
      Number(record.grossSalary || 0);
    const resolvedWithPf =
      typeof record.withPf === 'boolean'
        ? record.withPf
        : empSalaryDetails.salaryScheme === 'WITHOUT_PF'
          ? false
          : empSalaryDetails.salaryScheme === 'WITH_PF'
            ? true
            : typeof empSalaryDetails.withPf === 'boolean'
              ? empSalaryDetails.withPf
              : typeof empAny.withPf === 'boolean'
                ? empAny.withPf
                : undefined;

    return {
      company: {
        company_id: compSettings.company_id || targetCompanyId,
        companyName: compSettings.companyName || 'Corporate Organization',
        legalName: compSettings.legalCompanyName || compSettings.legalEntity || compSettings.companyName || 'Corporate Organization',
        logoUrl: compSettings.logoUrl || '',
        address: compSettings.address || '',
        registeredAddress: compSettings.registeredAddress || compSettings.address || '',
        branchAddress: compSettings.branchAddress || '',
        email: compSettings.officialEmail || compSettings.contactEmail || '',
        phone: compSettings.officialPhone || compSettings.contactPhone || '',
        website: compSettings.website || '',
        pan: compSettings.panNumber || '',
        gst: compSettings.gstNumber || compSettings.taxIdGst || '',
        cin: compSettings.cinNumber || '',
        registrationNumber: compSettings.registrationNumber || '',
        ownerName: compSettings.ownerName || '',
        authorizedSignatoryName: compSettings.authorizedSignatoryName || '',
        authorizedSignatoryDesignation: compSettings.authorizedSignatoryDesignation || 'Authorized Signatory',
        signatureImageUrl: compSettings.signatureImageUrl || '',
        stampImageUrl: compSettings.stampImageUrl || '',
      },
      employee: {
        id: emp.id,
        employeeId: emp.employeeId,
        firstName: emp.firstName,
        lastName: emp.lastName,
        email: emp.email,
        department: emp.department,
        designation: emp.designation,
        joiningDate: emp.joiningDate,
        monthlyCtc: resolvedMonthlyCtc,
        panNumber: emp.panNumber || empSalaryDetails.panNumber || empAny.profile_data?.panNumber,
        uanNumber: emp.uanNumber || empSalaryDetails.uanNumber || empAny.profile_data?.uanNumber,
        bankName: emp.bankName || empBankDetails.bankName,
        accountNumber: emp.accountNumber || empBankDetails.accountNumber,
        ifscCode: emp.ifscCode || empBankDetails.ifscCode,
        ...(typeof resolvedWithPf === 'boolean' ? { withPf: resolvedWithPf } : {}),
      },
      payroll: {
        month: record.payrollMonth,
        year: record.payrollYear,
        monthName: months[record.payrollMonth - 1] || 'August',
        calendarDays: record.calendarDays ?? record.calendarDaysInMonth,
        eligibleDays: record.eligibleDays,
        workingDays: record.workingDays,
        presentDays: record.presentDays,
        paidWeekOffDays: record.paidWeekOffDays ?? 0,
        paidHolidayDays: record.paidHolidayDays ?? 0,
        paidLeaveDays: record.paidLeaveDays ?? 0,
        lopDays: record.lopDays,
        paidDays: record.paidDays ?? record.totalPaidDays,
        totalPaidDays: record.totalPaidDays ?? record.paidDays,
        ...(typeof resolvedWithPf === 'boolean' ? { withPf: resolvedWithPf } : {}),
        status: record.status || 'PROCESSED',
      },
      earnings: {
        basicSalary: record.basicSalary,
        da: record.da,
        conveyance: record.conveyance,
        hra: record.hra,
        attendanceBonus: record.attendanceBonus,
        overtimeAmount: record.overtimeAmount,
        bonus: record.bonus,
        incentive: record.incentive,
        commission: record.commission,
        otherEarnings: record.otherEarnings,
        grossSalary: record.grossSalary,
      },
      deductions: {
        pf: record.pfAmount,
        pfRate: record.pfRate,
        esic: record.esicAmount,
        esicRate: record.esicRate,
        professionalTax: record.professionalTax,
        lopAmount: record.lopAmount,
        lateAttendanceDeduction: Number((record as any).lateAttendanceDeduction ?? 0) || 0,
        advanceRecovery: record.advanceRecovery,
        loanRecovery: record.loanRecovery,
        otherDeductions: record.otherDeductions,
        totalDeductions: record.totalDeductions,
      },
      earningsBreakdown: record.earningsBreakdown || [],
      deductionsBreakdown: record.deductionsBreakdown || [],
      netSalary: record.netSalary,
      amountInWords: record.amountInWords || amountToIndianWords(record.netSalary),
      overtimeHours: record.overtimeHours,
      overtimeRate: record.overtimeRate,
      calculationVersion: record.calculationVersion,
      settingsVersion: record.settingsVersion,
      needsRecalculation: record.needsRecalculation,
      recalculationReason: record.recalculationReason,
    };
  }
}

export const payrollRepository = new PayrollRepository();
