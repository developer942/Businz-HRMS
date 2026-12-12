import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeTripFinancials,
  resolvePostVerificationTransition,
} from '../src/services/fieldAllowanceCalculations.js';
import {
  fieldAllowanceCompleteWithoutClaimSchema,
  fieldAllowanceDailyReportSchema,
  fieldAllowanceDecisionSchema,
  fieldAllowanceDistributionSchema,
  fieldAllowanceRequestSchema,
} from '../src/validators/fieldAllowanceValidators.js';

/**
 * Stateful in-memory PostgreSQL harness for FieldAllowanceRepository & FieldAllowanceService
 * so ALL 12 Finance and Claims end-to-end test cases execute real repository state machine logic,
 * balance formulas, idempotency protection, partial settlements, and RBAC rules!
 */
interface InMemoryDb {
  requests: Map<string, any>;
  approvals: any[];
  distributions: any[];
  dailyReports: any[];
  auditLogs: any[];
  employeeRoles: Map<string, { role: string; department: string; designation: string }>;
}

const db: InMemoryDb = vi.hoisted(() => ({
  requests: new Map<string, any>(),
  approvals: [],
  distributions: [],
  dailyReports: [],
  auditLogs: [],
  employeeRoles: new Map(),
}));

const computeRowProjection = (r: any) => {
  const dists = db.distributions.filter((d) => d.request_id === r.id && (d.status || 'CONFIRMED') === 'CONFIRMED');
  const allocated = dists
    .filter((d) => (d.transaction_type || 'ADVANCE_DISTRIBUTION') === 'ADVANCE_DISTRIBUTION')
    .reduce((s, d) => s + Number(d.distributed_amount), 0);
  const reimbursed = dists
    .filter((d) => d.transaction_type === 'REIMBURSEMENT_PAYMENT')
    .reduce((s, d) => s + Number(d.distributed_amount), 0);
  const confirmedReturned = dists
    .filter((d) => d.transaction_type === 'BALANCE_RETURN_RECEIPT')
    .reduce((s, d) => s + Number(d.distributed_amount), 0);
  const reports = db.dailyReports.filter((e) => e.request_id === r.id);
  const totalSpent = reports.reduce((s, e) => s + Number(e.amount), 0);
  const latestApproval = [...db.approvals]
    .filter((a) => a.request_id === r.id)
    .sort((a, b) => String(b.decided_at).localeCompare(String(a.decided_at)))[0];

  return {
    ...r,
    allocated_amount: allocated,
    reimbursed_amount: reimbursed,
    confirmed_returned_amount: confirmedReturned,
    total_spent: totalSpent,
    decision_remarks: latestApproval?.remarks || null,
    decided_by_name: latestApproval?.approver_name || null,
    decided_at: latestApproval?.decided_at || null,
    daily_reports: reports,
  };
};

const executeSql = vi.hoisted(() => async (sql: string, params: any[] = []) => {
  const normalized = sql.replace(/\s+/g, ' ').trim();

  // Schema self-healer DDL / migration queries
  if (
    normalized.startsWith('ALTER TABLE') ||
    normalized.startsWith('CREATE TABLE') ||
    normalized.startsWith('CREATE UNIQUE INDEX') ||
    normalized.includes('AND r.closed_without_claim_at IS NULL')
  ) {
    return { rows: [], rowCount: 0 };
  }

  // Employee role lookup
  if (normalized.includes('FROM public.employees')) {
    const emp = db.employeeRoles.get(String(params[0]));
    return { rows: emp ? [emp] : [], rowCount: emp ? 1 : 0 };
  }

  // Idempotency lookup on request creation
  if (normalized.includes('SELECT id FROM public.field_allowance_requests WHERE company_id = $1 AND employee_id = $2 AND idempotency_key = $3')) {
    const found = [...db.requests.values()].find(
      (r) => r.company_id === params[0] && r.employee_id === params[1] && r.idempotency_key === params[2]
    );
    return { rows: found ? [{ id: found.id }] : [], rowCount: found ? 1 : 0 };
  }

  // INSERT request
  if (normalized.startsWith('INSERT INTO public.field_allowance_requests')) {
    const now = new Date().toISOString();
    const row = {
      id: params[0],
      company_id: params[1],
      trip_code: params[2],
      employee_id: params[3],
      employee_name: params[4],
      requester_role: params[5],
      department_id: params[6],
      department_name: params[7],
      purpose: params[8],
      customer_site_name: params[9],
      destination: params[10],
      start_date: params[11],
      end_date: params[12],
      travel_mode: params[13],
      description: params[14],
      advance_required: params[15],
      requested_amount: Number(params[16] || 0),
      approved_amount: 0,
      approved_expense_amount: 0,
      returned_amount: 0,
      balance_return_status: 'NONE',
      status: params[17],
      trip_status: params[18],
      advance_approval_status: params[19],
      advance_distribution_status: params[20],
      expense_claim_status: params[21],
      settlement_status: params[22],
      idempotency_key: params[23] || null,
      completed_at: params[24] || null,
      created_at: now,
      updated_at: now,
    };
    db.requests.set(row.id, row);
    return { rows: [row], rowCount: 1 };
  }

  // SELECT request by id (with or without FOR UPDATE)
  if (normalized.includes('FROM public.field_allowance_requests r') && normalized.includes('r.id=$2')) {
    const row = db.requests.get(String(params[1]));
    if (!row || row.company_id !== params[0]) return { rows: [], rowCount: 0 };
    return { rows: [computeRowProjection(row)], rowCount: 1 };
  }

  // SELECT list requests
  if (normalized.includes('FROM public.field_allowance_requests r') && normalized.includes('ORDER BY r.created_at DESC')) {
    const companyId = params[0];
    let rows = [...db.requests.values()].filter((r) => r.company_id === companyId);
    if (normalized.includes('r.employee_id = $2')) {
      rows = rows.filter((r) => r.employee_id === params[1]);
    }
    return { rows: rows.map(computeRowProjection), rowCount: rows.length };
  }

  // UPDATE draft/correction request
  if (normalized.startsWith('UPDATE public.field_allowance_requests SET purpose=$4')) {
    const row = db.requests.get(String(params[1]));
    if (!row || row.company_id !== params[0] || row.employee_id !== params[2]) return { rows: [], rowCount: 0 };
    Object.assign(row, {
      purpose: params[3],
      customer_site_name: params[4],
      destination: params[5],
      start_date: params[6],
      end_date: params[7],
      travel_mode: params[8],
      description: params[9],
      advance_required: params[10],
      requested_amount: Number(params[11]),
      status: params[12],
      trip_status: params[13],
      advance_approval_status: params[14],
      advance_distribution_status: params[15],
      expense_claim_status: params[16],
      settlement_status: params[17],
      updated_at: new Date().toISOString(),
    });
    return { rows: [{ id: row.id }], rowCount: 1 };
  }

  // UPDATE decision
  if (normalized.includes('SET status = $3, approved_amount = $4, approved_expense_amount = $5')) {
    const row = db.requests.get(String(params[1]));
    if (!row || row.company_id !== params[0]) return { rows: [], rowCount: 0 };
    Object.assign(row, {
      status: params[2],
      approved_amount: Number(params[3]),
      approved_expense_amount: Number(params[4]),
      trip_status: params[5],
      advance_approval_status: params[6],
      advance_distribution_status: params[7],
      expense_claim_status: params[8],
      settlement_status: params[9],
      settled_at: params[10] ? new Date().toISOString() : row.settled_at,
      updated_at: new Date().toISOString(),
    });
    return { rows: [{ id: row.id }], rowCount: 1 };
  }

  // UPDATE after advance distribution
  if (normalized.includes("SET status = 'AMOUNT_DISTRIBUTED'")) {
    const row = db.requests.get(String(params[0]));
    if (!row) return { rows: [], rowCount: 0 };
    Object.assign(row, {
      status: 'AMOUNT_DISTRIBUTED',
      trip_status: 'ACTIVE',
      advance_distribution_status: params[1],
      updated_at: new Date().toISOString(),
    });
    return { rows: [{ id: row.id }], rowCount: 1 };
  }

  // UPDATE after reimbursement payment
  if (normalized.includes('SET status = $2, settlement_status = $3, settled_at = CASE')) {
    const row = db.requests.get(String(params[0]));
    if (!row) return { rows: [], rowCount: 0 };
    Object.assign(row, {
      status: params[1],
      settlement_status: params[2],
      settled_at: params[3] ? new Date().toISOString() : row.settled_at,
      updated_at: new Date().toISOString(),
    });
    return { rows: [{ id: row.id }], rowCount: 1 };
  }

  // UPDATE after adding daily report
  if (normalized.includes("WHEN status IN ('AMOUNT_DISTRIBUTED','ACTIVE_VISIT','APPROVED') THEN 'IN_PROGRESS'")) {
    const row = db.requests.get(String(params[0]));
    if (row && ['AMOUNT_DISTRIBUTED', 'ACTIVE_VISIT', 'APPROVED'].includes(row.status)) {
      row.status = 'IN_PROGRESS';
      row.trip_status = 'ACTIVE';
    }
    return { rows: [], rowCount: 1 };
  }

  // UPDATE complete Workflow A (CLAIM_SUBMITTED)
  if (normalized.includes("SET status = 'CLAIM_SUBMITTED'")) {
    const row = db.requests.get(String(params[1]));
    if (!row) return { rows: [], rowCount: 0 };
    Object.assign(row, {
      status: 'CLAIM_SUBMITTED',
      trip_status: 'COMPLETED',
      expense_claim_status: 'SUBMITTED',
      settlement_status: 'PENDING_VERIFICATION',
      completed_at: new Date().toISOString(),
    });
    return { rows: [{ id: row.id }], rowCount: 1 };
  }

  // UPDATE complete Workflow B (PENDING_SETTLEMENT_VERIFICATION)
  if (normalized.includes("SET status = 'PENDING_SETTLEMENT_VERIFICATION'")) {
    const row = db.requests.get(String(params[1]));
    if (!row) return { rows: [], rowCount: 0 };
    Object.assign(row, {
      status: 'PENDING_SETTLEMENT_VERIFICATION',
      trip_status: 'COMPLETED',
      expense_claim_status: 'SUBMITTED',
      settlement_status: 'PENDING_VERIFICATION',
      completed_at: new Date().toISOString(),
    });
    return { rows: [{ id: row.id }], rowCount: 1 };
  }

  // UPDATE completeWithoutClaim
  if (normalized.includes("SET status = 'COMPLETED_NO_CLAIM'")) {
    const row = db.requests.get(String(params[1]));
    if (!row) return { rows: [], rowCount: 0 };
    Object.assign(row, {
      status: 'COMPLETED_NO_CLAIM',
      trip_status: 'COMPLETED_NO_CLAIM',
      expense_claim_status: 'NO_CLAIM',
      settlement_status: 'CLOSED_NO_CLAIM',
      completed_at: new Date().toISOString(),
      closed_without_claim_at: new Date().toISOString(),
      closed_without_claim_reason: params[2],
    });
    return { rows: [{ id: row.id }], rowCount: 1 };
  }

  // UPDATE cancel
  if (normalized.includes("SET status = 'CANCELLED'")) {
    const row = db.requests.get(String(params[1]));
    if (!row) return { rows: [], rowCount: 0 };
    Object.assign(row, {
      status: 'CANCELLED',
      trip_status: 'CANCELLED',
      settlement_status: 'NOT_APPLICABLE',
      cancelled_at: new Date().toISOString(),
      cancellation_reason: params[2],
    });
    return { rows: [{ id: row.id }], rowCount: 1 };
  }

  // UPDATE submitBalanceToAccounts
  if (normalized.includes("status = 'PENDING_RETURN', returned_amount = $3")) {
    const row = db.requests.get(String(params[1]));
    if (!row) return { rows: [], rowCount: 0 };
    Object.assign(row, {
      status: 'PENDING_RETURN',
      returned_amount: Number(params[2]),
      balance_return_status: 'SUBMITTED_TO_ACCOUNTS',
      balance_returned_at: new Date().toISOString(),
      balance_return_mode: params[3],
      balance_return_reference: params[4],
      balance_return_proof_path: params[5] || row.balance_return_proof_path,
      balance_return_remarks: params[6],
    });
    return { rows: [{ id: row.id }], rowCount: 1 };
  }

  // UPDATE confirmBalanceReceived
  if (normalized.includes('SET status = $3, settlement_status = $4, returned_amount = $5')) {
    const row = db.requests.get(String(params[1]));
    if (!row) return { rows: [], rowCount: 0 };
    Object.assign(row, {
      status: params[2],
      settlement_status: params[3],
      returned_amount: Number(params[4]),
      balance_return_status: params[5],
      balance_received_by: params[6],
      balance_received_by_name: params[7],
      balance_received_at: new Date().toISOString(),
      balance_return_mode: params[8],
      balance_return_reference: params[9] || row.balance_return_reference,
      balance_return_proof_path: params[10] || row.balance_return_proof_path,
      balance_return_remarks: params[11] || row.balance_return_remarks,
      settled_at: params[12] ? new Date().toISOString() : row.settled_at,
    });
    return { rows: [{ id: row.id }], rowCount: 1 };
  }

  // Idempotency lookup on distributions
  if (normalized.includes('FROM public.field_allowance_distributions WHERE request_id = $1 AND idempotency_key = $2')) {
    const found = db.distributions.find(
      (d) => d.request_id === params[0] && d.idempotency_key === params[1]
    );
    return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
  }

  // INSERT distribution / reimbursement / balance return receipt
  if (normalized.startsWith('INSERT INTO public.field_allowance_distributions')) {
    const txType = normalized.includes("'REIMBURSEMENT_PAYMENT'")
      ? 'REIMBURSEMENT_PAYMENT'
      : normalized.includes("'BALANCE_RETURN_RECEIPT'")
      ? 'BALANCE_RETURN_RECEIPT'
      : 'ADVANCE_DISTRIBUTION';
    const row = {
      id: `tx-${db.distributions.length + 1}`,
      request_id: params[0],
      distributed_by: params[1],
      distributor_name: params[2],
      transaction_type: txType,
      distributed_amount: Number(params[3]),
      distribution_date: params[4],
      payment_method: params[5],
      reference_number: params[6],
      payment_proof_path: params[7],
      idempotency_key: params[8],
      status: 'CONFIRMED',
      remarks: params[9],
      created_at: new Date().toISOString(),
    };
    db.distributions.push(row);
    return { rows: [row], rowCount: 1 };
  }

  // INSERT approval
  if (normalized.startsWith('INSERT INTO public.field_allowance_approvals')) {
    const row = {
      id: `app-${db.approvals.length + 1}`,
      request_id: params[0],
      approved_by: params[1],
      approver_name: params[2],
      approval_stage: params[3],
      decision: params[4],
      approved_amount: Number(params[5]),
      remarks: params[6],
      decided_at: new Date().toISOString(),
    };
    db.approvals.push(row);
    return { rows: [row], rowCount: 1 };
  }

  // INSERT daily report
  if (normalized.startsWith('INSERT INTO public.field_allowance_daily_reports')) {
    const now = new Date().toISOString();
    const row = {
      id: `00000000-0000-4000-8000-${String(db.dailyReports.length + 1).padStart(12, '0')}`,
      request_id: params[0],
      employee_id: params[1],
      expense_date: params[2],
      category: params[3],
      amount: Number(params[4]),
      description: params[5],
      attachment_path: params[6],
      approval_status: 'PENDING',
      approved_amount: null,
      reviewer_remarks: null,
      created_at: now,
      updated_at: now,
    };
    db.dailyReports.push(row);
    return { rows: [row], rowCount: 1 };
  }

  // UPDATE daily report (employee edit)
  if (normalized.startsWith('UPDATE public.field_allowance_daily_reports SET expense_date = $3')) {
    const rep = db.dailyReports.find((e) => e.id === params[0] && e.request_id === params[1]);
    if (!rep) return { rows: [], rowCount: 0 };
    Object.assign(rep, {
      expense_date: params[2],
      category: params[3],
      amount: Number(params[4]),
      description: params[5],
      attachment_path: params[6],
      approval_status: 'PENDING',
      reviewer_remarks: null,
      updated_at: new Date().toISOString(),
    });
    return { rows: [rep], rowCount: 1 };
  }

  // UPDATE daily report item-level approval
  if (normalized.startsWith('UPDATE public.field_allowance_daily_reports SET approval_status = $2, approved_amount = $3')) {
    const rep = db.dailyReports.find((e) => e.id === params[0] && e.request_id === params[6]);
    if (rep) {
      Object.assign(rep, {
        approval_status: params[1],
        approved_amount: Number(params[2]),
        reviewer_remarks: params[3],
        reviewed_by: params[4],
        reviewed_by_name: params[5],
        reviewed_at: new Date().toISOString(),
      });
    }
    return { rows: rep ? [rep] : [], rowCount: rep ? 1 : 0 };
  }

  if (normalized.startsWith("UPDATE public.field_allowance_daily_reports SET approval_status = 'APPROVED'")) {
    const rep = db.dailyReports.find((e) => e.id === params[0] && e.request_id === params[3]);
    if (rep) {
      Object.assign(rep, {
        approval_status: 'APPROVED',
        approved_amount: Number(rep.amount),
        reviewed_by: params[1],
        reviewed_by_name: params[2],
        reviewed_at: new Date().toISOString(),
      });
    }
    return { rows: rep ? [rep] : [], rowCount: rep ? 1 : 0 };
  }

  // DELETE daily report
  if (normalized.startsWith('DELETE FROM public.field_allowance_daily_reports')) {
    const idx = db.dailyReports.findIndex((e) => e.id === params[0] && e.request_id === params[1]);
    if (idx < 0) return { rows: [], rowCount: 0 };
    const [removed] = db.dailyReports.splice(idx, 1);
    return { rows: [removed], rowCount: 1 };
  }

  // INSERT audit log
  if (normalized.startsWith('INSERT INTO public.field_allowance_audit_logs')) {
    db.auditLogs.push({
      id: `audit-${db.auditLogs.length + 1}`,
      request_id: params[0],
      company_id: params[1],
      actor_id: params[2],
      actor_name: params[3],
      actor_role: params[4],
      action: params[5],
      previous_status: params[6],
      next_status: params[7],
      metadata: JSON.parse(params[8] || '{}'),
      created_at: new Date().toISOString(),
    });
    return { rows: [], rowCount: 1 };
  }

  // Detail sub-queries
  if (normalized.startsWith('SELECT * FROM public.field_allowance_approvals')) {
    return { rows: db.approvals.filter((a) => a.request_id === params[0]), rowCount: 0 };
  }
  if (normalized.startsWith('SELECT * FROM public.field_allowance_distributions WHERE request_id=$1')) {
    return { rows: db.distributions.filter((d) => d.request_id === params[0]), rowCount: 0 };
  }
  if (normalized.startsWith('SELECT * FROM public.field_allowance_daily_reports WHERE request_id=$1')) {
    return { rows: db.dailyReports.filter((e) => e.request_id === params[0]), rowCount: 0 };
  }
  if (normalized.startsWith('SELECT * FROM public.field_allowance_audit_logs')) {
    return { rows: db.auditLogs.filter((l) => l.request_id === params[0]), rowCount: 0 };
  }

  return { rows: [], rowCount: 0 };
});

vi.mock('../src/config/database.js', () => ({
  query: executeSql,
  withTransaction: async (work: (client: any) => Promise<any>) => work({ query: executeSql }),
}));

import { FieldAllowanceService } from '../src/services/fieldAllowanceService.js';

const PROOF_IMG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
const PROOF_PDF = 'data:application/pdf;base64,JVBERi0xLjQKMSAwIG9iago8PD4+CmVuZG9iag==';

const annamalaiyar = {
  id: 'user-26',
  employeeId: 'VRM-026',
  name: 'Annamalaiyar AR',
  email: 'annamalaiyar@businz.com',
  role: 'Employee',
  department: 'DEVELOPER',
  company_id: 'company-a',
};

const otherEmployee = {
  id: 'user-99',
  employeeId: 'VRM-099',
  name: 'Other Staff',
  email: 'other@businz.com',
  role: 'Employee',
  department: 'SALES',
  company_id: 'company-a',
};

const hrOne = {
  id: 'hr-1',
  employeeId: 'VRM-002',
  name: 'Pavithra R',
  email: 'hr1@businz.com',
  role: 'HR Manager',
  department: 'Operations', // Intentionally non-HR dept name to prove role/DB check works!
  company_id: 'company-a',
};

const hrTwo = {
  id: 'hr-2',
  employeeId: 'VRM-009',
  name: 'Second HR',
  email: 'hr2@businz.com',
  role: 'HR',
  department: 'Human Resources',
  company_id: 'company-a',
};

const ceo = {
  id: 'ceo-1',
  employeeId: 'VRM-001',
  name: 'Velmurugan M',
  email: 'ceo@businz.com',
  role: 'CEO',
  department: 'Executive',
  company_id: 'company-a',
};

const accounts = {
  id: 'acc-1',
  employeeId: 'VRM-003',
  name: 'Ajith R',
  email: 'accounts@businz.com',
  role: 'Employee',
  department: 'Accounts',
  designation: 'Accounts Executive',
  company_id: 'company-a',
};

describe('BUSINZ HRMS — Finance and Claims Complete Workflow (All 12 Test Cases)', () => {
  const service = new FieldAllowanceService();

  beforeEach(() => {
    db.requests.clear();
    db.approvals.length = 0;
    db.distributions.length = 0;
    db.dailyReports.length = 0;
    db.auditLogs.length = 0;
    db.employeeRoles.clear();
    db.employeeRoles.set('VRM-002', { role: 'HR Manager', department: 'Operations', designation: 'HR Lead' });
  });

  it('Test 1: No Advance, ₹2,000 expenses -> Request -> Expenses -> Approval -> Reimbursement -> Settled (Allocated stays ₹0)', async () => {
    // 1. Create No-Advance visit -> Active immediately!
    const visit = await service.create(annamalaiyar, {
      purpose: 'Visit Coolzone for Software Update',
      destination: 'Molakadai',
      startDate: '2026-11-24',
      endDate: '2026-11-24',
      advanceRequired: false,
      requestedAmount: 0,
      submit: true,
    });
    expect(visit.status).toBe('ACTIVE_VISIT');
    expect(visit.trip_status).toBe('ACTIVE');
    expect(visit.advance_approval_status).toBe('NOT_REQUIRED');
    expect(visit.allocated_amount).toBe(0);

    // 2. Employee adds Travel ₹1,000, Food ₹200, Room ₹800 with mandatory proof
    await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-24',
      category: 'TRAVEL',
      amount: 1000,
      description: 'Fuel & highway toll',
      attachmentPath: PROOF_IMG,
    });
    await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-24',
      category: 'FOOD',
      amount: 200,
      description: 'Lunch bill',
      attachmentPath: PROOF_IMG,
    });
    await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-24',
      category: 'ROOM',
      amount: 800,
      description: 'Lodge stay',
      attachmentPath: PROOF_PDF,
    });

    const afterExpenses = await service.detail(annamalaiyar, visit.id);
    expect(afterExpenses?.allocated_amount).toBe(0);
    expect(afterExpenses?.total_spent).toBe(2000);
    expect(afterExpenses?.balance).toBe(-2000); // Negative balance preserved with minus sign!

    // 3. Employee completes visit & submits claim
    const submitted = await service.complete(annamalaiyar, visit.id);
    expect(submitted?.status).toBe('CLAIM_SUBMITTED');
    expect(submitted?.trip_status).toBe('COMPLETED');
    expect(submitted?.expense_claim_status).toBe('SUBMITTED');
    expect(submitted?.settlement_status).toBe('PENDING_VERIFICATION');

    // 4. CEO approves all ₹2,000 -> moves to PENDING_REIMBURSEMENT (NOT Settled yet!)
    const approved = await service.decide(ceo, visit.id, {
      decision: 'APPROVED',
      approvedAmount: 2000,
      remarks: 'Bills verified',
    });
    expect(approved?.status).toBe('PENDING_REIMBURSEMENT');
    expect(approved?.allocated_amount).toBe(0);
    expect(approved?.approved_expense_amount).toBe(2000);
    expect(approved?.reimbursement_due).toBe(2000);
    expect(approved?.outstanding_reimbursement).toBe(2000);

    // 5. Accounts pays partial ₹1,200 first -> stays PENDING_REIMBURSEMENT, Allocated STAYS ₹0!
    await service.distribute(accounts, visit.id, {
      distributedAmount: 1200,
      distributionDate: '2026-11-25',
      paymentMethod: 'UPI',
      referenceNumber: 'UPI-PART1',
      paymentProofPath: PROOF_IMG,
      idempotencyKey: 'reimb-part-1',
      transactionType: 'REIMBURSEMENT_PAYMENT',
    });
    const afterPartial = await service.detail(accounts, visit.id);
    expect(afterPartial?.status).toBe('PENDING_REIMBURSEMENT');
    expect(afterPartial?.settlement_status).toBe('PARTIALLY_SETTLED');
    expect(afterPartial?.allocated_amount).toBe(0); // NEVER corrupted by reimbursement!
    expect(afterPartial?.reimbursed_amount).toBe(1200);
    expect(afterPartial?.outstanding_reimbursement).toBe(800);

    // 6. Overpayment blocked (> ₹800 remaining)
    await expect(
      service.distribute(accounts, visit.id, {
        distributedAmount: 900,
        distributionDate: '2026-11-25',
        paymentMethod: 'Cash',
        transactionType: 'REIMBURSEMENT_PAYMENT',
      })
    ).rejects.toThrow(/exceeds outstanding reimbursement/i);

    // 7. Accounts pays final ₹800 -> becomes SETTLED, Allocated STILL ₹0!
    await service.distribute(accounts, visit.id, {
      distributedAmount: 800,
      distributionDate: '2026-11-26',
      paymentMethod: 'Bank Transfer',
      referenceNumber: 'UTR-FINAL',
      paymentProofPath: PROOF_PDF,
      idempotencyKey: 'reimb-part-2',
      transactionType: 'REIMBURSEMENT_PAYMENT',
    });
    const settled = await service.detail(annamalaiyar, visit.id);
    expect(settled?.status).toBe('SETTLED');
    expect(settled?.settlement_status).toBe('SETTLED');
    expect(settled?.allocated_amount).toBe(0);
    expect(settled?.total_spent).toBe(2000);
    expect(settled?.balance).toBe(-2000);
    expect(settled?.reimbursed_amount).toBe(2000);
    expect(settled?.outstanding_reimbursement).toBe(0);
  });

  it('Test 2: Advance ₹6,000, expenses ₹5,000 -> Positive Balance +₹1,000 -> Employee returns ₹1,000 -> Settled', async () => {
    const visit = await service.create(annamalaiyar, {
      purpose: 'Client deployment',
      destination: 'Coimbatore',
      startDate: '2026-11-10',
      endDate: '2026-11-12',
      advanceRequired: true,
      requestedAmount: 6000,
      submit: true,
    });
    expect(visit.status).toBe('PENDING_ADVANCE_APPROVAL');
    expect(visit.allocated_amount).toBe(0);

    // HR approves ₹6,000 advance
    const approvedAdv = await service.decide(hrOne, visit.id, {
      decision: 'APPROVED',
      approvedAmount: 6000,
    });
    expect(approvedAdv?.status).toBe('PENDING_DISTRIBUTION');
    expect(approvedAdv?.approved_amount).toBe(6000);
    expect(approvedAdv?.allocated_amount).toBe(0); // Still ₹0 until Accounts pays!

    // Accounts distributes ₹6,000
    await service.distribute(accounts, visit.id, {
      distributedAmount: 6000,
      distributionDate: '2026-11-10',
      paymentMethod: 'Bank Transfer',
      referenceNumber: 'UTR-ADV-6000',
      paymentProofPath: PROOF_IMG,
      idempotencyKey: 'adv-6000',
    });

    // Employee adds ₹5,000 expenses
    await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-11',
      category: 'ROOM',
      amount: 3000,
      description: 'Hotel bill',
      attachmentPath: PROOF_IMG,
    });
    await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-12',
      category: 'TAXI',
      amount: 2000,
      description: 'Local cab',
      attachmentPath: PROOF_IMG,
    });

    const completed = await service.complete(annamalaiyar, visit.id);
    expect(completed?.status).toBe('PENDING_SETTLEMENT_VERIFICATION');
    expect(completed?.balance).toBe(1000);

    // CEO verifies expenses -> moves to PENDING_RETURN (+₹1,000 to return)
    const verified = await service.decide(ceo, visit.id, {
      decision: 'APPROVED',
      approvedAmount: 5000,
      remarks: 'Approved all receipts',
    });
    expect(verified?.status).toBe('PENDING_RETURN');
    expect(verified?.return_due).toBe(1000);
    expect(verified?.outstanding_return).toBe(1000);
    expect(verified?.approved_amount).toBe(6000); // Advance approved NOT clobbered!
    expect(verified?.approved_expense_amount).toBe(5000);

    // Employee initiates balance return
    const returnedInit = await service.submitBalance(annamalaiyar, visit.id, {
      amount: 1000,
      paymentMethod: 'UPI',
      referenceNumber: 'UPI-RET-1000',
    });
    expect(returnedInit?.status).toBe('PENDING_RETURN'); // NOT settled until Accounts confirms!
    expect(returnedInit?.balance_return_status).toBe('SUBMITTED_TO_ACCOUNTS');

    // Accounts confirms partial ₹600 then ₹400 receipt
    const partialRes = await service.confirmBalance(accounts, visit.id, {
      amountReceived: 600,
      receiptDate: '2026-11-13',
      paymentMethod: 'UPI',
      referenceNumber: 'UPI-RET-600',
      idempotencyKey: 'ret-part-1',
    });
    expect(partialRes?.request.status).toBe('PENDING_RETURN');
    expect(partialRes?.request.outstanding_return).toBe(400);

    const finalRes = await service.confirmBalance(accounts, visit.id, {
      amountReceived: 400,
      receiptDate: '2026-11-14',
      paymentMethod: 'Cash',
      referenceNumber: 'CASH-400',
      idempotencyKey: 'ret-part-2',
    });
    expect(finalRes?.request.status).toBe('SETTLED');
    expect(finalRes?.request.settlement_status).toBe('SETTLED');
    expect(finalRes?.request.confirmed_returned_amount).toBe(1000);
    expect(finalRes?.request.outstanding_return).toBe(0);
  });

  it('Test 3: Advance ₹6,000, expenses ₹7,000 -> Negative Balance -₹1,000 -> Accounts pays ₹1,000 -> Settled', async () => {
    const visit = await service.create(annamalaiyar, {
      purpose: 'Outstation maintenance',
      destination: 'Madurai',
      startDate: '2026-11-10',
      endDate: '2026-11-12',
      advanceRequired: true,
      requestedAmount: 6000,
      submit: true,
    });
    await service.decide(ceo, visit.id, { decision: 'APPROVED', approvedAmount: 6000 });
    await service.distribute(accounts, visit.id, {
      distributedAmount: 6000,
      distributionDate: '2026-11-10',
      paymentMethod: 'Cash',
    });

    await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-11',
      category: 'TRAVEL',
      amount: 7000,
      description: 'Emergency travel & stay',
      attachmentPath: PROOF_IMG,
    });

    const preVerify = await service.complete(annamalaiyar, visit.id);
    expect(preVerify?.balance).toBe(-1000);

    const verified = await service.decide(ceo, visit.id, { decision: 'APPROVED', approvedAmount: 7000 });
    expect(verified?.status).toBe('PENDING_REIMBURSEMENT');
    expect(verified?.reimbursement_due).toBe(1000);
    expect(verified?.outstanding_reimbursement).toBe(1000);

    await service.distribute(accounts, visit.id, {
      distributedAmount: 1000,
      distributionDate: '2026-11-13',
      paymentMethod: 'UPI',
      referenceNumber: 'UPI-REIMB-1000',
      paymentProofPath: PROOF_IMG,
      transactionType: 'REIMBURSEMENT_PAYMENT',
    });

    const settled = await service.detail(annamalaiyar, visit.id);
    expect(settled?.status).toBe('SETTLED');
    expect(settled?.allocated_amount).toBe(6000); // Allocated remains ₹6,000!
    expect(settled?.reimbursed_amount).toBe(1000);
    expect(settled?.outstanding_reimbursement).toBe(0);
  });

  it('Test 4: Advance ₹6,000, expenses ₹6,000 -> Zero Balance -> Verified -> Settled with zero extra payment', async () => {
    const visit = await service.create(annamalaiyar, {
      purpose: 'Client audit',
      destination: 'Salem',
      startDate: '2026-11-10',
      endDate: '2026-11-11',
      advanceRequired: true,
      requestedAmount: 6000,
      submit: true,
    });
    await service.decide(ceo, visit.id, { decision: 'APPROVED', approvedAmount: 6000 });
    await service.distribute(accounts, visit.id, {
      distributedAmount: 6000,
      distributionDate: '2026-11-10',
      paymentMethod: 'Cash',
    });
    await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-11',
      category: 'ROOM',
      amount: 6000,
      description: 'Hotel & travel',
      attachmentPath: PROOF_IMG,
    });

    const completed = await service.complete(annamalaiyar, visit.id);
    expect(completed?.status).toBe('PENDING_SETTLEMENT_VERIFICATION'); // Not auto-settled!

    const verified = await service.decide(ceo, visit.id, { decision: 'APPROVED', approvedAmount: 6000 });
    expect(verified?.status).toBe('SETTLED');
    expect(verified?.settlement_status).toBe('SETTLED');
    expect(verified?.reimbursement_due).toBe(0);
    expect(verified?.return_due).toBe(0);
    expect(db.distributions.filter((d) => d.request_id === visit.id)).toHaveLength(1); // Only the initial ₹6,000 advance!
  });

  it('Test 5: No Advance, no expenses -> stays Active, blocks normal Complete, closes ONLY as COMPLETED_NO_CLAIM on explicit confirmation', async () => {
    const visit = await service.create(annamalaiyar, {
      purpose: 'Local demo visit',
      destination: 'Cool Zone',
      startDate: '2026-11-24',
      endDate: '2026-11-24',
      advanceRequired: false,
      requestedAmount: 0,
      submit: true,
    });
    expect(visit.status).toBe('ACTIVE_VISIT');

    // Calling complete() with ₹0 expenses MUST fail — NEVER auto-marks Settled!
    await expect(service.complete(annamalaiyar, visit.id)).rejects.toThrow(/No daily expenses recorded/i);
    const stillActive = await service.detail(annamalaiyar, visit.id);
    expect(stillActive?.status).toBe('ACTIVE_VISIT');

    // Validation requires explicit confirmNoClaim: true
    expect(() => fieldAllowanceCompleteWithoutClaimSchema.parse({ confirmNoClaim: false })).toThrow();

    // Explicit Complete Without Claim -> closes as COMPLETED_NO_CLAIM (NOT SETTLED!)
    const closed = await service.completeWithoutClaim(annamalaiyar, visit.id, {
      confirmNoClaim: true,
      reason: 'Used company vehicle, no personal spend',
    });
    expect(closed?.status).toBe('COMPLETED_NO_CLAIM');
    expect(closed?.trip_status).toBe('COMPLETED_NO_CLAIM');
    expect(closed?.expense_claim_status).toBe('NO_CLAIM');
    expect(closed?.settlement_status).toBe('CLOSED_NO_CLAIM');
    expect(db.distributions.filter((d) => d.request_id === visit.id)).toHaveLength(0);
  });

  it('Test 6: Advance approved but not distributed -> Allocated remains ₹0, blocks expenses and completion', async () => {
    const visit = await service.create(annamalaiyar, {
      purpose: 'Factory survey',
      destination: 'Hosur',
      startDate: '2026-11-15',
      endDate: '2026-11-16',
      advanceRequired: true,
      requestedAmount: 4000,
      submit: true,
    });
    const approved = await service.decide(ceo, visit.id, { decision: 'APPROVED', approvedAmount: 4000 });
    expect(approved?.status).toBe('PENDING_DISTRIBUTION');
    expect(approved?.allocated_amount).toBe(0);
    expect(approved?.advance_remaining_to_distribute).toBe(4000);

    await expect(
      service.addDailyReport(annamalaiyar, visit.id, {
        expenseDate: '2026-11-15',
        category: 'BUS',
        amount: 300,
        description: 'Bus ticket',
        attachmentPath: PROOF_IMG,
      })
    ).rejects.toThrow(/after confirmed advance distribution/i);

    await expect(service.complete(annamalaiyar, visit.id)).rejects.toThrow(/before the approved advance is distributed/i);
  });

  it('Test 7: Claim submitted & approved, Accounts has not paid -> Pending Reimbursement, NEVER Settled', async () => {
    const visit = await service.create(annamalaiyar, {
      purpose: 'Site check',
      destination: 'Vellore',
      startDate: '2026-11-15',
      endDate: '2026-11-15',
      advanceRequired: false,
      requestedAmount: 0,
      submit: true,
    });
    await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-15',
      category: 'FUEL',
      amount: 1500,
      description: 'Petrol bill',
      attachmentPath: PROOF_IMG,
    });
    const submitted = await service.complete(annamalaiyar, visit.id);
    expect(submitted?.status).toBe('CLAIM_SUBMITTED');

    const approved = await service.decide(hrOne, visit.id, { decision: 'APPROVED', approvedAmount: 1500 });
    expect(approved?.status).toBe('PENDING_REIMBURSEMENT');
    expect(approved?.settlement_status).toBe('PENDING_REIMBURSEMENT');
    expect(approved?.settled_at).toBeNull();
  });

  it('Test 8: Expense saved without proof -> Validation rejected, zero entries created', async () => {
    expect(() =>
      fieldAllowanceDailyReportSchema.parse({
        expenseDate: '2026-11-15',
        category: 'FOOD',
        amount: 250,
        description: 'Lunch',
      })
    ).toThrow(/proof.*mandatory/i);

    expect(() =>
      fieldAllowanceDailyReportSchema.parse({
        expenseDate: '2026-11-15',
        category: 'FOOD',
        amount: 250,
        description: 'Lunch',
        attachmentPath: 'invalid-garbage',
      })
    ).toThrow(/Invalid bill/i);

    const visit = await service.create(annamalaiyar, {
      purpose: 'Client demo',
      destination: 'Chennai',
      startDate: '2026-11-15',
      endDate: '2026-11-15',
      advanceRequired: false,
      requestedAmount: 0,
      submit: true,
    });
    await expect(
      service.addDailyReport(annamalaiyar, visit.id, {
        expenseDate: '2026-11-15',
        category: 'PARKING',
        amount: 100,
        description: 'Parking',
        attachmentPath: '',
      })
    ).rejects.toThrow(/mandatory/i);
    expect(db.dailyReports).toHaveLength(0);
  });

  it('Test 9: HR submits own claim -> HR self-approval & peer HR approval blocked (403); CEO approval allowed; CEO cannot create personal claim', async () => {
    // CEO blocked from personal requests
    await expect(
      service.create(ceo, {
        purpose: 'Executive visit',
        destination: 'Delhi',
        startDate: '2026-11-20',
        endDate: '2026-11-21',
        advanceRequired: true,
        requestedAmount: 5000,
        submit: true,
      })
    ).rejects.toThrow(/CEO accounts cannot create/i);

    // HR creates own advance request (even with department='Operations'!)
    const hrVisit = await service.create(hrOne, {
      purpose: 'Campus hiring',
      destination: 'Trichy',
      startDate: '2026-11-20',
      endDate: '2026-11-21',
      advanceRequired: true,
      requestedAmount: 3000,
      submit: true,
    });

    // Self-approval blocked
    await expect(
      service.decide(hrOne, hrVisit.id, { decision: 'APPROVED', approvedAmount: 3000 })
    ).rejects.toThrow(/cannot review your own/i);

    // Another HR peer blocked (CEO-only rule!)
    await expect(
      service.decide(hrTwo, hrVisit.id, { decision: 'APPROVED', approvedAmount: 3000 })
    ).rejects.toThrow(/approved by the CEO only/i);

    // CEO approval succeeds!
    const approved = await service.decide(ceo, hrVisit.id, { decision: 'APPROVED', approvedAmount: 3000 });
    expect(approved?.status).toBe('PENDING_DISTRIBUTION');
  });

  it('Test 10: Duplicate Accounts payment confirmation -> Exactly ONE financial transaction', async () => {
    const visit = await service.create(annamalaiyar, {
      purpose: 'Hardware repair',
      destination: 'Erode',
      startDate: '2026-11-20',
      endDate: '2026-11-20',
      advanceRequired: false,
      requestedAmount: 0,
      submit: true,
    });
    await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-20',
      category: 'TRAIN',
      amount: 1200,
      description: 'Train tickets',
      attachmentPath: PROOF_IMG,
    });
    await service.complete(annamalaiyar, visit.id);
    await service.decide(ceo, visit.id, { decision: 'APPROVED', approvedAmount: 1200 });

    const first = await service.distribute(accounts, visit.id, {
      distributedAmount: 1200,
      distributionDate: '2026-11-21',
      paymentMethod: 'UPI',
      referenceNumber: 'UTR-UNIQUE-1',
      paymentProofPath: PROOF_IMG,
      idempotencyKey: 'idem-reimb-1200',
      transactionType: 'REIMBURSEMENT_PAYMENT',
    });
    expect(first?.duplicate).toBe(false);

    // Retry with same idempotency key -> returns existing row, ZERO duplicate insert
    const second = await service.distribute(accounts, visit.id, {
      distributedAmount: 1200,
      distributionDate: '2026-11-21',
      paymentMethod: 'UPI',
      referenceNumber: 'UTR-UNIQUE-1',
      paymentProofPath: PROOF_IMG,
      idempotencyKey: 'idem-reimb-1200',
      transactionType: 'REIMBURSEMENT_PAYMENT',
    });
    expect(second?.duplicate).toBe(true);
    expect(second?.distribution.id).toBe(first?.distribution.id);
    expect(db.distributions.filter((d) => d.request_id === visit.id)).toHaveLength(1);

    // Separate attempt without idempotency key after settlement -> rejected!
    await expect(
      service.distribute(accounts, visit.id, {
        distributedAmount: 1200,
        distributionDate: '2026-11-21',
        paymentMethod: 'Cash',
        transactionType: 'REIMBURSEMENT_PAYMENT',
      })
    ).rejects.toThrow(/Cannot pay reimbursement while visit is in status SETTLED/i);
    expect(db.distributions.filter((d) => d.request_id === visit.id)).toHaveLength(1);
  });

  it('Test 11: Employee attempts to edit/view/delete another employee claim -> Access denied (403); submitted expenses are locked', async () => {
    const visit = await service.create(annamalaiyar, {
      purpose: 'Customer training',
      destination: 'Chennai',
      startDate: '2026-11-22',
      endDate: '2026-11-22',
      advanceRequired: false,
      requestedAmount: 0,
      submit: true,
    });
    const exp = await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-22',
      category: 'TRAVEL',
      amount: 500,
      description: 'Cab ride',
      attachmentPath: PROOF_IMG,
    });

    await expect(service.detail(otherEmployee, visit.id)).rejects.toThrow(/Access denied/i);
    await expect(
      service.update(otherEmployee, visit.id, {
        purpose: 'Hijacked',
        destination: 'Nowhere',
        startDate: '2026-11-22',
        endDate: '2026-11-22',
        advanceRequired: false,
        requestedAmount: 0,
        submit: true,
      })
    ).rejects.toThrow(/Access denied/i);
    await expect(
      service.addDailyReport(otherEmployee, visit.id, {
        expenseDate: '2026-11-22',
        category: 'FOOD',
        amount: 100,
        description: 'Fake',
        attachmentPath: PROOF_IMG,
      })
    ).rejects.toThrow(/Access denied/i);
    await expect(service.deleteDailyReport(otherEmployee, visit.id, exp.id)).rejects.toThrow(/Access denied/i);
    await expect(service.complete(otherEmployee, visit.id)).rejects.toThrow(/Access denied/i);

    // Owner CAN edit before submission
    const edited = await service.updateDailyReport(annamalaiyar, visit.id, exp.id, {
      expenseDate: '2026-11-22',
      category: 'TAXI',
      amount: 600,
      description: 'Updated cab fare',
      attachmentPath: PROOF_IMG,
    });
    expect(edited?.amount).toBe(600);

    // Once submitted for approval, editing/deleting is LOCKED to preserve financial history!
    await service.complete(annamalaiyar, visit.id);
    await expect(service.deleteDailyReport(annamalaiyar, visit.id, exp.id)).rejects.toThrow(/locked/i);
  });

  it('Item-level CEO/HR verification calculates settlement strictly from approved items', async () => {
    const visit = await service.create(annamalaiyar, {
      purpose: 'Site commissioning',
      destination: 'Karur',
      startDate: '2026-11-24',
      endDate: '2026-11-24',
      advanceRequired: false,
      requestedAmount: 0,
      submit: true,
    });
    const r1 = await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-24',
      category: 'TRAVEL',
      amount: 1000,
      description: 'Fuel',
      attachmentPath: PROOF_IMG,
    });
    const r2 = await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-24',
      category: 'FOOD',
      amount: 200,
      description: 'Unapproved snack',
      attachmentPath: PROOF_IMG,
    });
    const r3 = await service.addDailyReport(annamalaiyar, visit.id, {
      expenseDate: '2026-11-24',
      category: 'ROOM',
      amount: 800,
      description: 'Room stay',
      attachmentPath: PROOF_IMG,
    });
    await service.complete(annamalaiyar, visit.id);

    const verified = await service.decide(ceo, visit.id, {
      decision: 'APPROVED',
      itemDecisions: [
        { reportId: r1.id, decision: 'APPROVED', approvedAmount: 1000 },
        { reportId: r2.id, decision: 'REJECTED', remarks: 'Personal snack excluded' },
        { reportId: r3.id, decision: 'APPROVED', approvedAmount: 800 },
      ],
    });
    expect(verified?.status).toBe('PENDING_REIMBURSEMENT');
    expect(verified?.total_spent).toBe(2000);
    expect(verified?.approved_expense_amount).toBe(1800);
    expect(verified?.reimbursement_due).toBe(1800);
    expect(verified?.outstanding_reimbursement).toBe(1800);
  });

  it('Pure calculation engine & validator schemas enforce exact balance formulas and rules', () => {
    const f = computeTripFinancials({
      advanceRequired: false,
      approvedAdvanceAmount: 0,
      confirmedAdvanceDisbursed: 0,
      totalSpent: 2000,
      approvedExpenseAmount: 2000,
      confirmedReimbursed: 0,
      confirmedReturned: 0,
      expenseClaimStatus: 'APPROVED',
    });
    expect(f.balance).toBe(-2000);
    expect(f.approved_settlement_balance).toBe(-2000);
    expect(f.reimbursement_due).toBe(2000);
    expect(f.outstanding_reimbursement).toBe(2000);

    const exact = resolvePostVerificationTransition({
      allocatedAmount: 6000,
      approvedExpenseTotal: 6000,
      confirmedReimbursed: 0,
      confirmedReturned: 0,
    });
    expect(exact.status).toBe('SETTLED');

    expect(() =>
      fieldAllowanceRequestSchema.parse({
        purpose: 'Site visit',
        destination: 'Chennai',
        startDate: '2026-11-08',
        endDate: '2026-11-05',
        advanceRequired: false,
        requestedAmount: 0,
      })
    ).toThrow();
    expect(() =>
      fieldAllowanceDistributionSchema.parse({
        distributedAmount: 500,
        distributionDate: '2026-11-10',
        paymentMethod: 'Bank Transfer',
      })
    ).toThrow(/payment proof/i);
    expect(() =>
      fieldAllowanceDecisionSchema.parse({ decision: 'REJECTED' })
    ).toThrow(/remarks/i);
  });

  describe('Simplified No-Advance Visit + Initial Expense Claim (All 10 Verification Cases)', () => {
    it('Cases 1, 5, 6, 9 & 10: No Advance + ₹1,000 Travel + receipt saves visit & expense atomically, enters CEO/HR approval queue with zero advance distribution, and receipt persists across fresh fetch', async () => {
      const created = await service.create(annamalaiyar, {
        purpose: 'Travel Expenses',
        destination: 'Chennai',
        startDate: '2026-12-12',
        endDate: '2026-12-13',
        advanceRequired: false,
        requestedAmount: 0,
        submit: true,
        idempotencyKey: 'fa-req-case-1',
        initialExpense: {
          expenseDate: '2026-12-12',
          category: 'TRAVEL',
          amount: 1000,
          description: 'Cab & train ticket',
          attachmentPath: PROOF_IMG,
        },
      });

      // Case 1: Visit and initial expense saved together with exact financials
      expect(db.requests.size).toBe(1);
      expect(db.dailyReports).toHaveLength(1);
      expect(db.dailyReports[0].request_id).toBe(created.id);
      expect(created.allocated_amount).toBe(0);
      expect(created.total_spent).toBe(1000);
      expect(created.balance).toBe(-1000); // 0 - 1000
      expect(created.daily_reports).toHaveLength(1);
      expect(created.daily_reports?.[0].attachment_path).toBe(PROOF_IMG);

      // Case 5 & 6: Enters CEO/HR approval queue immediately; NO advance approval/distribution
      expect(created.status).toBe('CLAIM_SUBMITTED');
      expect(created.advance_approval_status).toBe('NOT_REQUIRED');
      expect(created.advance_distribution_status).toBe('NOT_REQUIRED');
      expect(created.expense_claim_status).toBe('SUBMITTED');
      expect(created.settlement_status).toBe('PENDING_VERIFICATION');
      expect(db.distributions.filter((d) => d.request_id === created.id)).toHaveLength(0);

      // Case 9 & 10: Fresh fetch (Web / Mobile / after logout & login) returns identical visit, expense, balance & receipt
      const freshDetail = await service.detail(annamalaiyar, created.id);
      const listView = await service.list(annamalaiyar, { scope: 'mine' });
      expect(freshDetail?.id).toBe(created.id);
      expect(freshDetail?.allocated_amount).toBe(0);
      expect(freshDetail?.total_spent).toBe(1000);
      expect(freshDetail?.balance).toBe(-1000);
      expect(freshDetail?.daily_reports?.[0].attachment_path).toBe(PROOF_IMG);
      expect(listView[0]?.id).toBe(created.id);
      expect(listView[0]?.balance).toBe(-1000);

      // CEO approves -> moves straight to Accounts Reimbursement (NOT Advance Distribution) -> Settled
      const approved = await service.decide(ceo, created.id, {
        decision: 'APPROVED',
        approvedAmount: 1000,
        remarks: 'Verified travel receipt',
      });
      expect(approved?.status).toBe('PENDING_REIMBURSEMENT');
      expect(approved?.allocated_amount).toBe(0);
      expect(approved?.reimbursement_due).toBe(1000);

      await service.distribute(accounts, created.id, {
        distributedAmount: 1000,
        distributionDate: '2026-12-13',
        paymentMethod: 'UPI',
        referenceNumber: 'UPI-NOADV-1000',
        paymentProofPath: PROOF_IMG,
        idempotencyKey: 'reimb-case-1',
        transactionType: 'REIMBURSEMENT_PAYMENT',
      });
      const settled = await service.detail(annamalaiyar, created.id);
      expect(settled?.status).toBe('SETTLED');
      expect(settled?.allocated_amount).toBe(0);
      expect(settled?.reimbursed_amount).toBe(1000);
    });

    it('Case 2 & 3: No Advance + missing proof or invalid amount is blocked with zero records created', async () => {
      // Missing proof via Zod schema
      expect(() =>
        fieldAllowanceRequestSchema.parse({
          purpose: 'Food Expenses',
          destination: 'Chennai',
          startDate: '2026-12-12',
          endDate: '2026-12-12',
          advanceRequired: false,
          requestedAmount: 0,
          initialExpense: {
            category: 'FOOD',
            amount: 450,
            description: 'Team lunch',
            attachmentPath: '',
          },
        })
      ).toThrow(/proof.*mandatory/i);

      // Missing proof via service
      await expect(
        service.create(annamalaiyar, {
          purpose: 'Food Expenses',
          destination: 'Chennai',
          startDate: '2026-12-12',
          endDate: '2026-12-12',
          advanceRequired: false,
          requestedAmount: 0,
          submit: true,
          initialExpense: {
            category: 'FOOD',
            amount: 450,
            description: 'Team lunch',
            attachmentPath: 'bad-data',
          },
        })
      ).rejects.toThrow(/Invalid bill/i);

      // Invalid amount (0 or negative) via Zod schema & service
      expect(() =>
        fieldAllowanceRequestSchema.parse({
          purpose: 'Travel Expenses',
          destination: 'Chennai',
          startDate: '2026-12-12',
          endDate: '2026-12-12',
          advanceRequired: false,
          requestedAmount: 0,
          initialExpense: {
            category: 'TRAVEL',
            amount: 0,
            description: 'Auto fare',
            attachmentPath: PROOF_IMG,
          },
        })
      ).toThrow(/greater than 0/i);

      await expect(
        service.create(annamalaiyar, {
          purpose: 'Travel Expenses',
          destination: 'Chennai',
          startDate: '2026-12-12',
          endDate: '2026-12-12',
          advanceRequired: false,
          requestedAmount: 0,
          submit: true,
          initialExpense: {
            category: 'TRAVEL',
            amount: -150,
            description: 'Auto fare',
            attachmentPath: PROOF_IMG,
          },
        })
      ).rejects.toThrow(/greater than 0/i);

      // Zero orphan visits or expenses created
      expect(db.requests.size).toBe(0);
      expect(db.dailyReports).toHaveLength(0);
    });

    it('Case 4: Duplicate Submit with same idempotencyKey creates exactly ONE visit and ONE expense', async () => {
      const payload = {
        purpose: 'Travel Expenses',
        destination: 'Trichy',
        startDate: '2026-12-12',
        endDate: '2026-12-12',
        advanceRequired: false,
        requestedAmount: 0,
        submit: true,
        idempotencyKey: 'fa-req-retry-key-99',
        initialExpense: {
          expenseDate: '2026-12-12',
          category: 'TRAVEL',
          amount: 1000,
          description: 'Train ticket',
          attachmentPath: PROOF_PDF,
        },
      };

      const first = await service.create(annamalaiyar, payload);
      const second = await service.create(annamalaiyar, payload);

      expect(second.id).toBe(first.id);
      expect(db.requests.size).toBe(1);
      expect(db.dailyReports).toHaveLength(1);
      expect(second.total_spent).toBe(1000);
      expect(second.balance).toBe(-1000);
    });

    it('Case 7: Additional daily expenses can still be added after No-Advance submission while existing items remain locked', async () => {
      const visit = await service.create(annamalaiyar, {
        purpose: 'Travel Expenses',
        destination: 'Madurai',
        startDate: '2026-12-12',
        endDate: '2026-12-13',
        advanceRequired: false,
        requestedAmount: 0,
        submit: true,
        idempotencyKey: 'fa-req-add-more-1',
        initialExpense: {
          expenseDate: '2026-12-12',
          category: 'TRAVEL',
          amount: 1000,
          description: 'Outbound bus',
          attachmentPath: PROOF_IMG,
        },
      });
      expect(visit.status).toBe('CLAIM_SUBMITTED');

      // Employee incurs an additional expense during the visit -> still allowed before approval!
      await service.addDailyReport(annamalaiyar, visit.id, {
        expenseDate: '2026-12-13',
        category: 'FOOD',
        amount: 350,
        description: 'Dinner receipt',
        attachmentPath: PROOF_IMG,
      });

      const updated = await service.detail(annamalaiyar, visit.id);
      expect(updated?.status).toBe('CLAIM_SUBMITTED');
      expect(updated?.daily_reports).toHaveLength(2);
      expect(updated?.total_spent).toBe(1350);
      expect(updated?.balance).toBe(-1350);
      expect(updated?.allocated_amount).toBe(0);
    });

    it('Case 8: Advance Required = YES keeps existing workflow unchanged and blocks mixing initialExpense', async () => {
      // Mixing initialExpense with Advance Required = YES must be blocked
      expect(() =>
        fieldAllowanceRequestSchema.parse({
          purpose: 'Travel Expenses',
          destination: 'Salem',
          startDate: '2026-12-12',
          endDate: '2026-12-13',
          advanceRequired: true,
          requestedAmount: 5000,
          initialExpense: {
            category: 'TRAVEL',
            amount: 1000,
            description: 'Should not be allowed',
            attachmentPath: PROOF_IMG,
          },
        })
      ).toThrow(/only allowed when Advance Required is No/i);

      // Standard Advance Required = YES works identically as before
      const advVisit = await service.create(annamalaiyar, {
        purpose: 'Travel Expenses',
        destination: 'Salem',
        startDate: '2026-12-12',
        endDate: '2026-12-13',
        advanceRequired: true,
        requestedAmount: 5000,
        submit: true,
        idempotencyKey: 'fa-req-adv-yes-1',
      });
      expect(advVisit.status).toBe('PENDING_ADVANCE_APPROVAL');
      expect(advVisit.advance_required).toBe(true);
      expect(advVisit.requested_amount).toBe(5000);
      expect(advVisit.allocated_amount).toBe(0);
      expect(advVisit.total_spent).toBe(0);
      expect(db.dailyReports).toHaveLength(0);
    });
  });
});
