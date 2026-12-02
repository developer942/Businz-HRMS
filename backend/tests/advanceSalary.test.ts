import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  advanceSalaryRepository,
  buildCalendarRepaymentSchedule,
  computeAdvanceSalarySummary,
  reconcileAdvanceRecord,
} from '../src/repositories/advanceSalaryRepository.js';
import {
  AdvanceActorContext,
  AdvanceSalaryError,
  advanceSalaryService,
} from '../src/services/advanceSalaryService.js';
import { advanceSalaryController } from '../src/controllers/advanceSalaryController.js';
import { employeeRepository } from '../src/repositories/employeeRepository.js';
import {
  AdvanceAuditLogEntry,
  AdvanceDisbursementDetails,
  AdvanceManualRepayment,
  AdvanceSalaryRecord,
} from '../src/types/advanceSalary.js';

/**
 * In-memory relational store mirroring PostgreSQL tables:
 *  - advance_salary_requests (scoped by company_id)
 *  - advance_salary_disbursements (unique advance_id)
 *  - advance_salary_repayments (unique PAYROLL (advance_id, payroll_period) + idempotency_key)
 *  - advance_salary_audit_logs
 */
class InMemoryAdvanceStore {
  requests = new Map<string, AdvanceSalaryRecord>();
  disbursements = new Map<string, AdvanceDisbursementDetails & { advanceId: string; disbursedAmount: number; idempotencyKey?: string }>();
  repayments = new Map<string, (AdvanceManualRepayment & { idempotencyKey?: string })[]>();
  auditLogs = new Map<string, AdvanceAuditLogEntry[]>();

  reset() {
    this.requests.clear();
    this.disbursements.clear();
    this.repayments.clear();
    this.auditLogs.clear();
  }

  hydrate(id: string): AdvanceSalaryRecord | null {
    const base = this.requests.get(id);
    if (!base) return null;
    const disb = this.disbursements.get(id);
    const reps = (this.repayments.get(id) || []).map((r) => ({ ...r }));
    const logs = (this.auditLogs.get(id) || []).map((l) => ({ ...l }));
    return reconcileAdvanceRecord({
      ...base,
      disbursementDetails: disb ? { ...disb } : undefined,
      disbursedAmount: disb ? disb.disbursedAmount : base.disbursedAmount,
      repayments: reps,
      auditLogs: logs,
    });
  }
}

const store = new InMemoryAdvanceStore();

const CEO_COMPANY_A: AdvanceActorContext = {
  id: 'usr-ceo-a',
  employeeId: 'VRM-001',
  name: 'Velmurugan M',
  email: 'ceo@vrmstructures.in',
  role: 'CEO',
  department: 'Management',
  designation: 'CEO',
  companyId: 'company-a',
};

const HR_COMPANY_A: AdvanceActorContext = {
  id: 'usr-hr-a',
  employeeId: 'VRM-010',
  name: 'Pavithra Ravi',
  email: 'hr@vrmstructures.in',
  role: 'HR Manager',
  department: 'HR',
  designation: 'HR Manager',
  companyId: 'company-a',
};

const ACCOUNTS_COMPANY_A: AdvanceActorContext = {
  id: 'usr-acc-a',
  employeeId: 'VRM-004',
  name: 'Parasakthi M',
  email: 'accounts@vrmstructures.in',
  role: 'Finance Manager',
  department: 'Accounts',
  designation: 'Accountant',
  companyId: 'company-a',
};

const EMP_AHILESH_A: AdvanceActorContext = {
  id: 'usr-emp-027',
  employeeId: 'VRM-027',
  name: 'Ahilesh K',
  email: 'ahilesh@vrmstructures.in',
  role: 'Employee',
  department: 'DEVELOPER',
  designation: 'JUNIOR',
  companyId: 'company-a',
};

const EMP_VIJAY_A: AdvanceActorContext = {
  id: 'usr-emp-043',
  employeeId: 'VRM-043',
  name: 'Vijay E',
  email: 'vijay@vrmstructures.in',
  role: 'Employee',
  department: 'Production',
  designation: 'Operator',
  companyId: 'company-a',
};

const CEO_COMPANY_B: AdvanceActorContext = {
  id: 'usr-ceo-b',
  employeeId: 'COMPB-CEO',
  name: 'Company B Director',
  email: 'ceo@companyb.in',
  role: 'CEO',
  department: 'Management',
  designation: 'CEO',
  companyId: 'company-b',
};

const EMP_COMPANY_B: AdvanceActorContext = {
  id: 'usr-emp-b01',
  employeeId: 'COMPB-001',
  name: 'Ramesh S',
  email: 'ramesh@companyb.in',
  role: 'Employee',
  department: 'Sales',
  designation: 'Executive',
  companyId: 'company-b',
};

const mockRes = () => {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
};

describe('BUSINZ HRMS — Advance Salary End-to-End Suite (15 Required Scenarios)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    store.reset();

    vi.spyOn(advanceSalaryRepository, 'getActivePolicy').mockResolvedValue({
      id: 'POL-LOAN-001',
      policyName: 'Advance Salary',
      approvalBy: 'HR_OR_CEO',
      repaymentType: 'MONTHLY_EMI',
      minRepaymentMonths: 1,
      maxRepaymentMonths: 6,
      deductionStart: 'NEXT_MONTH',
      maxSalaryPercent: 100,
      minLoanAmount: 1000,
      maxLoanAmount: 500000,
      allowPreviousPending: true,
    });

    vi.spyOn(advanceSalaryRepository, 'listAll').mockImplementation(async (companyId: string) => {
      const out: AdvanceSalaryRecord[] = [];
      for (const id of store.requests.keys()) {
        const rec = store.hydrate(id);
        if (rec && rec.companyId === companyId) out.push(rec);
      }
      return out.sort((a, b) => b.requestedDate.localeCompare(a.requestedDate));
    });

    vi.spyOn(advanceSalaryRepository, 'findById').mockImplementation(async (id: string, companyId?: string) => {
      const rec = store.hydrate(id);
      if (!rec) return null;
      if (companyId && rec.companyId !== companyId) return null;
      return rec;
    });

    vi.spyOn(advanceSalaryRepository, 'findByIdempotencyKey').mockImplementation(
      async (companyId: string, key: string) => {
        for (const id of store.requests.keys()) {
          const rec = store.hydrate(id);
          if (rec && rec.companyId === companyId && rec.idempotencyKey === key) return rec;
        }
        return null;
      }
    );

    vi.spyOn(advanceSalaryRepository, 'create').mockImplementation(
      async (record: AdvanceSalaryRecord) => {
        const reconciled = reconcileAdvanceRecord(record);
        store.requests.set(reconciled.id, reconciled);
        store.repayments.set(reconciled.id, []);
        store.auditLogs.set(reconciled.id, [...(reconciled.auditLogs || [])]);
        return store.hydrate(reconciled.id)!;
      }
    );

    vi.spyOn(advanceSalaryRepository, 'updateReview').mockImplementation(
      async (record: AdvanceSalaryRecord, auditLog: AdvanceAuditLogEntry) => {
        const reconciled = reconcileAdvanceRecord(record);
        store.requests.set(reconciled.id, reconciled);
        if (auditLog) {
          const logs = store.auditLogs.get(reconciled.id) || [];
          logs.push(auditLog);
          store.auditLogs.set(reconciled.id, logs);
        }
        return store.hydrate(reconciled.id)!;
      }
    );

    vi.spyOn(advanceSalaryRepository, 'recordDisbursement').mockImplementation(
      async (record, disb, auditLog) => {
        if (!store.disbursements.has(record.id)) {
          store.disbursements.set(record.id, {
            advanceId: record.id,
            disbursedAt: disb.disbursedDate,
            disbursedAmount: disb.disbursedAmount,
            paymentMode: disb.paymentMode,
            transactionRef: disb.transactionRef,
            paymentProofUrl: disb.paymentProofUrl,
            notes: disb.notes,
            disbursedBy: disb.disbursedBy,
            idempotencyKey: disb.idempotencyKey,
          });
          store.requests.set(record.id, reconcileAdvanceRecord(record));
          if (auditLog) {
            const logs = store.auditLogs.get(record.id) || [];
            logs.push(auditLog);
            store.auditLogs.set(record.id, logs);
          }
        }
        return store.hydrate(record.id)!;
      }
    );

    vi.spyOn(advanceSalaryRepository, 'addRepayment').mockImplementation(
      async (record, rep, auditLog) => {
        const list = store.repayments.get(record.id) || [];
        const dupPayroll =
          rep.repaymentType === 'PAYROLL' &&
          rep.payrollPeriod &&
          list.some((x) => x.repaymentType === 'PAYROLL' && x.payrollPeriod === rep.payrollPeriod);
        const dupIdemp =
          rep.idempotencyKey && list.some((x) => x.idempotencyKey === rep.idempotencyKey);
        if (dupPayroll || dupIdemp) {
          return { record: store.hydrate(record.id)!, alreadyRecorded: true };
        }
        list.push(rep);
        store.repayments.set(record.id, list);
        if (auditLog) {
          const logs = store.auditLogs.get(record.id) || [];
          logs.push(auditLog);
          store.auditLogs.set(record.id, logs);
        }
        const hydrated = store.hydrate(record.id)!;
        store.requests.set(record.id, hydrated);
        return { record: hydrated, alreadyRecorded: false };
      }
    );

    vi.spyOn(employeeRepository, 'getEmployeeById').mockImplementation(async (lookup: string) => {
      const directory: Record<string, any> = {
        'VRM-027': { id: 'usr-emp-027', employeeId: 'VRM-027', firstName: 'Ahilesh', lastName: 'K', department: 'DEVELOPER', designation: 'JUNIOR', basicSalary: 18000, companyId: 'company-a' },
        'VRM-043': { id: 'usr-emp-043', employeeId: 'VRM-043', firstName: 'Vijay', lastName: 'E', department: 'Production', designation: 'Operator', basicSalary: 20000, companyId: 'company-a' },
        'VRM-010': { id: 'usr-hr-a', employeeId: 'VRM-010', firstName: 'Pavithra', lastName: 'Ravi', department: 'HR', designation: 'HR Manager', basicSalary: 35000, companyId: 'company-a' },
        'VRM-004': { id: 'usr-acc-a', employeeId: 'VRM-004', firstName: 'Parasakthi', lastName: 'M', department: 'Accounts', designation: 'Accountant', basicSalary: 25000, companyId: 'company-a' },
        'COMPB-001': { id: 'usr-emp-b01', employeeId: 'COMPB-001', firstName: 'Ramesh', lastName: 'S', department: 'Sales', designation: 'Executive', basicSalary: 24000, companyId: 'company-b' },
      };
      return directory[lookup] || null;
    });
  });

  it('1-2. Returns existing advance requests with consistent Web & Mobile API shape (records, summary, pagination, policy)', async () => {
    await advanceSalaryService.submitRequest(EMP_AHILESH_A, {
      requestedAmount: 10000,
      installmentMonths: 5,
      deductionStartMonth: 'Dec 2026',
      purpose: 'Medical Emergency',
      idempotencyKey: 'REQ-1',
    });

    const req: any = { user: CEO_COMPANY_A, query: {}, headers: {} };
    const res = mockRes();
    await advanceSalaryController.list(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data.records)).toBe(true);
    expect(res.body.data.records).toHaveLength(1);
    expect(res.body.data.records[0].employeeId).toBe('VRM-027');
    expect(res.body.data.summary).toEqual({
      totalRecords: 1,
      pendingReviewsCount: 1,
      approvedPendingDisbursementCount: 0,
      activeLoanAccountsCount: 0,
      closedCount: 0,
      rejectedCount: 0,
      totalOutstandingBalance: 0,
      monthlyPayrollDeductionRun: 0,
    });
    expect(res.body.data.pagination).toEqual({ page: 1, pageSize: 100, total: 1, totalPages: 1 });
    expect(res.body.data.policy.id).toBe('POL-LOAN-001');
  });

  it('3. Strictly enforces company-level isolation (company-a cannot view or mutate company-b records)', async () => {
    const compA = await advanceSalaryService.submitRequest(EMP_AHILESH_A, {
      requestedAmount: 6000,
      installmentMonths: 2,
      deductionStartMonth: 'Dec 2026',
      purpose: 'Company A Request',
    });
    const compB = await advanceSalaryService.submitRequest(EMP_COMPANY_B, {
      requestedAmount: 8000,
      installmentMonths: 2,
      deductionStartMonth: 'Dec 2026',
      purpose: 'Company B Request',
    });

    const listA = await advanceSalaryService.list(CEO_COMPANY_A);
    const listB = await advanceSalaryService.list(CEO_COMPANY_B);

    expect(listA.records.map((r) => r.id)).toEqual([compA.record.id]);
    expect(listB.records.map((r) => r.id)).toEqual([compB.record.id]);

    await expect(advanceSalaryService.getById(CEO_COMPANY_A, compB.record.id)).rejects.toThrow(AdvanceSalaryError);
    await expect(
      advanceSalaryService.reviewRequest(CEO_COMPANY_A, compB.record.id, { action: 'Approve' })
    ).rejects.toThrow(AdvanceSalaryError);
  });

  it('4. Enforces strict RBAC: employee sees own only; HR cannot approve HR staff or disburse; Accounts cannot approve', async () => {
    const ahileshReq = await advanceSalaryService.submitRequest(EMP_AHILESH_A, {
      requestedAmount: 9000,
      installmentMonths: 3,
      deductionStartMonth: 'Dec 2026',
      purpose: 'Ahilesh Request',
    });
    const vijayReq = await advanceSalaryService.submitRequest(EMP_VIJAY_A, {
      requestedAmount: 5000,
      installmentMonths: 1,
      deductionStartMonth: 'Dec 2026',
      purpose: 'Vijay Request',
    });
    const hrReq = await advanceSalaryService.submitRequest(HR_COMPANY_A, {
      requestedAmount: 10000,
      installmentMonths: 2,
      deductionStartMonth: 'Dec 2026',
      purpose: 'HR Personal Advance',
    });

    // Regular employee sees ONLY own record
    const ahileshList = await advanceSalaryService.list(EMP_AHILESH_A);
    expect(ahileshList.records.map((r) => r.id)).toEqual([ahileshReq.record.id]);

    // Regular employee receives 403 trying to view colleague's advance
    await expect(advanceSalaryService.getById(EMP_AHILESH_A, vijayReq.record.id)).rejects.toMatchObject({
      statusCode: 403,
    });

    // Regular employee & Accounts CANNOT approve
    await expect(
      advanceSalaryService.reviewRequest(EMP_AHILESH_A, ahileshReq.record.id, { action: 'Approve' })
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      advanceSalaryService.reviewRequest(ACCOUNTS_COMPANY_A, ahileshReq.record.id, { action: 'Approve' })
    ).rejects.toMatchObject({ statusCode: 403 });

    // HR CANNOT approve HR staff advance (CEO only)
    await expect(
      advanceSalaryService.reviewRequest(HR_COMPANY_A, hrReq.record.id, { action: 'Approve' })
    ).rejects.toMatchObject({ statusCode: 403 });

    // HR CAN approve non-HR employee advance, and CEO CAN approve HR staff advance
    const approvedAhilesh = await advanceSalaryService.reviewRequest(HR_COMPANY_A, ahileshReq.record.id, {
      action: 'Approve',
      approvedAmount: 9000,
      approvedMonths: 3,
      deductionStartMonth: 'Dec 2026',
    });
    expect(approvedAhilesh.record.status).toBe('Approved');

    const approvedHr = await advanceSalaryService.reviewRequest(CEO_COMPANY_A, hrReq.record.id, {
      action: 'Approve',
      approvedAmount: 10000,
      approvedMonths: 2,
      deductionStartMonth: 'Dec 2026',
    });
    expect(approvedHr.record.status).toBe('Approved');

    // HR & CEO CANNOT disburse (Accounts team strictly disburses)
    await expect(
      advanceSalaryService.disburseRequest(HR_COMPANY_A, ahileshReq.record.id, {
        disbursedDate: '2026-11-28',
        disbursedAmount: 9000,
        paymentMode: 'NEFT',
        transactionRef: 'NEFT-FORBIDDEN',
      })
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('5-8. Pending & Approved undisbursed NEVER enter Active/Outstanding/Monthly Run or Payroll; Disbursement activates accurately', async () => {
    // 1. Pending request
    const pend = await advanceSalaryService.submitRequest(EMP_VIJAY_A, {
      requestedAmount: 5000,
      installmentMonths: 2,
      deductionStartMonth: 'Nov 2026',
      purpose: 'Pending Case',
    });

    // 2. Approved (undisbursed) request
    const appr = await advanceSalaryService.submitRequest(EMP_AHILESH_A, {
      requestedAmount: 12000,
      installmentMonths: 4,
      deductionStartMonth: 'Nov 2026',
      purpose: 'Approved Undisbursed Case',
    });
    const approvedRes = await advanceSalaryService.reviewRequest(CEO_COMPANY_A, appr.record.id, {
      action: 'Approve',
      approvedAmount: 12000,
      approvedMonths: 4,
      deductionStartMonth: 'Nov 2026',
    });

    // Critical invariant: Approved undisbursed MUST have 0 outstanding & 0 disbursed!
    expect(approvedRes.record.status).toBe('Approved');
    expect(approvedRes.record.disbursedAmount).toBe(0);
    expect(approvedRes.record.outstandingBalance).toBe(0);

    // Dashboard KPIs before disbursement
    const beforeDisb = await advanceSalaryService.list(CEO_COMPANY_A);
    expect(beforeDisb.summary.pendingReviewsCount).toBe(1);
    expect(beforeDisb.summary.approvedPendingDisbursementCount).toBe(1);
    expect(beforeDisb.summary.activeLoanAccountsCount).toBe(0);
    expect(beforeDisb.summary.totalOutstandingBalance).toBe(0);
    expect(beforeDisb.summary.monthlyPayrollDeductionRun).toBe(0);

    // Payroll scheduled recovery MUST be 0 before Accounts disburses!
    const recoveryBeforeDisb = await advanceSalaryService.getScheduledPayrollRecoveryForEmployee({
      employeeId: 'VRM-027',
      companyId: 'company-a',
      month: 11,
      year: 2026,
    });
    expect(recoveryBeforeDisb.totalRecovery).toBe(0);
    expect(recoveryBeforeDisb.items).toHaveLength(0);

    // Accounts disburses the Approved request
    const disbRes = await advanceSalaryService.disburseRequest(ACCOUNTS_COMPANY_A, appr.record.id, {
      disbursedDate: '2026-11-10',
      disbursedAmount: 12000,
      paymentMode: 'NEFT',
      transactionRef: 'NEFT-20261110-001',
    });
    expect(disbRes.alreadyDisbursed).toBe(false);
    expect(disbRes.record.status).toBe('Active');
    expect(disbRes.record.disbursedAmount).toBe(12000);
    expect(disbRes.record.outstandingBalance).toBe(12000);
    expect(disbRes.record.monthlyDeduction).toBe(3000);
    // Calendar months must be clean ('Nov 2026', 'Dec 2026', 'Jan 2027', 'Feb 2027') — NEVER '+1'
    expect(disbRes.record.repaymentSchedule.map((s) => s.periodMonth)).toEqual([
      'Nov 2026',
      'Dec 2026',
      'Jan 2027',
      'Feb 2027',
    ]);

    // Dashboard KPIs after disbursement
    const afterDisb = await advanceSalaryService.list(CEO_COMPANY_A);
    expect(afterDisb.summary.pendingReviewsCount).toBe(1);
    expect(afterDisb.summary.approvedPendingDisbursementCount).toBe(0);
    expect(afterDisb.summary.activeLoanAccountsCount).toBe(1);
    expect(afterDisb.summary.totalOutstandingBalance).toBe(12000);
    expect(afterDisb.summary.monthlyPayrollDeductionRun).toBe(3000);

    // Pending Vijay record still untouched
    expect((await advanceSalaryService.getById(CEO_COMPANY_A, pend.record.id)).outstandingBalance).toBe(0);
  });

  it('9-10. Payroll recovery deducts accurately, prevents duplicate same-month deductions, respects start month, and auto-closes at 0', async () => {
    // Disbursed 2-month advance starting Dec 2026 (₹6,000 -> ₹3,000/mo)
    const req = await advanceSalaryService.submitRequest(EMP_AHILESH_A, {
      requestedAmount: 6000,
      installmentMonths: 2,
      deductionStartMonth: 'Dec 2026',
      purpose: 'Two-Month Advance',
    });
    await advanceSalaryService.reviewRequest(CEO_COMPANY_A, req.record.id, {
      action: 'Approve',
      approvedAmount: 6000,
      approvedMonths: 2,
      deductionStartMonth: 'Dec 2026',
    });
    await advanceSalaryService.disburseRequest(ACCOUNTS_COMPANY_A, req.record.id, {
      disbursedDate: '2026-11-20',
      disbursedAmount: 6000,
      paymentMode: 'IMPS',
      transactionRef: 'IMPS-6000',
    });

    // Nov 2026 payroll (BEFORE deductionStartMonth = Dec 2026) -> MUST deduct ₹0!
    const novRecovery = await advanceSalaryService.getScheduledPayrollRecoveryForEmployee({
      employeeId: 'VRM-027',
      companyId: 'company-a',
      month: 11,
      year: 2026,
    });
    expect(novRecovery.totalRecovery).toBe(0);

    // Dec 2026 payroll -> ₹3,000 scheduled & applied
    const decScheduled = await advanceSalaryService.getScheduledPayrollRecoveryForEmployee({
      employeeId: 'VRM-027',
      companyId: 'company-a',
      month: 12,
      year: 2026,
    });
    expect(decScheduled.advanceRecovery).toBe(3000);
    expect(decScheduled.totalRecovery).toBe(3000);

    const decApply1 = await advanceSalaryService.applyPayrollRecoveryForEmployee({
      employeeId: 'VRM-027',
      companyId: 'company-a',
      month: 12,
      year: 2026,
      payrollBatchId: 'PAY-2026-12',
    });
    expect(decApply1.totalApplied).toBe(3000);

    // Re-running Dec 2026 payroll MUST NOT create a duplicate deduction!
    const decScheduledAgain = await advanceSalaryService.getScheduledPayrollRecoveryForEmployee({
      employeeId: 'VRM-027',
      companyId: 'company-a',
      month: 12,
      year: 2026,
    });
    expect(decScheduledAgain.totalRecovery).toBe(0);

    const afterDec = await advanceSalaryService.getById(CEO_COMPANY_A, req.record.id);
    expect(afterDec.repaidAmount).toBe(3000);
    expect(afterDec.outstandingBalance).toBe(3000);
    expect(afterDec.status).toBe('Active');

    // Manual partial repayment of ₹1,000 reduces balance to ₹2,000 without wiping all installments
    const afterManual = await advanceSalaryService.recordManualRepayment(ACCOUNTS_COMPANY_A, req.record.id, {
      amount: 1000,
      repaymentDate: '2026-12-20',
      paymentMode: 'UPI',
      referenceNumber: 'UPI-PARTIAL-1000',
    });
    expect(afterManual.record.repaidAmount).toBe(4000);
    expect(afterManual.record.outstandingBalance).toBe(2000);
    expect(afterManual.record.status).toBe('Active');

    // Jan 2027 payroll deducts ONLY remaining ₹2,000 (not full ₹3,000 EMI) and auto-closes loan!
    const janApply = await advanceSalaryService.applyPayrollRecoveryForEmployee({
      employeeId: 'VRM-027',
      companyId: 'company-a',
      month: 1,
      year: 2027,
      payrollBatchId: 'PAY-2027-01',
    });
    expect(janApply.totalApplied).toBe(2000);

    const closedRec = await advanceSalaryService.getById(CEO_COMPANY_A, req.record.id);
    expect(closedRec.status).toBe('Closed');
    expect(closedRec.repaidAmount).toBe(6000);
    expect(closedRec.outstandingBalance).toBe(0);

    const summaryAfterClose = (await advanceSalaryService.list(CEO_COMPANY_A)).summary;
    expect(summaryAfterClose.activeLoanAccountsCount).toBe(0);
    expect(summaryAfterClose.closedCount).toBe(1);
    expect(summaryAfterClose.totalOutstandingBalance).toBe(0);
    expect(summaryAfterClose.monthlyPayrollDeductionRun).toBe(0);
  });

  it('11-12. Filters (search, status, department, requestType) & full idempotency on submit/approve/disburse/repay', async () => {
    // Idempotent submit with same idempotencyKey returns existing record without duplicating
    const s1 = await advanceSalaryService.submitRequest(EMP_AHILESH_A, {
      requestedAmount: 8000,
      installmentMonths: 2,
      requestType: 'Employee Loan',
      deductionStartMonth: 'Dec 2026',
      purpose: 'Vehicle Maintenance',
      idempotencyKey: 'IDEMP-SUBMIT-001',
    });
    const s2 = await advanceSalaryService.submitRequest(EMP_AHILESH_A, {
      requestedAmount: 8000,
      installmentMonths: 2,
      requestType: 'Employee Loan',
      deductionStartMonth: 'Dec 2026',
      purpose: 'Vehicle Maintenance',
      idempotencyKey: 'IDEMP-SUBMIT-001',
    });
    expect(s1.alreadyExists).toBe(false);
    expect(s2.alreadyExists).toBe(true);
    expect(s2.record.id).toBe(s1.record.id);

    await advanceSalaryService.submitRequest(EMP_VIJAY_A, {
      requestedAmount: 4000,
      installmentMonths: 1,
      requestType: 'Advance Salary',
      deductionStartMonth: 'Dec 2026',
      purpose: 'Festival Expenses',
    });

    // Filter checks
    const byDept = await advanceSalaryService.list(CEO_COMPANY_A, { department: 'developer' });
    expect(byDept.records).toHaveLength(1);
    expect(byDept.records[0].employeeId).toBe('VRM-027');

    const byType = await advanceSalaryService.list(CEO_COMPANY_A, { requestType: 'Employee Loan' });
    expect(byType.records).toHaveLength(1);

    const bySearch = await advanceSalaryService.list(CEO_COMPANY_A, { search: 'Festival' });
    expect(bySearch.records).toHaveLength(1);
    expect(bySearch.records[0].employeeId).toBe('VRM-043');

    // Idempotent approve & idempotent disburse
    const a1 = await advanceSalaryService.reviewRequest(CEO_COMPANY_A, s1.record.id, { action: 'Approve' });
    const a2 = await advanceSalaryService.reviewRequest(CEO_COMPANY_A, s1.record.id, { action: 'Approve' });
    expect(a1.record.status).toBe('Approved');
    expect(a2.record.status).toBe('Approved');
    expect(a2.alreadyProcessed).toBe(true);

    const d1 = await advanceSalaryService.disburseRequest(ACCOUNTS_COMPANY_A, s1.record.id, {
      disbursedDate: '2026-11-29',
      disbursedAmount: 8000,
      paymentMode: 'NEFT',
      transactionRef: 'NEFT-IDEMP-01',
      idempotencyKey: 'DISB-KEY-01',
    });
    const d2 = await advanceSalaryService.disburseRequest(ACCOUNTS_COMPANY_A, s1.record.id, {
      disbursedDate: '2026-11-29',
      disbursedAmount: 8000,
      paymentMode: 'NEFT',
      transactionRef: 'NEFT-IDEMP-01',
      idempotencyKey: 'DISB-KEY-01',
    });
    expect(d1.alreadyDisbursed).toBe(false);
    expect(d2.alreadyDisbursed).toBe(true);
    expect(d2.record.outstandingBalance).toBe(8000);

    // Idempotent manual repayment
    const r1 = await advanceSalaryService.recordManualRepayment(ACCOUNTS_COMPANY_A, s1.record.id, {
      amount: 2000,
      repaymentDate: '2026-12-01',
      paymentMode: 'UPI',
      referenceNumber: 'UPI-DUP-01',
      idempotencyKey: 'REP-KEY-01',
    });
    const r2 = await advanceSalaryService.recordManualRepayment(ACCOUNTS_COMPANY_A, s1.record.id, {
      amount: 2000,
      repaymentDate: '2026-12-01',
      paymentMode: 'UPI',
      referenceNumber: 'UPI-DUP-01',
      idempotencyKey: 'REP-KEY-01',
    });
    expect(r1.alreadyRecorded).toBe(false);
    expect(r2.alreadyRecorded).toBe(true);
    expect(r2.record.outstandingBalance).toBe(6000);
  });

  it('13. Pure helpers: buildCalendarRepaymentSchedule crosses year boundary cleanly and computeAdvanceSalarySummary excludes undisbursed', () => {
    const sched = buildCalendarRepaymentSchedule({
      principal: 10000,
      months: 3,
      startMonth: 'Nov 2026',
    });
    expect(sched.map((s) => s.periodMonth)).toEqual(['Nov 2026', 'Dec 2026', 'Jan 2027']);
    expect(sched.reduce((sum, s) => sum + s.scheduledAmount, 0)).toBe(10000);

    const summary = computeAdvanceSalarySummary([
      reconcileAdvanceRecord({ id: '1', status: 'Pending', requestedAmount: 5000, outstandingBalance: 5000 }),
      reconcileAdvanceRecord({ id: '2', status: 'Under Review', requestedAmount: 4000, outstandingBalance: 4000 }),
      reconcileAdvanceRecord({ id: '3', status: 'Approved', requestedAmount: 8000, approvedAmount: 8000, outstandingBalance: 8000 }),
      reconcileAdvanceRecord({ id: '4', status: 'Active', requestedAmount: 10000, approvedAmount: 10000, disbursedAmount: 10000, monthlyDeduction: 2500 }),
      reconcileAdvanceRecord({ id: '5', status: 'Closed', requestedAmount: 6000, approvedAmount: 6000, disbursedAmount: 6000 }),
    ]);

    expect(summary.totalRecords).toBe(5);
    expect(summary.pendingReviewsCount).toBe(2);
    expect(summary.approvedPendingDisbursementCount).toBe(1);
    expect(summary.activeLoanAccountsCount).toBe(1);
    expect(summary.closedCount).toBe(1);
    expect(summary.totalOutstandingBalance).toBe(10000);
    expect(summary.monthlyPayrollDeductionRun).toBe(2500);
  });
});
