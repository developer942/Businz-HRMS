import crypto from 'crypto';
import {
  advanceSalaryRepository,
  buildCalendarRepaymentSchedule,
  computeAdvanceSalarySummary,
  computeEmployeeAdvanceMetrics,
  formatPeriodMonth,
  normalizeAdvanceStatus,
  normalizeCompanyId,
  normalizeRequestType,
  parsePeriodMonth,
  reconcileAdvanceRecord,
  roundMoney,
  toNum,
  toPayrollPeriodKey,
} from '../repositories/advanceSalaryRepository.js';
import { employeeRepository } from '../repositories/employeeRepository.js';
import {
  AdvanceAuditLogEntry,
  AdvanceSalaryListFilters,
  AdvanceSalaryListResponse,
  AdvanceSalaryRecord,
  ScheduledPayrollRecoveryItem,
} from '../types/advanceSalary.js';

export interface AdvanceActorContext {
  id: string;
  employeeId: string;
  name: string;
  email: string;
  role: string;
  department: string;
  designation: string;
  companyId: string;
  roleExplicitlySet?: boolean;
}

export class AdvanceSalaryError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function classifyAdvanceActor(actor: AdvanceActorContext) {
  const role = String(actor.role || '').trim().toLowerCase();
  const explicit = Boolean(actor.roleExplicitlySet);
  const dept = explicit ? '' : String(actor.department || '').trim().toLowerCase();
  const desig = explicit ? '' : String(actor.designation || '').trim().toLowerCase();
  const empId = String(actor.employeeId || '').trim().toUpperCase();

  const isCeo =
    role === 'ceo' ||
    role === 'super admin' ||
    role === 'super_admin' ||
    (!explicit && (desig.includes('ceo') || desig.includes('managing director') || empId === 'VRM-001')) ||
    empId === 'EMP-000';

  const isHr =
    role === 'hr' ||
    role === 'hr manager' ||
    role === 'hr_manager' ||
    role === 'hr admin' ||
    role === 'admin' ||
    (!explicit && (dept === 'hr' || dept.includes('human resource') || desig.includes('hr')));

  const isAccounts =
    role === 'accounts' ||
    role === 'finance manager' ||
    role === 'finance_manager' ||
    role === 'finance' ||
    role === 'accountant' ||
    (!explicit && (dept.includes('accounts') || dept.includes('finance') || desig.includes('account') || desig.includes('finance')));

  return {
    isCeo,
    isHr,
    isAccounts,
    canViewCompanyWide: isCeo || isHr || isAccounts,
    canApprove: isCeo || isHr,
    canDisburse: isAccounts,
    canRecordRepayment: isAccounts || isCeo || isHr,
  };
}

function recordBelongsToActor(record: AdvanceSalaryRecord, actor: AdvanceActorContext): boolean {
  const ids = new Set(
    [actor.employeeId, actor.id]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const recEmp = String(record.employeeId || '').trim().toLowerCase();
  const recUuid = String(record.employeeUuid || '').trim().toLowerCase();
  if ((recEmp && ids.has(recEmp)) || (recUuid && ids.has(recUuid))) return true;
  return false;
}

function isTargetHrStaff(record: AdvanceSalaryRecord): boolean {
  const dept = String(record.department || '').trim().toLowerCase();
  const desig = String(record.designation || '').trim().toLowerCase();
  return dept === 'hr' || dept.includes('human resource') || desig.includes('hr');
}

function defaultDeductionStartMonth(deductionStartPolicy?: string): string {
  const now = new Date();
  const offset = String(deductionStartPolicy || '').toUpperCase() === 'CURRENT_MONTH' ? 0 : 1;
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  return formatPeriodMonth(d.getUTCFullYear(), d.getUTCMonth() + 1);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function nowTimestamp(): string {
  return new Date().toISOString().slice(0, 16).replace('T', ' ');
}

export class AdvanceSalaryService {
  async list(
    actor: AdvanceActorContext,
    filters: Partial<AdvanceSalaryListFilters> = {}
  ): Promise<AdvanceSalaryListResponse> {
    const companyId = normalizeCompanyId(actor.companyId || filters.companyId);
    const perms = classifyAdvanceActor(actor);

    const [allCompanyRecords, policy] = await Promise.all([
      advanceSalaryRepository.listAll(companyId),
      advanceSalaryRepository.getActivePolicy(),
    ]);

    // Role-based scope: regular employees strictly see ONLY their own advance records
    const scopedRecords = perms.canViewCompanyWide
      ? allCompanyRecords
      : allCompanyRecords.filter((r) => recordBelongsToActor(r, actor));

    // Summary reflects the caller's full authorized scope before table search/tab filters
    const summary = computeAdvanceSalarySummary(scopedRecords);

    let filtered = scopedRecords;

    if (filters.employeeId && perms.canViewCompanyWide) {
      const targetEmp = String(filters.employeeId).trim().toLowerCase();
      filtered = filtered.filter(
        (r) =>
          String(r.employeeId || '').trim().toLowerCase() === targetEmp ||
          String(r.employeeUuid || '').trim().toLowerCase() === targetEmp
      );
    }

    if (filters.status && String(filters.status).trim().toLowerCase() !== 'all') {
      const stFilter = String(filters.status).trim().toLowerCase();
      filtered = filtered.filter((r) => {
        const st = normalizeAdvanceStatus(r.status).toLowerCase();
        if (stFilter === 'pending') return st === 'pending' || st === 'under review';
        if (stFilter === 'active' || stFilter === 'disbursed') {
          return (st === 'active' || st === 'disbursed') && toNum(r.outstandingBalance) > 0;
        }
        return st === stFilter;
      });
    }

    if (filters.department && String(filters.department).trim().toUpperCase() !== 'ALL') {
      const deptTarget = String(filters.department).trim().toLowerCase();
      filtered = filtered.filter((r) => String(r.department || '').trim().toLowerCase() === deptTarget);
    }

    if (filters.requestType && String(filters.requestType).trim().toUpperCase() !== 'ALL') {
      const normalizedType = normalizeRequestType(filters.requestType).toLowerCase();
      filtered = filtered.filter((r) => normalizeRequestType(r.requestType).toLowerCase() === normalizedType);
    }

    if (filters.dateFrom) {
      const from = String(filters.dateFrom).slice(0, 10);
      filtered = filtered.filter((r) => String(r.requestedDate || '').slice(0, 10) >= from);
    }
    if (filters.dateTo) {
      const to = String(filters.dateTo).slice(0, 10);
      filtered = filtered.filter((r) => String(r.requestedDate || '').slice(0, 10) <= to);
    }

    if (filters.search && String(filters.search).trim()) {
      const q = String(filters.search).trim().toLowerCase();
      filtered = filtered.filter(
        (r) =>
          String(r.employeeName || '').toLowerCase().includes(q) ||
          String(r.employeeId || '').toLowerCase().includes(q) ||
          String(r.id || '').toLowerCase().includes(q) ||
          String(r.purpose || '').toLowerCase().includes(q) ||
          String(r.department || '').toLowerCase().includes(q)
      );
    }

    const total = filtered.length;
    const pageSize = Math.max(1, Math.min(200, Math.floor(toNum(filters.pageSize, 100))));
    const page = Math.max(1, Math.floor(toNum(filters.page, 1)));
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const offset = (page - 1) * pageSize;
    const paged = filters.page || filters.pageSize ? filtered.slice(offset, offset + pageSize) : filtered;

    return {
      records: paged,
      summary,
      pagination: {
        page,
        pageSize,
        total,
        totalPages,
      },
      policy,
    };
  }

  async getById(actor: AdvanceActorContext, id: string): Promise<AdvanceSalaryRecord> {
    const companyId = normalizeCompanyId(actor.companyId);
    const record = await advanceSalaryRepository.findById(id, companyId);
    if (!record) {
      throw new AdvanceSalaryError(404, 'NOT_FOUND', 'Advance salary request not found.');
    }
    const perms = classifyAdvanceActor(actor);
    if (!perms.canViewCompanyWide && !recordBelongsToActor(record, actor)) {
      throw new AdvanceSalaryError(403, 'FORBIDDEN', 'You are not authorized to view another employee’s advance salary details.');
    }
    return record;
  }

  async submitRequest(
    actor: AdvanceActorContext,
    input: {
      id?: string;
      employeeId?: string;
      employeeName?: string;
      department?: string;
      designation?: string;
      requestType?: string;
      requestedAmount: number;
      installmentMonths?: number;
      deductionStartMonth?: string;
      purpose: string;
      reasonDetails?: string;
      neededByDate?: string;
      basicSalary?: number;
      monthlyCtc?: number;
      eligibleLimitAmount?: number;
      policyId?: string;
      policyName?: string;
      supportingDocumentUrl?: string;
      idempotencyKey?: string;
    }
  ): Promise<{ record: AdvanceSalaryRecord; alreadyExists: boolean }> {
    const companyId = normalizeCompanyId(actor.companyId);
    const perms = classifyAdvanceActor(actor);

    if (input.idempotencyKey) {
      const existing = await advanceSalaryRepository.findByIdempotencyKey(companyId, input.idempotencyKey);
      if (existing) {
        return { record: existing, alreadyExists: true };
      }
    }

    const requestedAmount = roundMoney(toNum(input.requestedAmount));
    if (requestedAmount <= 0) {
      throw new AdvanceSalaryError(400, 'INVALID_AMOUNT', 'Requested amount must be greater than zero.');
    }

    const purpose = String(input.purpose || '').trim();
    if (!purpose) {
      throw new AdvanceSalaryError(400, 'PURPOSE_REQUIRED', 'Purpose / reason is required.');
    }

    // Employees may only submit for themselves
    const requestedEmpId = String(input.employeeId || actor.employeeId || actor.id).trim();
    const targetEmpId = perms.canApprove && requestedEmpId ? requestedEmpId : (actor.employeeId || actor.id);

    // Resolve employee metadata from DB when available
    let emp: any = null;
    try {
      emp = await employeeRepository.getEmployeeById(targetEmpId);
    } catch {
      emp = null;
    }

    const canonicalEmpId = String(emp?.employeeId || targetEmpId).trim();
    const canonicalEmpName = String(
      input.employeeName ||
      (emp ? `${emp.firstName || ''} ${emp.lastName || ''}`.trim() : '') ||
      actor.name ||
      canonicalEmpId
    ).trim();
    const department = String(input.department || emp?.department || actor.department || 'General').trim();
    const designation = String(input.designation || emp?.designation || actor.designation || 'Staff').trim();

    const policy = await advanceSalaryRepository.getActivePolicy();
    const minMonths = Math.max(1, Math.floor(toNum(policy?.minRepaymentMonths, 1)));
    const maxMonths = Math.max(minMonths, Math.floor(toNum(policy?.maxRepaymentMonths, 24)));
    const isFullOnly = String(policy?.repaymentType || '').toUpperCase() === 'FULL' &&
      normalizeRequestType(input.requestType) === 'Advance Salary';
    const months = isFullOnly
      ? 1
      : Math.max(minMonths, Math.min(maxMonths, Math.floor(toNum(input.installmentMonths, 1))));

    const maxPolicyAmt = toNum(policy?.maxLoanAmount, 0);
    if (maxPolicyAmt > 0 && requestedAmount > maxPolicyAmt) {
      throw new AdvanceSalaryError(
        400,
        'EXCEEDS_LIMIT',
        `Requested amount exceeds active policy maximum limit of ₹${maxPolicyAmt.toFixed(2)}.`
      );
    }

    const startMonth = String(input.deductionStartMonth || '').trim() ||
      defaultDeductionStartMonth(policy?.deductionStart);
    const monthlyDeduction = months === 1 ? requestedAmount : roundMoney(requestedAmount / months);
    const loanId =
      String(input.id || '').trim() ||
      `ADV-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const reqDate = todayIso();
    const ts = nowTimestamp();

    const schedule = buildCalendarRepaymentSchedule({
      principal: requestedAmount,
      months,
      startMonth,
      monthlyDeduction,
    });

    const empMetrics = computeEmployeeAdvanceMetrics(emp, policy);
    const resolvedBasicSalary = roundMoney(toNum(input.basicSalary) || empMetrics.basicSalary);
    const resolvedMonthlyCtc = roundMoney(
      toNum(input.monthlyCtc) || empMetrics.monthlyCtc || resolvedBasicSalary
    );
    const resolvedEligibleLimit = roundMoney(
      toNum(input.eligibleLimitAmount) ||
        empMetrics.eligibleLimitAmount ||
        maxPolicyAmt ||
        requestedAmount
    );

    const newRecord: AdvanceSalaryRecord = {
      id: loanId,
      companyId,
      company_id: companyId,
      employeeId: canonicalEmpId,
      employeeUuid: emp?.id || (actor.id && actor.id.includes('-') ? actor.id : undefined),
      employeeName: canonicalEmpName,
      department,
      designation,
      policyId: String(input.policyId || policy?.id || 'POL-LOAN-001'),
      policyName: String(input.policyName || policy?.policyName || 'Advance Salary'),
      requestType: normalizeRequestType(input.requestType),
      basicSalary: resolvedBasicSalary,
      monthlyCtc: resolvedMonthlyCtc,
      eligibleLimitAmount: resolvedEligibleLimit,
      requestedAmount,
      repaidAmount: 0,
      outstandingBalance: 0, // Strictly 0 until actually disbursed by Accounts
      installmentMonths: months,
      monthlyDeduction,
      deductionStartMonth: startMonth,
      purpose,
      reasonDetails: String(input.reasonDetails || ''),
      supportingDocumentUrl: input.supportingDocumentUrl,
      requestedDate: reqDate,
      neededByDate: input.neededByDate ? String(input.neededByDate).slice(0, 10) : reqDate,
      status: 'Pending',
      repaymentSchedule: schedule,
      manualRepayments: [],
      repayments: [],
      auditLogs: [
        {
          id: `LOG-${Date.now()}-1`,
          loanId,
          action: 'Loan Requested',
          performedBy: `${actor.name} (${actor.employeeId || actor.role})`,
          performedByRole: actor.role,
          timestamp: ts,
          notes: `Requested ₹${requestedAmount.toFixed(2)} for ${months} ${months === 1 ? 'month' : 'months'} (EMI: ₹${monthlyDeduction.toFixed(2)}/mo). Reason: ${purpose}`,
        },
      ],
      idempotencyKey: input.idempotencyKey,
    };

    const created = await advanceSalaryRepository.create(newRecord);
    return { record: created, alreadyExists: false };
  }

  async reviewRequest(
    actor: AdvanceActorContext,
    id: string,
    input: {
      action: 'Approve' | 'Reject';
      approvedAmount?: number;
      approvedMonths?: number;
      monthlyDeduction?: number;
      deductionStartMonth?: string;
      internalHrNotes?: string;
      employeeVisibleNotes?: string;
      rejectionReason?: string;
    }
  ): Promise<{ record: AdvanceSalaryRecord; alreadyProcessed: boolean }> {
    const companyId = normalizeCompanyId(actor.companyId);
    const perms = classifyAdvanceActor(actor);
    const policy = await advanceSalaryRepository.getActivePolicy();
    const approvalRule = String(policy?.approvalBy || 'HR_OR_CEO').toUpperCase();
    const authorized = approvalRule === 'CEO' ? perms.isCeo : perms.canApprove;

    if (!authorized) {
      throw new AdvanceSalaryError(
        403,
        'FORBIDDEN',
        approvalRule === 'CEO'
          ? 'Only CEO can approve or reject advance salary requests per active policy.'
          : 'Only HR or CEO can approve or reject advance salary requests.'
      );
    }

    const existing = await advanceSalaryRepository.findById(id, companyId);
    if (!existing) {
      throw new AdvanceSalaryError(404, 'NOT_FOUND', 'Advance salary request not found.');
    }

    // HR cannot approve/reject HR staff requests (CEO-only) or self-approve
    if (!perms.isCeo && (isTargetHrStaff(existing) || recordBelongsToActor(existing, actor))) {
      throw new AdvanceSalaryError(
        403,
        'FORBIDDEN',
        'HR staff advance salary requests must be reviewed by the CEO.'
      );
    }

    const currentStatus = normalizeAdvanceStatus(existing.status);
    const desiredStatus = input.action === 'Approve' ? 'Approved' : 'Rejected';

    // Strict idempotency: repeated identical approval/rejection returns existing record safely
    if (currentStatus === desiredStatus) {
      return { record: existing, alreadyProcessed: true };
    }
    if (currentStatus === 'Active' || currentStatus === 'Disbursed' || currentStatus === 'Closed') {
      if (input.action === 'Approve') {
        return { record: existing, alreadyProcessed: true };
      }
      throw new AdvanceSalaryError(
        409,
        'INVALID_STATE',
        `Cannot reject an advance that is already ${currentStatus}.`
      );
    }
    if (currentStatus !== 'Pending' && currentStatus !== 'Under Review') {
      throw new AdvanceSalaryError(
        409,
        'INVALID_STATE',
        `Advance request in status '${currentStatus}' cannot be ${input.action.toLowerCase()}ed.`
      );
    }

    const approverRoleLabel = perms.isCeo ? 'CEO' : 'HR';
    const approverName = `${actor.name} (${approverRoleLabel})`;
    const ts = nowTimestamp();

    if (input.action === 'Approve') {
      const approvedAmt = roundMoney(toNum(input.approvedAmount, existing.requestedAmount));
      if (approvedAmt <= 0) {
        throw new AdvanceSalaryError(400, 'INVALID_AMOUNT', 'Approved amount must be greater than zero.');
      }
      const approvedMonths = Math.max(1, Math.floor(toNum(input.approvedMonths, existing.installmentMonths)));
      const emi = approvedMonths === 1
        ? approvedAmt
        : roundMoney(toNum(input.monthlyDeduction, approvedAmt / approvedMonths));
      const startMonth = String(input.deductionStartMonth || existing.deductionStartMonth || '').trim() ||
        defaultDeductionStartMonth(policy?.deductionStart);

      const schedule = buildCalendarRepaymentSchedule({
        principal: approvedAmt,
        months: approvedMonths,
        startMonth,
        monthlyDeduction: emi,
      });

      const approvalMeta = {
        approvedBy: approverName,
        approvedAt: ts,
        remarks: input.internalHrNotes || undefined,
        status: 'Approved' as const,
      };

      const auditLog: AdvanceAuditLogEntry = {
        id: `LOG-${Date.now()}-REV`,
        loanId: existing.id,
        action: `Request Approved by ${approverRoleLabel}`,
        performedBy: approverName,
        performedByRole: actor.role,
        timestamp: ts,
        previousValue: `Status: ${existing.status}, Requested: ₹${existing.requestedAmount.toFixed(2)}`,
        newValue: `Status: Approved, Sanctioned: ₹${approvedAmt.toFixed(2)} @ ₹${emi.toFixed(2)}/mo for ${approvedMonths} mos. Pending Accounts disbursement.`,
      };

      const updated: AdvanceSalaryRecord = {
        ...existing,
        status: 'Approved',
        approvedAmount: approvedAmt,
        approvedMonths,
        monthlyDeduction: emi,
        deductionStartMonth: startMonth,
        outstandingBalance: 0, // Strictly 0 until Accounts disburses funds
        internalHrNotes: input.internalHrNotes ?? existing.internalHrNotes,
        employeeVisibleNotes: input.employeeVisibleNotes ||
          (approvedMonths === 1
            ? `Approved for ₹${approvedAmt.toFixed(2)}. Full amount scheduled for ${startMonth} after disbursement.`
            : `Approved for ₹${approvedAmt.toFixed(2)} across ${approvedMonths} months (₹${emi.toFixed(2)}/mo starting ${startMonth}) after disbursement.`),
        repaymentSchedule: schedule,
        ...(perms.isCeo ? { ceoApproval: approvalMeta } : { hrApproval: approvalMeta, ceoApproval: approvalMeta }),
        auditLogs: [...existing.auditLogs, auditLog],
      };

      const saved = await advanceSalaryRepository.updateReview(updated, auditLog);
      return { record: saved, alreadyProcessed: false };
    }

    const rejectionReason = String(input.rejectionReason || '').trim() ||
      'Request does not meet current organizational advance salary guidelines.';
    const rejectionMeta = {
      approvedBy: approverName,
      approvedAt: ts,
      remarks: rejectionReason,
      status: 'Rejected' as const,
    };
    const auditLog: AdvanceAuditLogEntry = {
      id: `LOG-${Date.now()}-REJ`,
      loanId: existing.id,
      action: `Request Rejected by ${approverRoleLabel}`,
      performedBy: approverName,
      performedByRole: actor.role,
      timestamp: ts,
      previousValue: `Status: ${existing.status}`,
      newValue: `Status: Rejected. Reason: ${rejectionReason}`,
    };

    const updated: AdvanceSalaryRecord = {
      ...existing,
      status: 'Rejected',
      rejectionReason,
      internalHrNotes: input.internalHrNotes ?? existing.internalHrNotes,
      outstandingBalance: 0,
      ...(perms.isCeo ? { ceoApproval: rejectionMeta } : { hrApproval: rejectionMeta, ceoApproval: rejectionMeta }),
      auditLogs: [...existing.auditLogs, auditLog],
    };

    const saved = await advanceSalaryRepository.updateReview(updated, auditLog);
    return { record: saved, alreadyProcessed: false };
  }

  async disburseRequest(
    actor: AdvanceActorContext,
    id: string,
    input: {
      disbursedAmount?: number;
      disbursedDate?: string;
      paymentMode?: string;
      transactionRef?: string;
      notes?: string;
      paymentProofUrl?: string;
      idempotencyKey?: string;
    }
  ): Promise<{ record: AdvanceSalaryRecord; alreadyDisbursed: boolean }> {
    const companyId = normalizeCompanyId(actor.companyId);
    const perms = classifyAdvanceActor(actor);

    if (!perms.canDisburse) {
      throw new AdvanceSalaryError(
        403,
        'FORBIDDEN',
        'Only authorized Accounts / Finance staff can disburse approved advance salary requests.'
      );
    }

    const existing = await advanceSalaryRepository.findById(id, companyId);
    if (!existing) {
      throw new AdvanceSalaryError(404, 'NOT_FOUND', 'Advance salary request not found.');
    }

    const currentStatus = normalizeAdvanceStatus(existing.status);
    // Strict idempotency: repeated disbursement tap on an already disbursed/active/closed loan never double-disburses
    if (currentStatus === 'Active' || currentStatus === 'Disbursed' || currentStatus === 'Closed') {
      return { record: existing, alreadyDisbursed: true };
    }
    if (currentStatus !== 'Approved') {
      throw new AdvanceSalaryError(
        409,
        'INVALID_STATE',
        `Only HR/CEO Approved advance requests can be disbursed (current status: ${currentStatus}).`
      );
    }

    const disbursedAmount = roundMoney(
      toNum(input.disbursedAmount, existing.approvedAmount ?? existing.requestedAmount)
    );
    if (disbursedAmount <= 0) {
      throw new AdvanceSalaryError(400, 'INVALID_AMOUNT', 'Disbursed amount must be greater than zero.');
    }
    const maxSanctioned = existing.approvedAmount ?? existing.requestedAmount;
    if (disbursedAmount > maxSanctioned + 0.01) {
      throw new AdvanceSalaryError(
        400,
        'EXCEEDS_APPROVED',
        `Disbursed amount (₹${disbursedAmount.toFixed(2)}) cannot exceed approved amount (₹${maxSanctioned.toFixed(2)}).`
      );
    }

    const disbursedDate = input.disbursedDate ? String(input.disbursedDate).slice(0, 10) : todayIso();
    const paymentMode = String(input.paymentMode || 'Bank Transfer').trim();
    const officer = `${actor.name} (${actor.role})`;
    const months = existing.approvedMonths || existing.installmentMonths || 1;
    const emi = months === 1
      ? disbursedAmount
      : roundMoney(existing.monthlyDeduction > 0 ? existing.monthlyDeduction : disbursedAmount / months);
    const startMonth = existing.deductionStartMonth || defaultDeductionStartMonth();

    const schedule = buildCalendarRepaymentSchedule({
      principal: disbursedAmount,
      months,
      startMonth,
      monthlyDeduction: emi,
    });

    const auditLog: AdvanceAuditLogEntry = {
      id: `LOG-${Date.now()}-DISB`,
      loanId: existing.id,
      action: 'Loan Disbursed by Accounts',
      performedBy: officer,
      performedByRole: actor.role,
      timestamp: nowTimestamp(),
      previousValue: 'Status: Approved',
      newValue: `Status: Active, Disbursed ₹${disbursedAmount.toFixed(2)} via ${paymentMode} Ref: ${input.transactionRef || 'N/A'}`,
    };

    const nextRecord: AdvanceSalaryRecord = {
      ...existing,
      status: 'Active',
      disbursedAmount,
      repaidAmount: 0,
      outstandingBalance: disbursedAmount,
      monthlyDeduction: emi,
      disbursementDetails: {
        disbursedAt: disbursedDate,
        disbursedBy: officer,
        paymentMode,
        transactionRef: input.transactionRef,
        notes: input.notes,
        paymentProofUrl: input.paymentProofUrl,
      },
      repaymentSchedule: schedule,
      auditLogs: [...existing.auditLogs, auditLog],
    };

    const saved = await advanceSalaryRepository.recordDisbursement(
      nextRecord,
      {
        disbursedAmount,
        disbursedDate,
        paymentMode,
        transactionRef: input.transactionRef,
        paymentProofUrl: input.paymentProofUrl,
        notes: input.notes,
        disbursedBy: officer,
        idempotencyKey: input.idempotencyKey,
      },
      auditLog
    );

    return { record: saved, alreadyDisbursed: false };
  }

  async recordManualRepayment(
    actor: AdvanceActorContext,
    id: string,
    input: {
      amount: number;
      repaymentDate?: string;
      paymentMode?: string;
      referenceNumber?: string;
      notes?: string;
      idempotencyKey?: string;
    }
  ): Promise<{ record: AdvanceSalaryRecord; alreadyRecorded: boolean }> {
    const companyId = normalizeCompanyId(actor.companyId);
    const perms = classifyAdvanceActor(actor);

    if (!perms.canRecordRepayment) {
      throw new AdvanceSalaryError(403, 'FORBIDDEN', 'Only Accounts, HR, or CEO can record manual repayments.');
    }

    const existing = await advanceSalaryRepository.findById(id, companyId);
    if (!existing) {
      throw new AdvanceSalaryError(404, 'NOT_FOUND', 'Advance salary loan not found.');
    }

    const currentStatus = normalizeAdvanceStatus(existing.status);
    if (currentStatus !== 'Active' && currentStatus !== 'Disbursed') {
      throw new AdvanceSalaryError(
        409,
        'INVALID_STATE',
        `Repayments can only be recorded for Active/Disbursed loans (current status: ${currentStatus}).`
      );
    }

    const requestedPay = roundMoney(toNum(input.amount));
    if (requestedPay <= 0) {
      throw new AdvanceSalaryError(400, 'INVALID_AMOUNT', 'Repayment amount must be greater than zero.');
    }

    const appliedAmount = roundMoney(Math.min(requestedPay, existing.outstandingBalance));
    if (appliedAmount <= 0) {
      return { record: existing, alreadyRecorded: true };
    }

    const repaymentDate = input.repaymentDate ? String(input.repaymentDate).slice(0, 10) : todayIso();
    const paymentMode = String(input.paymentMode || 'Bank Transfer').trim();
    const recorder = `${actor.name} (${actor.role})`;
    const newBal = roundMoney(Math.max(0, existing.outstandingBalance - appliedAmount));
    const isClosed = newBal <= 0.005;

    const repEntry = {
      id: `PAY-MAN-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      loanId: existing.id,
      repaymentType: 'MANUAL' as const,
      amount: appliedAmount,
      repaymentDate,
      paymentMode,
      referenceNumber: input.referenceNumber,
      recordedBy: recorder,
      notes: input.notes,
      idempotencyKey: input.idempotencyKey,
    };

    const auditLog: AdvanceAuditLogEntry = {
      id: `LOG-${Date.now()}-REP`,
      loanId: existing.id,
      action: isClosed ? 'Loan Closed (Manual Repayment)' : 'Manual Repayment Added',
      performedBy: recorder,
      performedByRole: actor.role,
      timestamp: nowTimestamp(),
      previousValue: `Outstanding: ₹${existing.outstandingBalance.toFixed(2)}`,
      newValue: `Outstanding: ₹${newBal.toFixed(2)} (Paid ₹${appliedAmount.toFixed(2)} via ${paymentMode})`,
    };

    return advanceSalaryRepository.addRepayment(existing, repEntry, auditLog);
  }

  /**
   * Computes scheduled Payroll recovery for an employee in a given (month, year).
   * Rules enforced strictly:
   * 1. ONLY disbursed active loans (`Active` / `Disbursed`) with `outstandingBalance > 0`.
   *    Pending or Approved (undisbursed) requests are NEVER deducted from salary.
   * 2. Only loans whose `deductionStartMonth <= target (year, month)` and disbursement date <= end of target month.
   * 3. Never double-deducts if a PAYROLL repayment already exists for `YYYY-MM`.
   */
  async getScheduledPayrollRecoveryForEmployee(params: {
    employeeId: string;
    employeeUuid?: string;
    companyId?: string;
    month: number;
    year: number;
    preloadedRecords?: AdvanceSalaryRecord[];
    includeAlreadyAppliedForPeriod?: boolean;
  }): Promise<{
    advanceRecovery: number;
    loanRecovery: number;
    totalRecovery: number;
    items: ScheduledPayrollRecoveryItem[];
  }> {
    const companyId = normalizeCompanyId(params.companyId);
    const all = Array.isArray(params.preloadedRecords)
      ? params.preloadedRecords
      : await advanceSalaryRepository.listAll(companyId);
    const targetPeriodKey = toPayrollPeriodKey(params.year, params.month);
    const targetMonthOrdinal = params.year * 12 + params.month;
    const monthEndIso = new Date(Date.UTC(params.year, params.month, 0)).toISOString().slice(0, 10);

    const empIds = new Set(
      [params.employeeId, params.employeeUuid]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );

    let advanceRecovery = 0;
    let loanRecovery = 0;
    const items: ScheduledPayrollRecoveryItem[] = [];

    for (const loan of all) {
      const recEmp = String(loan.employeeId || '').trim().toLowerCase();
      const recUuid = String(loan.employeeUuid || '').trim().toLowerCase();
      if (!((recEmp && empIds.has(recEmp)) || (recUuid && empIds.has(recUuid)))) {
        continue;
      }

      // Check if a PAYROLL repayment was already applied for this exact period
      const appliedPeriodRepayments = (loan.repayments || []).filter(
        (r) => r.repaymentType === 'PAYROLL' && r.payrollPeriod === targetPeriodKey
      );
      if (appliedPeriodRepayments.length > 0) {
        if (!params.includeAlreadyAppliedForPeriod) {
          // Do not double-deduct when applying repayments to the loan ledger
          continue;
        }
        // When recalculating the same payroll month's salary sheet, preserve the deduction already applied for this period
        const appliedAmt = roundMoney(
          appliedPeriodRepayments.reduce((sum, r) => sum + toNum(r.amount), 0)
        );
        if (appliedAmt > 0) {
          if (normalizeRequestType(loan.requestType) === 'Employee Loan') {
            loanRecovery = roundMoney(loanRecovery + appliedAmt);
          } else {
            advanceRecovery = roundMoney(advanceRecovery + appliedAmt);
          }
          items.push({
            advanceId: loan.id,
            requestType: loan.requestType,
            amount: appliedAmt,
            installmentNumber: (appliedPeriodRepayments[0] as any)?.installmentNumber ?? 1,
            periodMonth: formatPeriodMonth(params.year, params.month),
            outstandingBefore: roundMoney(loan.outstandingBalance + appliedAmt),
          });
        }
        continue;
      }

      const st = normalizeAdvanceStatus(loan.status);
      if ((st !== 'Active' && st !== 'Disbursed') || toNum(loan.outstandingBalance) <= 0) {
        continue;
      }

      // Verify disbursement occurred on or before end of target payroll month
      const disbDate = loan.disbursementDetails?.disbursedAt?.slice(0, 10);
      if (disbDate && disbDate > monthEndIso) {
        continue;
      }

      // Verify deductionStartMonth <= target payroll month
      const parsedStart = parsePeriodMonth(loan.deductionStartMonth);
      if (parsedStart) {
        const startOrdinal = parsedStart.year * 12 + parsedStart.month;
        if (startOrdinal > targetMonthOrdinal) {
          continue;
        }
      }

      const nextPending = loan.repaymentSchedule.find((inst) => inst.status !== 'Deducted');
      const rawEmi = nextPending
        ? Math.max(0, roundMoney(nextPending.scheduledAmount - nextPending.actualDeducted))
        : roundMoney(loan.monthlyDeduction);
      const due = roundMoney(Math.min(rawEmi > 0 ? rawEmi : loan.monthlyDeduction, loan.outstandingBalance));
      if (due <= 0) continue;

      if (normalizeRequestType(loan.requestType) === 'Employee Loan') {
        loanRecovery = roundMoney(loanRecovery + due);
      } else {
        advanceRecovery = roundMoney(advanceRecovery + due);
      }

      items.push({
        advanceId: loan.id,
        requestType: loan.requestType,
        amount: due,
        installmentNumber: nextPending?.installmentNumber ?? 1,
        periodMonth: formatPeriodMonth(params.year, params.month),
        outstandingBefore: loan.outstandingBalance,
      });
    }

    return {
      advanceRecovery,
      loanRecovery,
      totalRecovery: roundMoney(advanceRecovery + loanRecovery),
      items,
    };
  }

  /**
   * Persists payroll deductions idempotently into `advance_salary_repayments` and
   * reconciles each loan's outstanding balance and auto-closure status.
   */
  async applyPayrollRecoveryForEmployee(params: {
    employeeId: string;
    employeeUuid?: string;
    companyId?: string;
    month: number;
    year: number;
    payrollBatchId: string;
    recordedBy?: string;
    maxDeductibleAmount?: number;
    preloadedRecords?: AdvanceSalaryRecord[];
  }): Promise<{ totalApplied: number; appliedAdvanceIds: string[]; skippedDuplicates: number }> {
    const companyId = normalizeCompanyId(params.companyId);
    const scheduled = await this.getScheduledPayrollRecoveryForEmployee(params);
    const periodKey = toPayrollPeriodKey(params.year, params.month);
    const periodLabel = formatPeriodMonth(params.year, params.month);

    let remainingCap = params.maxDeductibleAmount !== undefined
      ? roundMoney(Math.max(0, params.maxDeductibleAmount))
      : Number.POSITIVE_INFINITY;

    let totalApplied = 0;
    let skippedDuplicates = 0;
    const appliedAdvanceIds: string[] = [];

    for (const item of scheduled.items) {
      if (remainingCap <= 0.005) break;
      const loan = await advanceSalaryRepository.findById(item.advanceId, companyId);
      if (!loan || loan.outstandingBalance <= 0) continue;

      const applyAmt = roundMoney(Math.min(item.amount, loan.outstandingBalance, remainingCap));
      if (applyAmt <= 0) continue;

      const newBal = roundMoney(Math.max(0, loan.outstandingBalance - applyAmt));
      const isClosed = newBal <= 0.005;

      const repEntry = {
        id: `PAY-PRL-${periodKey}-${loan.id}`,
        loanId: loan.id,
        repaymentType: 'PAYROLL' as const,
        amount: applyAmt,
        repaymentDate: todayIso(),
        payrollPeriod: periodKey,
        payrollBatchId: params.payrollBatchId,
        installmentNumber: item.installmentNumber,
        paymentMode: 'Payroll Deduction',
        referenceNumber: params.payrollBatchId,
        recordedBy: params.recordedBy || 'Payroll Engine',
        notes: `Automated ${periodLabel} payroll deduction (${params.payrollBatchId})`,
        idempotencyKey: `PAYROLL:${periodKey}:${loan.id}`,
      };

      const auditLog: AdvanceAuditLogEntry = {
        id: `LOG-PRL-${periodKey}-${loan.id}`,
        loanId: loan.id,
        action: isClosed ? 'Loan Closed (Payroll Repaid)' : 'Payroll Salary Deduction',
        performedBy: params.recordedBy || 'Payroll Engine',
        performedByRole: 'System',
        timestamp: nowTimestamp(),
        previousValue: `Outstanding: ₹${loan.outstandingBalance.toFixed(2)}`,
        newValue: `Outstanding: ₹${newBal.toFixed(2)} (Deducted ₹${applyAmt.toFixed(2)} in ${periodLabel} Batch)`,
      };

      const res = await advanceSalaryRepository.addRepayment(loan, repEntry, auditLog);
      if (res.alreadyRecorded) {
        skippedDuplicates += 1;
      } else {
        totalApplied = roundMoney(totalApplied + applyAmt);
        remainingCap = roundMoney(Math.max(0, remainingCap - applyAmt));
        appliedAdvanceIds.push(loan.id);
      }
    }

    return { totalApplied, appliedAdvanceIds, skippedDuplicates };
  }

  /**
   * Batched payroll advance/loan recovery persistence across an entire payroll run.
   * Uses the preloaded company advance records and executes ONE DB transaction + ONE legacy mirror.
   */
  async applyPayrollRecoveriesBatch(params: {
    companyId: string;
    month: number;
    year: number;
    payrollBatchId: string;
    recordedBy?: string;
    preloadedRecords?: AdvanceSalaryRecord[];
    targets: Array<{ employeeId: string; employeeUuid?: string; maxDeductibleAmount: number }>;
  }): Promise<{ appliedCount: number; skippedDuplicates: number; appliedAdvanceIds: string[] }> {
    const companyId = normalizeCompanyId(params.companyId);
    const validTargets = (params.targets || []).filter(t => Number(t.maxDeductibleAmount) > 0);
    if (validTargets.length === 0) {
      return { appliedCount: 0, skippedDuplicates: 0, appliedAdvanceIds: [] };
    }

    const allRecords = Array.isArray(params.preloadedRecords)
      ? params.preloadedRecords
      : await advanceSalaryRepository.listAll(companyId);
    const byId = new Map<string, AdvanceSalaryRecord>(allRecords.map(r => [r.id, r]));
    const periodKey = toPayrollPeriodKey(params.year, params.month);
    const periodLabel = formatPeriodMonth(params.year, params.month);

    const batchEntries: Array<{
      record: AdvanceSalaryRecord;
      repayment: any;
      auditLog: AdvanceAuditLogEntry;
    }> = [];

    for (const target of validTargets) {
      const scheduled = await this.getScheduledPayrollRecoveryForEmployee({
        employeeId: target.employeeId,
        employeeUuid: target.employeeUuid,
        companyId,
        month: params.month,
        year: params.year,
        preloadedRecords: allRecords,
      });
      let remainingCap = roundMoney(Math.max(0, target.maxDeductibleAmount));
      for (const item of scheduled.items) {
        if (remainingCap <= 0.005) break;
        const loan = byId.get(item.advanceId);
        if (!loan || loan.outstandingBalance <= 0) continue;
        const applyAmt = roundMoney(Math.min(item.amount, loan.outstandingBalance, remainingCap));
        if (applyAmt <= 0) continue;

        const newBal = roundMoney(Math.max(0, loan.outstandingBalance - applyAmt));
        const isClosed = newBal <= 0.005;

        batchEntries.push({
          record: loan,
          repayment: {
            id: `PAY-PRL-${periodKey}-${loan.id}`,
            loanId: loan.id,
            repaymentType: 'PAYROLL' as const,
            amount: applyAmt,
            repaymentDate: todayIso(),
            payrollPeriod: periodKey,
            payrollBatchId: params.payrollBatchId,
            installmentNumber: item.installmentNumber,
            paymentMode: 'Payroll Deduction',
            referenceNumber: params.payrollBatchId,
            recordedBy: params.recordedBy || 'Payroll Engine',
            notes: `Automated ${periodLabel} payroll deduction (${params.payrollBatchId})`,
            idempotencyKey: `PAYROLL:${periodKey}:${loan.id}`,
          },
          auditLog: {
            id: `LOG-PRL-${periodKey}-${loan.id}`,
            loanId: loan.id,
            action: isClosed ? 'Loan Closed (Payroll Repaid)' : 'Payroll Salary Deduction',
            performedBy: params.recordedBy || 'Payroll Engine',
            performedByRole: 'System',
            timestamp: nowTimestamp(),
            previousValue: `Outstanding: ₹${loan.outstandingBalance.toFixed(2)}`,
            newValue: `Outstanding: ₹${newBal.toFixed(2)} (Deducted ₹${applyAmt.toFixed(2)} in ${periodLabel} Batch)`,
          },
        });
        remainingCap = roundMoney(Math.max(0, remainingCap - applyAmt));
      }
    }

    return advanceSalaryRepository.addRepaymentsBatch(batchEntries, companyId);
  }
}

export const advanceSalaryService = new AdvanceSalaryService();
