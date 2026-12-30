import { query, withTransaction } from '../config/database.js';
import { notificationRepository } from './notificationRepository.js';
import {
  AdvanceAuditLogEntry,
  AdvanceManualRepayment,
  AdvanceRepaymentInstallment,
  AdvanceSalaryRecord,
  AdvanceSalaryRequestType,
  AdvanceSalaryStatus,
  AdvanceSalarySummary,
} from '../types/advanceSalary.js';

const MONTH_SHORTS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const MONTH_INDEX_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function toNum(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function computeEmployeeAdvanceMetrics(
  emp: Record<string, any> | null | undefined,
  policy: Record<string, any> | null | undefined
): { basicSalary: number; monthlyCtc: number; eligibleLimitAmount: number } {
  const profile =
    emp && typeof emp.profile_data === 'object' && emp.profile_data !== null
      ? emp.profile_data
      : {};
  const salaryDetails = emp?.salaryDetails || profile?.salaryDetails || {};
  const allowances = emp?.allowances || profile?.allowances || {};

  const rawBasic =
    toNum(salaryDetails.basicSalary) ||
    toNum(emp?.basicSalary) ||
    toNum(emp?.basic_salary) ||
    toNum(profile?.basicSalary);

  const explicitCtc =
    toNum(salaryDetails.monthlyCtc) ||
    toNum(emp?.monthlyCtc) ||
    toNum(emp?.monthly_ctc) ||
    toNum(profile?.monthlyCtc) ||
    toNum(emp?.grossSalary) ||
    toNum(emp?.gross_salary) ||
    toNum(profile?.grossSalary);

  const hra = toNum(salaryDetails.hra ?? allowances.hra ?? emp?.allowances_hra ?? emp?.hra);
  const da = toNum(salaryDetails.da ?? allowances.da ?? emp?.da);
  const conveyance = toNum(
    salaryDetails.conveyance ?? allowances.conveyance ?? allowances.transport ?? emp?.allowances_transport ?? emp?.conveyance
  );
  const medical = toNum(allowances.medical ?? emp?.allowances_medical);
  const special = toNum(allowances.special ?? emp?.allowances_special);

  const componentsSum = rawBasic + hra + da + conveyance + medical + special;
  const derivedCtcFromBasic = rawBasic > 0 ? Math.round(rawBasic / 0.4) : 0;
  const monthlySalary =
    explicitCtc > 0
      ? explicitCtc
      : derivedCtcFromBasic > 0
        ? Math.max(componentsSum, derivedCtcFromBasic)
        : componentsSum;

  const salaryPct = toNum(
    policy?.maxSalaryPercent ??
      (policy?.maxLoanLimitType === 'PERCENTAGE_SALARY' ? policy?.maxLoanLimitValue : 100),
    100
  );

  let maxEligibleAmount = 0;
  if (monthlySalary > 0) {
    if (salaryPct > 0) {
      maxEligibleAmount = Math.round(monthlySalary * (salaryPct / 100));
    } else if (policy?.maxLoanLimitType === 'SALARY_MULTIPLIER') {
      maxEligibleAmount = Math.round(monthlySalary * (toNum(policy?.maxLoanLimitValue, 1) || 1));
    } else {
      maxEligibleAmount = monthlySalary;
    }
  }

  const maxPolicyAmt = toNum(policy?.maxLoanAmount ?? policy?.maxEligibleFixedAmount, 0);
  if (maxPolicyAmt > 0 && maxEligibleAmount > 0) {
    maxEligibleAmount = Math.min(maxEligibleAmount, maxPolicyAmt);
  }

  return {
    basicSalary: roundMoney(rawBasic > 0 ? rawBasic : monthlySalary),
    monthlyCtc: roundMoney(monthlySalary),
    eligibleLimitAmount: roundMoney(maxEligibleAmount),
  };
}

const WORKFLOW_STATUS_RANK: Record<AdvanceSalaryStatus, number> = {
  Draft: 0,
  Pending: 1,
  'Under Review': 2,
  Approved: 3,
  Rejected: 3,
  Disbursed: 4,
  Active: 4,
  Closed: 5,
};

export function normalizeCompanyId(raw?: string | null): string {
  const cleaned = String(raw || '').trim();
  return cleaned || 'company-a';
}

export function normalizeAdvanceStatus(raw?: unknown): AdvanceSalaryStatus {
  const s = String(raw || '').trim().toLowerCase();
  switch (s) {
    case 'draft':
      return 'Draft';
    case 'pending':
    case 'pending hr':
    case 'pending ceo':
      return 'Pending';
    case 'under review':
    case 'under_review':
      return 'Under Review';
    case 'approved':
    case 'hr_approved':
    case 'ceo_approved':
      return 'Approved';
    case 'rejected':
      return 'Rejected';
    case 'disbursed':
      return 'Disbursed';
    case 'active':
      return 'Active';
    case 'closed':
    case 'repaid':
    case 'completed':
      return 'Closed';
    default:
      return 'Pending';
  }
}

export function normalizeRequestType(raw?: unknown): AdvanceSalaryRequestType {
  const s = String(raw || '').trim();
  if (!s) return 'Advance Salary';
  const low = s.toLowerCase();
  if (low === 'salary advance' || low === 'advance salary') return 'Advance Salary';
  if (low === 'employee loan') return 'Employee Loan';
  if (low === 'emergency loan') return 'Emergency Loan';
  return s as AdvanceSalaryRequestType;
}

/**
 * Parses a period string like 'Dec 2026', 'December 2026', '2026-12', or 'Dec 2026 +1'
 * into { year, month } (1..12).
 */
export function parsePeriodMonth(raw?: string | null): { year: number; month: number } | null {
  const s = String(raw || '').trim();
  if (!s) return null;

  // ISO YYYY-MM or YYYY-MM-DD
  const isoMatch = s.match(/^(\d{4})-(\d{1,2})/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    if (year >= 2000 && month >= 1 && month <= 12) return { year, month };
  }

  // Legacy broken Web format 'Nov 2026 +2' -> base + offset months
  const offsetMatch = s.match(/^([A-Za-z]+)\s+(\d{4})\s*\+\s*(\d+)$/);
  if (offsetMatch) {
    const baseMonth = MONTH_INDEX_MAP[offsetMatch[1].toLowerCase()];
    const baseYear = Number(offsetMatch[2]);
    const offset = Number(offsetMatch[3]);
    if (baseMonth && baseYear >= 2000) {
      const dt = new Date(Date.UTC(baseYear, baseMonth - 1 + offset, 1));
      return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1 };
    }
  }

  // Standard 'Dec 2026' or 'December 2026'
  const textMatch = s.match(/^([A-Za-z]+)\s+(\d{4})$/);
  if (textMatch) {
    const month = MONTH_INDEX_MAP[textMatch[1].toLowerCase()];
    const year = Number(textMatch[2]);
    if (month && year >= 2000) return { year, month };
  }

  return null;
}

export function formatPeriodMonth(year: number, month: number): string {
  const safeM = Math.max(1, Math.min(12, Math.floor(month)));
  return `${MONTH_SHORTS[safeM - 1]} ${year}`;
}

export function toPayrollPeriodKey(year: number, month: number): string {
  return `${year}-${String(Math.max(1, Math.min(12, Math.floor(month)))).padStart(2, '0')}`;
}

/**
 * Generates clean calendar-month EMI installments (e.g. 'Dec 2026', 'Jan 2027', 'Feb 2027')
 * and accurately applies total repaid amounts sequentially across installments.
 */
export function buildCalendarRepaymentSchedule(params: {
  principal: number;
  months: number;
  startMonth: string;
  monthlyDeduction?: number;
  repayments?: AdvanceManualRepayment[];
  existingSchedule?: AdvanceRepaymentInstallment[];
}): AdvanceRepaymentInstallment[] {
  const principal = roundMoney(Math.max(0, params.principal));
  const months = Math.max(1, Math.floor(params.months || 1));
  const parsedStart = parsePeriodMonth(params.startMonth);
  const now = new Date();
  const baseYear = parsedStart?.year ?? now.getFullYear();
  const baseMonth = parsedStart?.month ?? (now.getMonth() + 2 > 12 ? 1 : now.getMonth() + 2);

  const emi = params.monthlyDeduction && params.monthlyDeduction > 0 && months > 1
    ? roundMoney(params.monthlyDeduction)
    : roundMoney(principal / months);

  const baseSchedule: AdvanceRepaymentInstallment[] = Array.from({ length: months }).map((_, idx) => {
    const dt = new Date(Date.UTC(baseYear, baseMonth - 1 + idx, 1));
    const periodMonth = formatPeriodMonth(dt.getUTCFullYear(), dt.getUTCMonth() + 1);
    const scheduled = idx === months - 1
      ? roundMoney(Math.max(0, principal - emi * (months - 1)))
      : Math.min(emi, principal);
    const remaining = roundMoney(Math.max(0, principal - (idx === months - 1 ? principal : emi * (idx + 1))));
    return {
      installmentNumber: idx + 1,
      periodMonth,
      scheduledAmount: scheduled,
      actualDeducted: 0,
      remainingBalance: remaining,
      status: 'Pending',
    };
  });

  const repayments = Array.isArray(params.repayments) ? [...params.repayments] : [];
  if (repayments.length === 0) {
    // Preserve deducted statuses from an existing schedule if no relational repayment rows exist yet
    const existing = Array.isArray(params.existingSchedule) ? params.existingSchedule : [];
    if (existing.length === baseSchedule.length) {
      return baseSchedule.map((inst, idx) => {
        const prev = existing[idx];
        if (!prev) return inst;
        const deducted = roundMoney(toNum(prev.actualDeducted));
        if (deducted > 0) {
          return {
            ...inst,
            actualDeducted: deducted,
            status: prev.status === 'Deducted' || deducted >= inst.scheduledAmount ? 'Deducted' : 'Partial',
            deductedAt: prev.deductedAt,
            payrollBatchId: prev.payrollBatchId,
          };
        }
        return inst;
      });
    }
    return baseSchedule;
  }

  // Apply repayments chronologically across installments (exact partial & full tracking)
  repayments.sort((a, b) => String(a.repaymentDate || '').localeCompare(String(b.repaymentDate || '')));
  let runningRemaining = principal;

  for (const rep of repayments) {
    let remainingPayment = roundMoney(toNum(rep.amount));
    if (remainingPayment <= 0) continue;

    // First match exact payroll period if it's a payroll deduction
    if (rep.repaymentType === 'PAYROLL' && rep.payrollPeriod) {
      const parsedRepPeriod = parsePeriodMonth(rep.payrollPeriod);
      if (parsedRepPeriod) {
        const label = formatPeriodMonth(parsedRepPeriod.year, parsedRepPeriod.month);
        const exactIdx = baseSchedule.findIndex((inst) => inst.periodMonth === label && inst.status !== 'Deducted');
        if (exactIdx !== -1) {
          const inst = baseSchedule[exactIdx];
          const needed = roundMoney(Math.max(0, inst.scheduledAmount - inst.actualDeducted));
          const applied = roundMoney(Math.min(needed, remainingPayment));
          inst.actualDeducted = roundMoney(inst.actualDeducted + applied);
          inst.deductedAt = rep.repaymentDate;
          if (rep.payrollBatchId) inst.payrollBatchId = rep.payrollBatchId;
          inst.status = inst.actualDeducted >= inst.scheduledAmount - 0.005 ? 'Deducted' : 'Partial';
          remainingPayment = roundMoney(Math.max(0, remainingPayment - applied));
        }
      }
    }

    // Apply any remaining payment amount sequentially to oldest unpaid installments
    for (const inst of baseSchedule) {
      if (remainingPayment <= 0.005) break;
      if (inst.status === 'Deducted') continue;
      const needed = roundMoney(Math.max(0, inst.scheduledAmount - inst.actualDeducted));
      if (needed <= 0) {
        inst.status = 'Deducted';
        continue;
      }
      const applied = roundMoney(Math.min(needed, remainingPayment));
      inst.actualDeducted = roundMoney(inst.actualDeducted + applied);
      inst.deductedAt = rep.repaymentDate;
      if (rep.payrollBatchId) inst.payrollBatchId = rep.payrollBatchId;
      inst.status = inst.actualDeducted >= inst.scheduledAmount - 0.005 ? 'Deducted' : 'Partial';
      remainingPayment = roundMoney(Math.max(0, remainingPayment - applied));
    }
  }

  for (const inst of baseSchedule) {
    runningRemaining = roundMoney(Math.max(0, runningRemaining - inst.actualDeducted));
    inst.remainingBalance = runningRemaining;
  }

  return baseSchedule;
}

/**
 * Reconciles monetary totals and status deterministically:
 * - Undisbursed states ('Draft', 'Pending', 'Under Review', 'Approved', 'Rejected'):
 *   disbursedAmount = 0, repaidAmount = 0, outstandingBalance = 0 (never inflated as active asset).
 * - Disbursed states ('Active', 'Disbursed', 'Closed'):
 *   outstandingBalance = max(0, disbursedAmount - repaidAmount).
 *   Automatically becomes 'Closed' when outstandingBalance <= 0.005.
 */
export function reconcileAdvanceRecord(raw: AdvanceSalaryRecord): AdvanceSalaryRecord {
  let status = normalizeAdvanceStatus(raw.status);
  const requestedAmount = roundMoney(Math.max(0, toNum(raw.requestedAmount)));
  const approvedAmount = raw.approvedAmount !== undefined && raw.approvedAmount !== null
    ? roundMoney(Math.max(0, toNum(raw.approvedAmount)))
    : undefined;
  const installmentMonths = Math.max(1, Math.floor(toNum(raw.installmentMonths, 1)));
  const approvedMonths = raw.approvedMonths !== undefined && raw.approvedMonths !== null
    ? Math.max(1, Math.floor(toNum(raw.approvedMonths, installmentMonths)))
    : undefined;

  const isDisbursedLifecycle = status === 'Active' || status === 'Disbursed' || status === 'Closed';
  const repayments = Array.isArray(raw.repayments) ? raw.repayments : (Array.isArray(raw.manualRepayments) ? raw.manualRepayments : []);
  const repaidFromLedger = roundMoney(repayments.reduce((sum, r) => sum + Math.max(0, toNum(r.amount)), 0));

  let disbursedAmount = 0;
  let repaidAmount = 0;
  let outstandingBalance = 0;

  if (isDisbursedLifecycle) {
    disbursedAmount = roundMoney(
      Math.max(0, toNum(raw.disbursedAmount, approvedAmount ?? requestedAmount))
    );
    const explicitRepaid = roundMoney(Math.max(0, toNum(raw.repaidAmount)));
    repaidAmount = Math.min(disbursedAmount, Math.max(repaidFromLedger, explicitRepaid));
    // If legacy closed loan had no repayment rows recorded, ensure balance is 0
    if (status === 'Closed' && repaidAmount === 0 && toNum(raw.outstandingBalance) === 0) {
      repaidAmount = disbursedAmount;
    }
    outstandingBalance = roundMoney(Math.max(0, disbursedAmount - repaidAmount));
    if (disbursedAmount > 0 && outstandingBalance <= 0.005) {
      outstandingBalance = 0;
      status = 'Closed';
    }
  }

  const effectivePrincipal = isDisbursedLifecycle
    ? disbursedAmount
    : (approvedAmount ?? requestedAmount);
  const effectiveMonths = approvedMonths ?? installmentMonths;
  const monthlyDeduction = toNum(raw.monthlyDeduction) > 0
    ? roundMoney(toNum(raw.monthlyDeduction))
    : roundMoney(effectivePrincipal / Math.max(1, effectiveMonths));

  const schedule = buildCalendarRepaymentSchedule({
    principal: effectivePrincipal,
    months: effectiveMonths,
    startMonth: raw.deductionStartMonth,
    monthlyDeduction,
    repayments: isDisbursedLifecycle ? repayments : [],
    existingSchedule: raw.repaymentSchedule,
  });

  const companyId = normalizeCompanyId(raw.companyId || raw.company_id);

  return {
    ...raw,
    companyId,
    company_id: companyId,
    requestType: normalizeRequestType(raw.requestType),
    requestedAmount,
    approvedAmount,
    disbursedAmount: isDisbursedLifecycle ? disbursedAmount : 0,
    repaidAmount,
    outstandingBalance,
    installmentMonths,
    approvedMonths,
    monthlyDeduction,
    status,
    repaymentSchedule: schedule,
    manualRepayments: repayments.filter((r) => (r.repaymentType || 'MANUAL') !== 'PAYROLL'),
    repayments,
    auditLogs: Array.isArray(raw.auditLogs) ? raw.auditLogs : [],
  };
}

export function computeAdvanceSalarySummary(records: AdvanceSalaryRecord[]): AdvanceSalarySummary {
  let pendingReviewsCount = 0;
  let approvedPendingDisbursementCount = 0;
  let activeLoanAccountsCount = 0;
  let totalOutstandingBalance = 0;
  let monthlyPayrollDeductionRun = 0;
  let closedCount = 0;
  let rejectedCount = 0;

  for (const r of records) {
    const status = normalizeAdvanceStatus(r.status);
    if (status === 'Pending' || status === 'Under Review') {
      pendingReviewsCount += 1;
    } else if (status === 'Approved') {
      approvedPendingDisbursementCount += 1;
    } else if ((status === 'Active' || status === 'Disbursed') && toNum(r.outstandingBalance) > 0) {
      activeLoanAccountsCount += 1;
      const outBal = roundMoney(toNum(r.outstandingBalance));
      totalOutstandingBalance = roundMoney(totalOutstandingBalance + outBal);
      const nextDue = Math.min(outBal, roundMoney(toNum(r.monthlyDeduction)));
      monthlyPayrollDeductionRun = roundMoney(monthlyPayrollDeductionRun + nextDue);
    } else if (status === 'Closed') {
      closedCount += 1;
    } else if (status === 'Rejected') {
      rejectedCount += 1;
    }
  }

  return {
    totalRecords: records.length,
    pendingReviewsCount,
    approvedPendingDisbursementCount,
    activeLoanAccountsCount,
    totalOutstandingBalance,
    monthlyPayrollDeductionRun,
    closedCount,
    rejectedCount,
  };
}

let relationalTableAvailableCache: { checkedAt: number; available: boolean } | null = null;

export function resetAdvanceSalarySchemaCacheForTests(): void {
  relationalTableAvailableCache = null;
}

async function hasRelationalAdvanceTable(): Promise<boolean> {
  if (relationalTableAvailableCache && Date.now() - relationalTableAvailableCache.checkedAt < 15_000) {
    return relationalTableAvailableCache.available;
  }
  try {
    const res = await query(`SELECT to_regclass('public.advance_salary_requests') AS tbl`);
    const available = Boolean(res.rows[0]?.tbl);
    relationalTableAvailableCache = { checkedAt: Date.now(), available };
    return available;
  } catch {
    return false;
  }
}

function formatDateIso(raw: unknown): string {
  if (!raw) return new Date().toISOString().slice(0, 10);
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  const s = String(raw).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : new Date().toISOString().slice(0, 10);
}

function mapLegacySettingEntry(raw: any): AdvanceSalaryRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  if (!id) return null;
  const companyId = normalizeCompanyId(raw.companyId || raw.company_id);
  const manualRepayments: AdvanceManualRepayment[] = Array.isArray(raw.manualRepayments)
    ? raw.manualRepayments.map((rep: any, idx: number) => ({
      id: String(rep.id || `PAY-MAN-${id}-${idx + 1}`),
      loanId: id,
      repaymentType: (rep.repaymentType || 'MANUAL') as 'PAYROLL' | 'MANUAL' | 'ADJUSTMENT',
      amount: roundMoney(toNum(rep.amount)),
      repaymentDate: formatDateIso(rep.repaymentDate),
      payrollPeriod: rep.payrollPeriod,
      payrollBatchId: rep.payrollBatchId,
      paymentMode: String(rep.paymentMode || 'Bank Transfer'),
      referenceNumber: rep.referenceNumber,
      recordedBy: String(rep.recordedBy || 'Accounts'),
      notes: rep.notes,
    }))
    : [];

  const auditLogs: AdvanceAuditLogEntry[] = Array.isArray(raw.auditLogs)
    ? raw.auditLogs.map((l: any, idx: number) => ({
      id: String(l.id || `LOG-${id}-${idx + 1}`),
      loanId: id,
      action: String(l.action || 'Updated'),
      performedBy: String(l.performedBy || 'System'),
      performedByRole: String(l.performedByRole || 'System'),
      timestamp: String(l.timestamp || new Date().toISOString()),
      previousValue: l.previousValue,
      newValue: l.newValue,
      notes: l.notes,
    }))
    : [];

  return reconcileAdvanceRecord({
    id,
    companyId,
    company_id: companyId,
    employeeId: String(raw.employeeId || raw.employee_id || '').trim(),
    employeeUuid: raw.employeeUuid || raw.employee_uuid,
    employeeName: String(raw.employeeName || raw.employee_name || 'Employee').trim(),
    department: String(raw.department || 'General').trim(),
    designation: String(raw.designation || 'Staff').trim(),
    policyId: String(raw.policyId || 'POL-LOAN-001'),
    policyName: String(raw.policyName || 'Advance Salary'),
    requestType: normalizeRequestType(raw.requestType),
    basicSalary: roundMoney(toNum(raw.basicSalary)),
    monthlyCtc: raw.monthlyCtc !== undefined ? roundMoney(toNum(raw.monthlyCtc)) : undefined,
    eligibleLimitAmount: roundMoney(toNum(raw.eligibleLimitAmount)),
    requestedAmount: roundMoney(toNum(raw.requestedAmount)),
    approvedAmount: raw.approvedAmount !== undefined && raw.approvedAmount !== null ? roundMoney(toNum(raw.approvedAmount)) : undefined,
    disbursedAmount: raw.disbursedAmount !== undefined && raw.disbursedAmount !== null ? roundMoney(toNum(raw.disbursedAmount)) : undefined,
    repaidAmount: roundMoney(toNum(raw.repaidAmount)),
    outstandingBalance: roundMoney(toNum(raw.outstandingBalance)),
    installmentMonths: Math.max(1, Math.floor(toNum(raw.installmentMonths, 1))),
    approvedMonths: raw.approvedMonths !== undefined && raw.approvedMonths !== null ? Math.max(1, Math.floor(toNum(raw.approvedMonths, 1))) : undefined,
    monthlyDeduction: roundMoney(toNum(raw.monthlyDeduction)),
    deductionStartMonth: String(raw.deductionStartMonth || ''),
    purpose: String(raw.purpose || ''),
    reasonDetails: String(raw.reasonDetails || ''),
    internalHrNotes: raw.internalHrNotes,
    employeeVisibleNotes: raw.employeeVisibleNotes,
    rejectionReason: raw.rejectionReason,
    supportingDocumentUrl: raw.supportingDocumentUrl || raw.attachmentUrl,
    requestedDate: formatDateIso(raw.requestedDate),
    neededByDate: raw.neededByDate ? formatDateIso(raw.neededByDate) : undefined,
    status: normalizeAdvanceStatus(raw.status),
    hrApproval: raw.hrApproval || undefined,
    ceoApproval: raw.ceoApproval || undefined,
    disbursementDetails: raw.disbursementDetails || undefined,
    repaymentSchedule: Array.isArray(raw.repaymentSchedule) ? raw.repaymentSchedule : [],
    manualRepayments,
    repayments: manualRepayments,
    auditLogs,
    idempotencyKey: raw.idempotencyKey,
  });
}

async function readLegacySettingRecords(companyId = 'company-a'): Promise<AdvanceSalaryRecord[]> {
  const cleanCompany = normalizeCompanyId(companyId);
  try {
    const res = await query(
      `SELECT setting_val FROM public.company_settings WHERE setting_key = 'loan_records_data' AND company_id = $1 LIMIT 1`,
      [cleanCompany]
    );
    const val = res.rows[0]?.setting_val;
    if (!Array.isArray(val)) return [];
    return val
      .map((entry) => mapLegacySettingEntry({ ...entry, companyId: entry?.companyId || entry?.company_id || cleanCompany }))
      .filter((r): r is AdvanceSalaryRecord => Boolean(r));
  } catch {
    return [];
  }
}

async function syncLegacySettingRecords(allRecords: AdvanceSalaryRecord[], companyId = 'company-a'): Promise<void> {
  const cleanCompany = normalizeCompanyId(companyId);
  const companyRecords = allRecords.filter((r) => normalizeCompanyId(r.companyId) === cleanCompany);
  try {
    const serialized = JSON.stringify(companyRecords);
    await query(
      `INSERT INTO public.company_settings (company_id, setting_key, setting_val, updated_at)
       VALUES ($1, 'loan_records_data', $2::jsonb, NOW())
       ON CONFLICT (company_id, setting_key) DO UPDATE
       SET setting_val = $2::jsonb, updated_at = NOW()`,
      [cleanCompany, serialized]
    );
  } catch (err) {
    // Non-fatal compatibility sync: relational tables remain authoritative
    console.warn('[AdvanceSalaryRepository] Legacy company_settings sync warning:', (err as Error)?.message || err);
  }
}

export class AdvanceSalaryRepository {
  async getActivePolicy(companyId = 'company-a'): Promise<Record<string, any> | null> {
    const cleanCompany = normalizeCompanyId(companyId);
    try {
      const res = await query(
        `SELECT setting_val FROM public.company_settings WHERE setting_key = 'loan_policies_data' AND company_id = $1 LIMIT 1`,
        [cleanCompany]
      );
      const val = res.rows[0]?.setting_val;
      if (Array.isArray(val) && val.length > 0) {
        return val.find((p: any) => String(p?.status || '').toLowerCase() === 'active') || val[0];
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Lists all advance records for a given company (or all companies when companyId is omitted for internal sync).
   * Automatically imports any legacy company_settings.loan_records_data entries idempotently without losing records.
   */
  async listAll(companyId?: string): Promise<AdvanceSalaryRecord[]> {
    const hasRelational = await hasRelationalAdvanceTable();
    if (!hasRelational) {
      return readLegacySettingRecords(companyId || 'company-a');
    }

    // Continuously sync any records written via legacy company_settings.loan_records_data for this tenant
    await this.syncLegacySettingsIntoRelational(undefined, { companyId });

    const params: any[] = [];
    const whereClause = companyId ? `WHERE LOWER(r.company_id) = LOWER($1)` : '';
    if (companyId) params.push(normalizeCompanyId(companyId));

    const reqRes = await query(
      `SELECT r.*,
              d.disbursed_amount AS d_amount,
              d.disbursed_date AS d_date,
              d.payment_mode AS d_mode,
              d.transaction_ref AS d_ref,
              d.payment_proof_url AS d_proof,
              d.notes AS d_notes,
              d.disbursed_by AS d_by
         FROM public.advance_salary_requests r
         LEFT JOIN public.advance_salary_disbursements d ON d.advance_id = r.id
         ${whereClause}
        ORDER BY r.requested_date DESC, r.created_at DESC`,
      params
    );

    if (reqRes.rows.length === 0) return [];

    const ids = reqRes.rows.map((r: any) => String(r.id));
    const [repRes, logRes] = await Promise.all([
      query(
        `SELECT * FROM public.advance_salary_repayments
          WHERE advance_id = ANY($1::text[])
          ORDER BY repayment_date ASC, created_at ASC`,
        [ids]
      ),
      query(
        `SELECT * FROM public.advance_salary_audit_logs
          WHERE advance_id = ANY($1::text[])
          ORDER BY created_at ASC`,
        [ids]
      ),
    ]);

    const repByAdv = new Map<string, AdvanceManualRepayment[]>();
    for (const row of repRes.rows) {
      const advId = String(row.advance_id);
      const list = repByAdv.get(advId) || [];
      list.push({
        id: String(row.id),
        loanId: advId,
        repaymentType: (row.repayment_type || 'MANUAL') as 'PAYROLL' | 'MANUAL' | 'ADJUSTMENT',
        amount: roundMoney(toNum(row.amount)),
        repaymentDate: formatDateIso(row.repayment_date),
        payrollPeriod: row.payroll_period || undefined,
        payrollBatchId: row.payroll_batch_id || undefined,
        paymentMode: String(row.payment_mode || (row.repayment_type === 'PAYROLL' ? 'Payroll Deduction' : 'Bank Transfer')),
        referenceNumber: row.reference_number || undefined,
        recordedBy: String(row.recorded_by || 'System'),
        notes: row.notes || undefined,
      });
      repByAdv.set(advId, list);
    }

    const logByAdv = new Map<string, AdvanceAuditLogEntry[]>();
    for (const row of logRes.rows) {
      const advId = String(row.advance_id);
      const list = logByAdv.get(advId) || [];
      list.push({
        id: String(row.id),
        loanId: advId,
        action: String(row.action || 'Updated'),
        performedBy: String(row.performed_by || 'System'),
        performedByRole: String(row.performed_by_role || 'System'),
        timestamp: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at || ''),
        previousValue: row.previous_value || undefined,
        newValue: row.new_value || undefined,
        notes: row.notes || undefined,
      });
      logByAdv.set(advId, list);
    }

    return reqRes.rows.map((row: any) => this.mapDbRow(row, repByAdv.get(String(row.id)) || [], logByAdv.get(String(row.id)) || []));
  }

  async findById(id: string, companyId?: string): Promise<AdvanceSalaryRecord | null> {
    const all = await this.listAll(companyId);
    return all.find((r) => r.id === id) || null;
  }

  async findByIdempotencyKey(companyId: string, idempotencyKey: string): Promise<AdvanceSalaryRecord | null> {
    const key = String(idempotencyKey || '').trim();
    if (!key) return null;
    const hasRelational = await hasRelationalAdvanceTable();
    if (!hasRelational) {
      const all = await this.listAll(companyId);
      return all.find((r) => r.idempotencyKey === key) || null;
    }
    const res = await query(
      `SELECT id FROM public.advance_salary_requests WHERE LOWER(company_id) = LOWER($1) AND idempotency_key = $2 LIMIT 1`,
      [normalizeCompanyId(companyId), key]
    );
    if (res.rows.length === 0) return null;
    return this.findById(String(res.rows[0].id), companyId);
  }

  async create(record: AdvanceSalaryRecord): Promise<AdvanceSalaryRecord> {
    const reconciled = reconcileAdvanceRecord(record);
    const hasRelational = await hasRelationalAdvanceTable();

    if (!hasRelational) {
      const existing = await readLegacySettingRecords();
      const updated = [reconciled, ...existing.filter((r) => r.id !== reconciled.id)];
      await syncLegacySettingRecords(updated);
      return reconciled;
    }

    await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO public.advance_salary_requests (
          id, company_id, employee_id, employee_uuid, employee_name, department, designation,
          policy_id, policy_name, request_type,
          basic_salary, monthly_ctc, eligible_limit_amount,
          requested_amount, approved_amount, disbursed_amount, repaid_amount, outstanding_balance,
          installment_months, approved_months, monthly_deduction, deduction_start_month,
          purpose, reason_details, internal_hr_notes, employee_visible_notes, rejection_reason,
          supporting_document_url, requested_date, needed_by_date, status,
          hr_approval, ceo_approval, disbursement_details, repayment_schedule, idempotency_key
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10,
          $11, $12, $13,
          $14, $15, $16, $17, $18,
          $19, $20, $21, $22,
          $23, $24, $25, $26, $27,
          $28, $29, $30, $31,
          $32::jsonb, $33::jsonb, $34::jsonb, $35::jsonb, $36
        )
        ON CONFLICT (id) DO NOTHING`,
        [
          reconciled.id,
          reconciled.companyId,
          reconciled.employeeId,
          reconciled.employeeUuid || null,
          reconciled.employeeName,
          reconciled.department,
          reconciled.designation,
          reconciled.policyId,
          reconciled.policyName,
          reconciled.requestType,
          reconciled.basicSalary,
          reconciled.monthlyCtc ?? 0,
          reconciled.eligibleLimitAmount,
          reconciled.requestedAmount,
          reconciled.approvedAmount ?? null,
          reconciled.disbursedAmount ?? 0,
          reconciled.repaidAmount,
          reconciled.outstandingBalance,
          reconciled.installmentMonths,
          reconciled.approvedMonths ?? null,
          reconciled.monthlyDeduction,
          reconciled.deductionStartMonth,
          reconciled.purpose,
          reconciled.reasonDetails,
          reconciled.internalHrNotes ?? null,
          reconciled.employeeVisibleNotes ?? null,
          reconciled.rejectionReason ?? null,
          reconciled.supportingDocumentUrl ?? null,
          reconciled.requestedDate,
          reconciled.neededByDate ?? null,
          reconciled.status,
          reconciled.hrApproval ? JSON.stringify(reconciled.hrApproval) : null,
          reconciled.ceoApproval ? JSON.stringify(reconciled.ceoApproval) : null,
          reconciled.disbursementDetails ? JSON.stringify(reconciled.disbursementDetails) : null,
          JSON.stringify(reconciled.repaymentSchedule),
          reconciled.idempotencyKey ?? null,
        ]
      );

      for (const log of reconciled.auditLogs) {
        await client.query(
          `INSERT INTO public.advance_salary_audit_logs
            (id, company_id, advance_id, action, performed_by, performed_by_role, previous_value, new_value, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO NOTHING`,
          [
            log.id,
            reconciled.companyId,
            reconciled.id,
            log.action,
            log.performedBy,
            log.performedByRole,
            log.previousValue ?? null,
            log.newValue ?? null,
            log.notes ?? null,
          ]
        );
      }
    });

    await this.mirrorAllToLegacySettings(reconciled.companyId);
    return (await this.findById(reconciled.id, reconciled.companyId)) || reconciled;
  }

  async updateReview(record: AdvanceSalaryRecord, auditLog: AdvanceAuditLogEntry): Promise<AdvanceSalaryRecord> {
    const reconciled = reconcileAdvanceRecord(record);
    const hasRelational = await hasRelationalAdvanceTable();

    if (!hasRelational) {
      const existing = await readLegacySettingRecords(reconciled.companyId);
      const updated = existing.map((r) => (r.id === reconciled.id ? reconciled : r));
      await syncLegacySettingRecords(updated, reconciled.companyId);
      return reconciled;
    }

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE public.advance_salary_requests
            SET status = $2,
                approved_amount = $3,
                approved_months = $4,
                monthly_deduction = $5,
                deduction_start_month = $6,
                internal_hr_notes = $7,
                employee_visible_notes = $8,
                rejection_reason = $9,
                hr_approval = $10::jsonb,
                ceo_approval = $11::jsonb,
                repayment_schedule = $12::jsonb,
                outstanding_balance = $13,
                updated_at = NOW()
          WHERE id = $1`,
        [
          reconciled.id,
          reconciled.status,
          reconciled.approvedAmount ?? null,
          reconciled.approvedMonths ?? null,
          reconciled.monthlyDeduction,
          reconciled.deductionStartMonth,
          reconciled.internalHrNotes ?? null,
          reconciled.employeeVisibleNotes ?? null,
          reconciled.rejectionReason ?? null,
          reconciled.hrApproval ? JSON.stringify(reconciled.hrApproval) : null,
          reconciled.ceoApproval ? JSON.stringify(reconciled.ceoApproval) : null,
          JSON.stringify(reconciled.repaymentSchedule),
          reconciled.outstandingBalance,
        ]
      );

      await client.query(
        `INSERT INTO public.advance_salary_audit_logs
          (id, company_id, advance_id, action, performed_by, performed_by_role, previous_value, new_value, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO NOTHING`,
        [
          auditLog.id,
          reconciled.companyId,
          reconciled.id,
          auditLog.action,
          auditLog.performedBy,
          auditLog.performedByRole,
          auditLog.previousValue ?? null,
          auditLog.newValue ?? null,
          auditLog.notes ?? null,
        ]
      );
    });

    await this.mirrorAllToLegacySettings(reconciled.companyId);
    return (await this.findById(reconciled.id, reconciled.companyId)) || reconciled;
  }

  async recordDisbursement(
    record: AdvanceSalaryRecord,
    disbursement: {
      disbursedAmount: number;
      disbursedDate: string;
      paymentMode: string;
      transactionRef?: string;
      paymentProofUrl?: string;
      notes?: string;
      disbursedBy: string;
      idempotencyKey?: string;
    },
    auditLog: AdvanceAuditLogEntry
  ): Promise<AdvanceSalaryRecord> {
    const reconciled = reconcileAdvanceRecord(record);
    const hasRelational = await hasRelationalAdvanceTable();

    if (!hasRelational) {
      const existing = await readLegacySettingRecords();
      const updated = existing.map((r) => (r.id === reconciled.id ? reconciled : r));
      await syncLegacySettingRecords(updated);
      return reconciled;
    }

    await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO public.advance_salary_disbursements (
          company_id, advance_id, disbursed_amount, disbursed_date,
          payment_mode, transaction_ref, payment_proof_url, notes, disbursed_by, idempotency_key
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (advance_id) DO NOTHING`,
        [
          reconciled.companyId,
          reconciled.id,
          disbursement.disbursedAmount,
          disbursement.disbursedDate,
          disbursement.paymentMode,
          disbursement.transactionRef ?? null,
          disbursement.paymentProofUrl ?? null,
          disbursement.notes ?? null,
          disbursement.disbursedBy,
          disbursement.idempotencyKey ?? null,
        ]
      );

      await client.query(
        `UPDATE public.advance_salary_requests
            SET status = $2,
                disbursed_amount = $3,
                repaid_amount = $4,
                outstanding_balance = $5,
                monthly_deduction = $6,
                disbursement_details = $7::jsonb,
                repayment_schedule = $8::jsonb,
                updated_at = NOW()
          WHERE id = $1`,
        [
          reconciled.id,
          reconciled.status,
          reconciled.disbursedAmount ?? disbursement.disbursedAmount,
          reconciled.repaidAmount,
          reconciled.outstandingBalance,
          reconciled.monthlyDeduction,
          reconciled.disbursementDetails ? JSON.stringify(reconciled.disbursementDetails) : null,
          JSON.stringify(reconciled.repaymentSchedule),
        ]
      );

      await client.query(
        `INSERT INTO public.advance_salary_audit_logs
          (id, company_id, advance_id, action, performed_by, performed_by_role, previous_value, new_value, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO NOTHING`,
        [
          auditLog.id,
          reconciled.companyId,
          reconciled.id,
          auditLog.action,
          auditLog.performedBy,
          auditLog.performedByRole,
          auditLog.previousValue ?? null,
          auditLog.newValue ?? null,
          auditLog.notes ?? null,
        ]
      );
    });

    await this.mirrorAllToLegacySettings(reconciled.companyId);
    return (await this.findById(reconciled.id, reconciled.companyId)) || reconciled;
  }

  async addRepayment(
    record: AdvanceSalaryRecord,
    repayment: AdvanceManualRepayment & { installmentNumber?: number; idempotencyKey?: string },
    auditLog: AdvanceAuditLogEntry
  ): Promise<{ record: AdvanceSalaryRecord; alreadyRecorded: boolean }> {
    const hasRelational = await hasRelationalAdvanceTable();

    if (!hasRelational) {
      const existing = await readLegacySettingRecords(record.companyId);
      const target = existing.find((r) => r.id === record.id);
      if (!target) return { record, alreadyRecorded: false };
      const dup = target.repayments.some(
        (r) =>
          (repayment.repaymentType === 'PAYROLL' && repayment.payrollPeriod && r.payrollPeriod === repayment.payrollPeriod) ||
          r.id === repayment.id
      );
      if (dup) return { record: target, alreadyRecorded: true };
      const updatedRec = reconcileAdvanceRecord({
        ...record,
        repayments: [...target.repayments, repayment],
        auditLogs: [...target.auditLogs, auditLog],
      });
      await syncLegacySettingRecords(existing.map((r) => (r.id === updatedRec.id ? updatedRec : r)), record.companyId);
      return { record: updatedRec, alreadyRecorded: false };
    }

    let inserted = false;
    await withTransaction(async (client) => {
      // Idempotency check for payroll period or explicit idempotency key
      if (repayment.repaymentType === 'PAYROLL' && repayment.payrollPeriod) {
        const dupRes = await client.query(
          `SELECT id FROM public.advance_salary_repayments
            WHERE advance_id = $1 AND repayment_type = 'PAYROLL' AND payroll_period = $2
            LIMIT 1`,
          [record.id, repayment.payrollPeriod]
        );
        if (dupRes.rows.length > 0) return;
      }
      if (repayment.idempotencyKey) {
        const dupRes = await client.query(
          `SELECT id FROM public.advance_salary_repayments
            WHERE advance_id = $1 AND idempotency_key = $2
            LIMIT 1`,
          [record.id, repayment.idempotencyKey]
        );
        if (dupRes.rows.length > 0) return;
      }

      const insertRes = await client.query(
        `INSERT INTO public.advance_salary_repayments (
          id, company_id, advance_id, repayment_type, amount, repayment_date,
          payroll_period, payroll_batch_id, installment_number, payment_mode,
          reference_number, recorded_by, notes, idempotency_key
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        ON CONFLICT DO NOTHING
        RETURNING id`,
        [
          repayment.id,
          record.companyId,
          record.id,
          repayment.repaymentType || 'MANUAL',
          roundMoney(repayment.amount),
          repayment.repaymentDate,
          repayment.payrollPeriod ?? null,
          repayment.payrollBatchId ?? null,
          repayment.installmentNumber ?? null,
          repayment.paymentMode,
          repayment.referenceNumber ?? null,
          repayment.recordedBy,
          repayment.notes ?? null,
          repayment.idempotencyKey ?? null,
        ]
      );

      if (insertRes.rows.length === 0) return;
      inserted = true;

      const reconciled = reconcileAdvanceRecord({
        ...record,
        repayments: [...record.repayments, repayment],
      });

      await client.query(
        `UPDATE public.advance_salary_requests
            SET repaid_amount = $2,
                outstanding_balance = $3,
                status = $4,
                repayment_schedule = $5::jsonb,
                updated_at = NOW()
          WHERE id = $1`,
        [
          reconciled.id,
          reconciled.repaidAmount,
          reconciled.outstandingBalance,
          reconciled.status,
          JSON.stringify(reconciled.repaymentSchedule),
        ]
      );

      await client.query(
        `INSERT INTO public.advance_salary_audit_logs
          (id, company_id, advance_id, action, performed_by, performed_by_role, previous_value, new_value, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO NOTHING`,
        [
          auditLog.id,
          record.companyId,
          record.id,
          auditLog.action,
          auditLog.performedBy,
          auditLog.performedByRole,
          auditLog.previousValue ?? null,
          auditLog.newValue ?? null,
          auditLog.notes ?? null,
        ]
      );
    });

    if (inserted) {
      await this.mirrorAllToLegacySettings(record.companyId);
    }
    const fresh = (await this.findById(record.id, record.companyId)) || record;
    return { record: fresh, alreadyRecorded: !inserted };
  }

  /**
   * Applies multiple payroll advance/loan repayments in a single PostgreSQL transaction
   * and performs at most ONE legacy company_settings mirror at the end (eliminates 3x listAll() per employee).
   */
  async addRepaymentsBatch(
    entries: Array<{
      record: AdvanceSalaryRecord;
      repayment: AdvanceManualRepayment & { installmentNumber?: number; idempotencyKey?: string };
      auditLog: AdvanceAuditLogEntry;
    }>,
    companyId: string
  ): Promise<{ appliedCount: number; skippedDuplicates: number; appliedAdvanceIds: string[] }> {
    const cleanCompany = normalizeCompanyId(companyId);
    if (!entries || entries.length === 0) {
      return { appliedCount: 0, skippedDuplicates: 0, appliedAdvanceIds: [] };
    }

    const hasRelational = await hasRelationalAdvanceTable();
    if (!hasRelational) {
      let appliedCount = 0;
      let skippedDuplicates = 0;
      const appliedAdvanceIds: string[] = [];
      for (const entry of entries) {
        const res = await this.addRepayment(entry.record, entry.repayment, entry.auditLog);
        if (res.alreadyRecorded) skippedDuplicates += 1;
        else {
          appliedCount += 1;
          appliedAdvanceIds.push(entry.record.id);
        }
      }
      return { appliedCount, skippedDuplicates, appliedAdvanceIds };
    }

    let appliedCount = 0;
    let skippedDuplicates = 0;
    const appliedAdvanceIds: string[] = [];

    await withTransaction(async (client) => {
      // Pre-check existing repayments for this payroll period in ONE query
      const advanceIds = Array.from(new Set(entries.map(e => e.record.id)));
      const periods = Array.from(new Set(entries.map(e => e.repayment.payrollPeriod).filter(Boolean) as string[]));
      const existingKeys = new Set<string>();
      if (advanceIds.length > 0 && periods.length > 0) {
        const dupRes = await client.query<{ advance_id: string; payroll_period: string; idempotency_key: string | null }>(
          `SELECT advance_id, payroll_period, idempotency_key
             FROM public.advance_salary_repayments
            WHERE advance_id = ANY($1::text[])
              AND repayment_type = 'PAYROLL'
              AND payroll_period = ANY($2::text[])`,
          [advanceIds, periods]
        );
        for (const r of dupRes.rows || []) {
          existingKeys.add(`${r.advance_id}|${r.payroll_period}`);
          if (r.idempotency_key) existingKeys.add(`idem:${r.advance_id}|${r.idempotency_key}`);
        }
      }

      for (const { record, repayment, auditLog } of entries) {
        const pKey = `${record.id}|${repayment.payrollPeriod || ''}`;
        const iKey = repayment.idempotencyKey ? `idem:${record.id}|${repayment.idempotencyKey}` : '';
        if (existingKeys.has(pKey) || (iKey && existingKeys.has(iKey))) {
          skippedDuplicates += 1;
          continue;
        }

        const insertRes = await client.query(
          `INSERT INTO public.advance_salary_repayments (
            id, company_id, advance_id, repayment_type, amount, repayment_date,
            payroll_period, payroll_batch_id, installment_number, payment_mode,
            reference_number, recorded_by, notes, idempotency_key
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
          ON CONFLICT DO NOTHING
          RETURNING id`,
          [
            repayment.id,
            record.companyId || cleanCompany,
            record.id,
            repayment.repaymentType || 'PAYROLL',
            roundMoney(repayment.amount),
            repayment.repaymentDate,
            repayment.payrollPeriod ?? null,
            repayment.payrollBatchId ?? null,
            repayment.installmentNumber ?? null,
            repayment.paymentMode,
            repayment.referenceNumber ?? null,
            repayment.recordedBy,
            repayment.notes ?? null,
            repayment.idempotencyKey ?? null,
          ]
        );

        if (insertRes.rows.length === 0) {
          skippedDuplicates += 1;
          continue;
        }

        existingKeys.add(pKey);
        if (iKey) existingKeys.add(iKey);
        appliedCount += 1;
        appliedAdvanceIds.push(record.id);

        const reconciled = reconcileAdvanceRecord({
          ...record,
          repayments: [...record.repayments, repayment],
        });

        await client.query(
          `UPDATE public.advance_salary_requests
              SET repaid_amount = $2,
                  outstanding_balance = $3,
                  status = $4,
                  repayment_schedule = $5::jsonb,
                  updated_at = NOW()
            WHERE id = $1`,
          [
            reconciled.id,
            reconciled.repaidAmount,
            reconciled.outstandingBalance,
            reconciled.status,
            JSON.stringify(reconciled.repaymentSchedule),
          ]
        );

        await client.query(
          `INSERT INTO public.advance_salary_audit_logs
            (id, company_id, advance_id, action, performed_by, performed_by_role, previous_value, new_value, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO NOTHING`,
          [
            auditLog.id,
            record.companyId || cleanCompany,
            record.id,
            auditLog.action,
            auditLog.performedBy,
            auditLog.performedByRole,
            auditLog.previousValue ?? null,
            auditLog.newValue ?? null,
            auditLog.notes ?? null,
          ]
        );
      }
    });

    if (appliedCount > 0) {
      await this.mirrorAllToLegacySettings(cleanCompany);
    }

    return { appliedCount, skippedDuplicates, appliedAdvanceIds };
  }

  /**
   * Continuously reconciles legacy company_settings.loan_records_data entries into
   * public.advance_salary_requests idempotently, enriching missing employee metadata
   * (employeeUuid, basicSalary, monthlyCtc, eligibleLimitAmount, department, designation, companyId).
   * Safe to call on every listAll() and directly after dataGatewayController writes.
   */
  async syncLegacySettingsIntoRelational(
    rawLegacyEntries?: any[],
    options: { allowPrivilegedUpdates?: boolean; emitNotifications?: boolean; companyId?: string } = {}
  ): Promise<{ imported: AdvanceSalaryRecord[]; updated: number }> {
    const hasRelational = await hasRelationalAdvanceTable();
    if (!hasRelational) return { imported: [], updated: 0 };

    const scopedCompany = options.companyId ? normalizeCompanyId(options.companyId) : undefined;
    const legacy = Array.isArray(rawLegacyEntries)
      ? rawLegacyEntries
          .map((entry) =>
            mapLegacySettingEntry({
              ...entry,
              companyId: scopedCompany || entry?.companyId || entry?.company_id || 'company-a',
            })
          )
          .filter((r): r is AdvanceSalaryRecord => Boolean(r))
      : await readLegacySettingRecords(scopedCompany || 'company-a');

    if (legacy.length === 0) return { imported: [], updated: 0 };

    const existingRes = scopedCompany
      ? await query(
          `SELECT id, status, employee_id, employee_uuid, basic_salary, monthly_ctc, eligible_limit_amount
             FROM public.advance_salary_requests
            WHERE LOWER(company_id) = LOWER($1)`,
          [scopedCompany]
        )
      : await query(
          `SELECT id, status, employee_id, employee_uuid, basic_salary, monthly_ctc, eligible_limit_amount
             FROM public.advance_salary_requests`
        );
    const existingById = new Map<string, any>();
    for (const row of existingRes.rows) {
      existingById.set(String(row.id), row);
    }

    const missing = legacy.filter((r) => !existingById.has(r.id));
    const upgradable = options.allowPrivilegedUpdates
      ? legacy.filter((r) => {
          const cur = existingById.get(r.id);
          if (!cur) return false;
          const curStatus = normalizeAdvanceStatus(cur.status);
          const nextStatus = normalizeAdvanceStatus(r.status);
          return WORKFLOW_STATUS_RANK[nextStatus] > WORKFLOW_STATUS_RANK[curStatus];
        })
      : [];

    const unenrichedExisting = legacy.filter((r) => {
      const cur = existingById.get(r.id);
      if (!cur) return false;
      return !cur.employee_uuid || toNum(cur.eligible_limit_amount) <= 0 || toNum(cur.basic_salary) <= 0;
    });

    if (missing.length === 0 && upgradable.length === 0 && unenrichedExisting.length === 0) {
      return { imported: [], updated: 0 };
    }

    const policy = await this.getActivePolicy(scopedCompany || 'company-a');
    const empLookupKeys = Array.from(
      new Set(
        [...missing, ...unenrichedExisting]
          .flatMap((r) => [r.employeeId, r.employeeUuid])
          .map((v) => String(v || '').trim().toLowerCase())
          .filter(Boolean)
      )
    );

    const empMap = new Map<string, any>();
    if (empLookupKeys.length > 0) {
      try {
        const empRes = await query(
          `SELECT e.*, d.name AS department_name
             FROM public.employees e
             LEFT JOIN public.departments d ON d.id = e.department_id
            WHERE LOWER(e.employee_id) = ANY($1::text[])
               OR LOWER(e.id::text) = ANY($1::text[])`,
          [empLookupKeys]
        );
        for (const empRow of empRes.rows) {
          if (empRow.employee_id) empMap.set(String(empRow.employee_id).trim().toLowerCase(), empRow);
          if (empRow.id) empMap.set(String(empRow.id).trim().toLowerCase(), empRow);
        }
      } catch {
        // Non-fatal: continue syncing even if employee lookup is unavailable in minimal mocks
      }
    }

    const enrichFromEmployee = (rec: AdvanceSalaryRecord): AdvanceSalaryRecord => {
      const empRow =
        empMap.get(String(rec.employeeId || '').trim().toLowerCase()) ||
        (rec.employeeUuid ? empMap.get(String(rec.employeeUuid).trim().toLowerCase()) : undefined);
      if (!empRow) return reconcileAdvanceRecord(rec);

      const metrics = computeEmployeeAdvanceMetrics(empRow, policy);
      const canonicalEmpId = String(empRow.employee_id || rec.employeeId || '').trim();
      const fullName = `${empRow.first_name || ''} ${empRow.last_name || ''}`.trim();
      const canonicalDept = String(empRow.department_name || empRow.department || '').trim();
      const canonicalDesig = String(empRow.designation || '').trim();
      const canonicalCompany = normalizeCompanyId(empRow.company_id || rec.companyId);

      return reconcileAdvanceRecord({
        ...rec,
        companyId: canonicalCompany,
        company_id: canonicalCompany,
        employeeId: canonicalEmpId || rec.employeeId,
        employeeUuid: rec.employeeUuid || (empRow.id ? String(empRow.id) : undefined),
        employeeName:
          rec.employeeName && rec.employeeName !== 'Employee' && rec.employeeName !== rec.employeeId
            ? rec.employeeName
            : fullName || rec.employeeName,
        department:
          rec.department && rec.department !== 'General'
            ? rec.department
            : canonicalDept || rec.department,
        designation:
          rec.designation && rec.designation !== 'Staff'
            ? rec.designation
            : canonicalDesig || rec.designation,
        policyId: rec.policyId || String(policy?.id || 'POL-LOAN-001'),
        policyName: rec.policyName || String(policy?.policyName || 'Advance Salary'),
        basicSalary: toNum(rec.basicSalary) > 0 ? rec.basicSalary : metrics.basicSalary,
        monthlyCtc: toNum(rec.monthlyCtc) > 0 ? rec.monthlyCtc : metrics.monthlyCtc,
        eligibleLimitAmount:
          toNum(rec.eligibleLimitAmount) > 0
            ? rec.eligibleLimitAmount
            : metrics.eligibleLimitAmount > 0
              ? metrics.eligibleLimitAmount
              : rec.requestedAmount,
      });
    };

    const imported: AdvanceSalaryRecord[] = [];
    let updatedCount = 0;

    for (const rawRec of missing) {
      const rec = enrichFromEmployee(rawRec);
      let insertedRow = false;
      await withTransaction(async (client) => {
        const insertRes = await client.query(
          `INSERT INTO public.advance_salary_requests (
            id, company_id, employee_id, employee_uuid, employee_name, department, designation,
            policy_id, policy_name, request_type,
            basic_salary, monthly_ctc, eligible_limit_amount,
            requested_amount, approved_amount, disbursed_amount, repaid_amount, outstanding_balance,
            installment_months, approved_months, monthly_deduction, deduction_start_month,
            purpose, reason_details, internal_hr_notes, employee_visible_notes, rejection_reason,
            requested_date, needed_by_date, status,
            hr_approval, ceo_approval, disbursement_details, repayment_schedule, legacy_source
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            $8, $9, $10,
            $11, $12, $13,
            $14, $15, $16, $17, $18,
            $19, $20, $21, $22,
            $23, $24, $25, $26, $27,
            $28, $29, $30,
            $31::jsonb, $32::jsonb, $33::jsonb, $34::jsonb, 'company_settings.loan_records_data'
          )
          ON CONFLICT (id) DO NOTHING
          RETURNING id`,
          [
            rec.id,
            rec.companyId,
            rec.employeeId,
            rec.employeeUuid || null,
            rec.employeeName,
            rec.department,
            rec.designation,
            rec.policyId,
            rec.policyName,
            rec.requestType,
            rec.basicSalary,
            rec.monthlyCtc ?? 0,
            rec.eligibleLimitAmount,
            rec.requestedAmount,
            rec.approvedAmount ?? null,
            rec.disbursedAmount ?? 0,
            rec.repaidAmount,
            rec.outstandingBalance,
            rec.installmentMonths,
            rec.approvedMonths ?? null,
            rec.monthlyDeduction,
            rec.deductionStartMonth,
            rec.purpose,
            rec.reasonDetails,
            rec.internalHrNotes ?? null,
            rec.employeeVisibleNotes ?? null,
            rec.rejectionReason ?? null,
            rec.requestedDate,
            rec.neededByDate ?? null,
            rec.status,
            rec.hrApproval ? JSON.stringify(rec.hrApproval) : null,
            rec.ceoApproval ? JSON.stringify(rec.ceoApproval) : null,
            rec.disbursementDetails ? JSON.stringify(rec.disbursementDetails) : null,
            JSON.stringify(rec.repaymentSchedule),
          ]
        );
        insertedRow = (insertRes.rows?.length ?? 0) > 0;

        if ((rec.status === 'Active' || rec.status === 'Disbursed' || rec.status === 'Closed') && toNum(rec.disbursedAmount) > 0) {
          await client.query(
            `INSERT INTO public.advance_salary_disbursements (
              company_id, advance_id, disbursed_amount, disbursed_date,
              payment_mode, transaction_ref, payment_proof_url, notes, disbursed_by
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            ON CONFLICT (advance_id) DO NOTHING`,
            [
              rec.companyId,
              rec.id,
              rec.disbursedAmount,
              formatDateIso(rec.disbursementDetails?.disbursedAt || rec.requestedDate),
              rec.disbursementDetails?.paymentMode || 'Bank Transfer',
              rec.disbursementDetails?.transactionRef ?? null,
              rec.disbursementDetails?.paymentProofUrl ?? null,
              rec.disbursementDetails?.notes ?? null,
              rec.disbursementDetails?.disbursedBy || 'Accounts',
            ]
          );
        }

        for (const rep of rec.repayments) {
          await client.query(
            `INSERT INTO public.advance_salary_repayments (
              id, company_id, advance_id, repayment_type, amount, repayment_date,
              payroll_period, payroll_batch_id, payment_mode, reference_number, recorded_by, notes
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
            ON CONFLICT (id) DO NOTHING`,
            [
              rep.id,
              rec.companyId,
              rec.id,
              rep.repaymentType || 'MANUAL',
              rep.amount,
              rep.repaymentDate,
              rep.payrollPeriod ?? null,
              rep.payrollBatchId ?? null,
              rep.paymentMode,
              rep.referenceNumber ?? null,
              rep.recordedBy,
              rep.notes ?? null,
            ]
          );
        }

        for (const log of rec.auditLogs) {
          await client.query(
            `INSERT INTO public.advance_salary_audit_logs
              (id, company_id, advance_id, action, performed_by, performed_by_role, previous_value, new_value, notes)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (id) DO NOTHING`,
            [
              log.id,
              rec.companyId,
              rec.id,
              log.action,
              log.performedBy,
              log.performedByRole,
              log.previousValue ?? null,
              log.newValue ?? null,
              log.notes ?? null,
            ]
          );
        }
      });

      if (insertedRow) {
        imported.push(rec);
        if (options.emitNotifications && (rec.status === 'Pending' || rec.status === 'Under Review')) {
          try {
            await notificationRepository.createNotification({
              title: 'New Advance / Loan Request',
              message: `${rec.employeeName} (${rec.employeeId}) requested an advance salary of ₹${rec.requestedAmount.toLocaleString('en-IN')} (${rec.installmentMonths} ${rec.installmentMonths === 1 ? 'month' : 'months'}). Reason: ${rec.purpose || 'Advance Salary Request'}`,
              priority: 'Important',
              category: 'Advance Salary',
              link: 'advance_salary',
              module: 'advance_salary',
              recordId: rec.id,
              eventType: 'SUBMITTED',
              dedupKey: `${rec.companyId}:advance_salary:${rec.id}:SUBMITTED:HR,CEO`,
              actionRequired: true,
              actionStatus: 'Pending',
              senderId: rec.employeeUuid || rec.employeeId,
              senderName: rec.employeeName,
              targetRoles: ['HR', 'CEO'],
              companyId: rec.companyId,
              metadata: { amount: rec.requestedAmount, months: rec.installmentMonths },
            });
          } catch {
            // Non-fatal notification delivery
          }
        }
      }
    }

    for (const rawRec of upgradable) {
      const rec = enrichFromEmployee(rawRec);
      await withTransaction(async (client) => {
        await client.query(
          `UPDATE public.advance_salary_requests
              SET status = $2,
                  approved_amount = COALESCE($3, approved_amount),
                  approved_months = COALESCE($4, approved_months),
                  disbursed_amount = GREATEST(COALESCE(disbursed_amount, 0), $5),
                  repaid_amount = GREATEST(COALESCE(repaid_amount, 0), $6),
                  outstanding_balance = $7,
                  monthly_deduction = CASE WHEN $8 > 0 THEN $8 ELSE monthly_deduction END,
                  deduction_start_month = CASE WHEN $9 <> '' THEN $9 ELSE deduction_start_month END,
                  internal_hr_notes = COALESCE($10, internal_hr_notes),
                  employee_visible_notes = COALESCE($11, employee_visible_notes),
                  rejection_reason = COALESCE($12, rejection_reason),
                  hr_approval = COALESCE($13::jsonb, hr_approval),
                  ceo_approval = COALESCE($14::jsonb, ceo_approval),
                  disbursement_details = COALESCE($15::jsonb, disbursement_details),
                  repayment_schedule = $16::jsonb,
                  updated_at = NOW()
            WHERE id = $1`,
          [
            rec.id,
            rec.status,
            rec.approvedAmount ?? null,
            rec.approvedMonths ?? null,
            rec.disbursedAmount ?? 0,
            rec.repaidAmount,
            rec.outstandingBalance,
            rec.monthlyDeduction,
            rec.deductionStartMonth,
            rec.internalHrNotes ?? null,
            rec.employeeVisibleNotes ?? null,
            rec.rejectionReason ?? null,
            rec.hrApproval ? JSON.stringify(rec.hrApproval) : null,
            rec.ceoApproval ? JSON.stringify(rec.ceoApproval) : null,
            rec.disbursementDetails ? JSON.stringify(rec.disbursementDetails) : null,
            JSON.stringify(rec.repaymentSchedule),
          ]
        );
        if ((rec.status === 'Active' || rec.status === 'Disbursed' || rec.status === 'Closed') && toNum(rec.disbursedAmount) > 0) {
          await client.query(
            `INSERT INTO public.advance_salary_disbursements (
              company_id, advance_id, disbursed_amount, disbursed_date,
              payment_mode, transaction_ref, payment_proof_url, notes, disbursed_by
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            ON CONFLICT (advance_id) DO NOTHING`,
            [
              rec.companyId,
              rec.id,
              rec.disbursedAmount,
              formatDateIso(rec.disbursementDetails?.disbursedAt || rec.requestedDate),
              rec.disbursementDetails?.paymentMode || 'Bank Transfer',
              rec.disbursementDetails?.transactionRef ?? null,
              rec.disbursementDetails?.paymentProofUrl ?? null,
              rec.disbursementDetails?.notes ?? null,
              rec.disbursementDetails?.disbursedBy || 'Accounts',
            ]
          );
        }
        for (const log of rec.auditLogs) {
          await client.query(
            `INSERT INTO public.advance_salary_audit_logs
              (id, company_id, advance_id, action, performed_by, performed_by_role, previous_value, new_value, notes)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (id) DO NOTHING`,
            [
              log.id,
              rec.companyId,
              rec.id,
              log.action,
              log.performedBy,
              log.performedByRole,
              log.previousValue ?? null,
              log.newValue ?? null,
              log.notes ?? null,
            ]
          );
        }
      });
      updatedCount += 1;
    }

    for (const rawRec of unenrichedExisting) {
      const cur = existingById.get(rawRec.id);
      if (!cur) continue;
      const enriched = enrichFromEmployee(rawRec);
      const nextUuid = cur.employee_uuid || enriched.employeeUuid || null;
      const nextBasic = toNum(cur.basic_salary) > 0 ? toNum(cur.basic_salary) : enriched.basicSalary;
      const nextCtc = toNum(cur.monthly_ctc) > 0 ? toNum(cur.monthly_ctc) : toNum(enriched.monthlyCtc);
      const nextLimit = toNum(cur.eligible_limit_amount) > 0 ? toNum(cur.eligible_limit_amount) : enriched.eligibleLimitAmount;

      if (
        nextUuid !== (cur.employee_uuid || null) ||
        nextBasic !== toNum(cur.basic_salary) ||
        nextCtc !== toNum(cur.monthly_ctc) ||
        nextLimit !== toNum(cur.eligible_limit_amount)
      ) {
        await query(
          `UPDATE public.advance_salary_requests
              SET employee_uuid = COALESCE(employee_uuid, $2),
                  basic_salary = CASE WHEN COALESCE(basic_salary, 0) <= 0 THEN $3 ELSE basic_salary END,
                  monthly_ctc = CASE WHEN COALESCE(monthly_ctc, 0) <= 0 THEN $4 ELSE monthly_ctc END,
                  eligible_limit_amount = CASE WHEN COALESCE(eligible_limit_amount, 0) <= 0 THEN $5 ELSE eligible_limit_amount END,
                  updated_at = NOW()
            WHERE id = $1`,
          [rawRec.id, nextUuid, nextBasic, nextCtc, nextLimit]
        );
        updatedCount += 1;
      }
    }

    return { imported, updated: updatedCount };
  }

  async mirrorAllToLegacySettings(companyId?: string): Promise<void> {
    if (companyId) {
      const cleanCompany = normalizeCompanyId(companyId);
      const companyRecords = await this.listAll(cleanCompany);
      await syncLegacySettingRecords(companyRecords, cleanCompany);
      return;
    }
    const all = await this.listAll();
    const byCompany = new Map<string, AdvanceSalaryRecord[]>();
    for (const rec of all) {
      const cid = normalizeCompanyId(rec.companyId);
      if (!byCompany.has(cid)) byCompany.set(cid, []);
      byCompany.get(cid)!.push(rec);
    }
    for (const [cid, list] of byCompany.entries()) {
      await syncLegacySettingRecords(list, cid);
    }
  }

  private mapDbRow(
    row: any,
    repayments: AdvanceManualRepayment[],
    auditLogs: AdvanceAuditLogEntry[]
  ): AdvanceSalaryRecord {
    const companyId = normalizeCompanyId(row.company_id);
    const disbursementDetails = row.d_amount
      ? {
        disbursedAt: formatDateIso(row.d_date),
        disbursedBy: String(row.d_by || 'Accounts'),
        paymentMode: String(row.d_mode || 'Bank Transfer'),
        transactionRef: row.d_ref || undefined,
        paymentProofUrl: row.d_proof || undefined,
        notes: row.d_notes || undefined,
      }
      : (row.disbursement_details || undefined);

    return reconcileAdvanceRecord({
      id: String(row.id),
      companyId,
      company_id: companyId,
      employeeId: String(row.employee_id),
      employeeUuid: row.employee_uuid ? String(row.employee_uuid) : undefined,
      employeeName: String(row.employee_name || row.employee_id),
      department: String(row.department || 'General'),
      designation: String(row.designation || 'Staff'),
      policyId: String(row.policy_id || 'POL-LOAN-001'),
      policyName: String(row.policy_name || 'Advance Salary'),
      requestType: normalizeRequestType(row.request_type),
      basicSalary: roundMoney(toNum(row.basic_salary)),
      monthlyCtc: row.monthly_ctc !== null && row.monthly_ctc !== undefined ? roundMoney(toNum(row.monthly_ctc)) : undefined,
      eligibleLimitAmount: roundMoney(toNum(row.eligible_limit_amount)),
      requestedAmount: roundMoney(toNum(row.requested_amount)),
      approvedAmount: row.approved_amount !== null && row.approved_amount !== undefined ? roundMoney(toNum(row.approved_amount)) : undefined,
      disbursedAmount: row.d_amount !== null && row.d_amount !== undefined
        ? roundMoney(toNum(row.d_amount))
        : (toNum(row.disbursed_amount) > 0 ? roundMoney(toNum(row.disbursed_amount)) : undefined),
      repaidAmount: roundMoney(toNum(row.repaid_amount)),
      outstandingBalance: roundMoney(toNum(row.outstanding_balance)),
      installmentMonths: Math.max(1, Math.floor(toNum(row.installment_months, 1))),
      approvedMonths: row.approved_months !== null && row.approved_months !== undefined ? Math.max(1, Math.floor(toNum(row.approved_months, 1))) : undefined,
      monthlyDeduction: roundMoney(toNum(row.monthly_deduction)),
      deductionStartMonth: String(row.deduction_start_month || ''),
      purpose: String(row.purpose || ''),
      reasonDetails: String(row.reason_details || ''),
      internalHrNotes: row.internal_hr_notes || undefined,
      employeeVisibleNotes: row.employee_visible_notes || undefined,
      rejectionReason: row.rejection_reason || undefined,
      supportingDocumentUrl: row.supporting_document_url || undefined,
      requestedDate: formatDateIso(row.requested_date),
      neededByDate: row.needed_by_date ? formatDateIso(row.needed_by_date) : undefined,
      status: normalizeAdvanceStatus(row.status),
      hrApproval: row.hr_approval || undefined,
      ceoApproval: row.ceo_approval || undefined,
      disbursementDetails,
      repaymentSchedule: Array.isArray(row.repayment_schedule) ? row.repayment_schedule : [],
      manualRepayments: repayments.filter((r) => (r.repaymentType || 'MANUAL') !== 'PAYROLL'),
      repayments,
      auditLogs,
      idempotencyKey: row.idempotency_key || undefined,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
    });
  }
}

export const advanceSalaryRepository = new AdvanceSalaryRepository();
