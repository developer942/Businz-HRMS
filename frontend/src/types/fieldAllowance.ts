export type FieldAllowanceStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'PENDING_ADVANCE_APPROVAL'
  | 'APPROVED'
  | 'PENDING_DISTRIBUTION'
  | 'AMOUNT_DISTRIBUTED'
  | 'ACTIVE_VISIT'
  | 'IN_PROGRESS'
  | 'CLAIM_SUBMITTED'
  | 'PENDING_SETTLEMENT_VERIFICATION'
  | 'PENDING_REIMBURSEMENT'
  | 'PENDING_RETURN'
  | 'COMPLETED'
  | 'COMPLETED_NO_CLAIM'
  | 'SETTLED'
  | 'CORRECTION_REQUESTED'
  | 'REJECTED'
  | 'CANCELLED';

export type FieldAllowanceDecision = 'APPROVED' | 'REJECTED' | 'CORRECTION_REQUESTED';

export type FieldAllowanceTripStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'COMPLETED_NO_CLAIM'
  | 'CANCELLED';

export type FieldAllowanceAdvanceApprovalStatus =
  | 'NOT_REQUIRED'
  | 'PENDING'
  | 'APPROVED'
  | 'CORRECTION_REQUESTED'
  | 'REJECTED';

export type FieldAllowanceAdvanceDistributionStatus =
  | 'NOT_REQUIRED'
  | 'PENDING'
  | 'PARTIALLY_DISTRIBUTED'
  | 'DISTRIBUTED';

export type FieldAllowanceExpenseClaimStatus =
  | 'NOT_SUBMITTED'
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'CORRECTION_REQUESTED'
  | 'REJECTED'
  | 'NO_CLAIM';

export type FieldAllowanceSettlementStatus =
  | 'NOT_APPLICABLE'
  | 'NOT_STARTED'
  | 'PENDING_VERIFICATION'
  | 'PENDING_REIMBURSEMENT'
  | 'PENDING_RETURN'
  | 'PARTIALLY_SETTLED'
  | 'SETTLED'
  | 'CLOSED_NO_CLAIM';

export type FieldAllowanceExpenseApprovalStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'CORRECTION_REQUESTED';

export type FieldAllowanceTransactionType =
  | 'ADVANCE_DISTRIBUTION'
  | 'REIMBURSEMENT_PAYMENT'
  | 'BALANCE_RETURN_RECEIPT';

export type FieldAllowanceApprovalStage =
  | 'ADVANCE'
  | 'EXPENSE_CLAIM'
  | 'SETTLEMENT_VERIFICATION';

export type FieldAllowanceCategory =
  | 'TRAVEL'
  | 'FOOD'
  | 'ROOM'
  | 'BUS'
  | 'TRAIN'
  | 'TAXI'
  | 'TAXI_AUTO'
  | 'FUEL'
  | 'PARKING'
  | 'TOLL'
  | 'OTHER';

export type FieldAllowanceBalanceReturnStatus = 'NONE' | 'SUBMITTED_TO_ACCOUNTS' | 'RECEIVED_BY_ACCOUNTS';

export interface FieldAllowanceDailyReport {
  id: string;
  request_id: string;
  employee_id: string;
  expense_date: string;
  category: FieldAllowanceCategory;
  amount: number;
  description: string;
  attachment_path?: string | null;
  approval_status?: FieldAllowanceExpenseApprovalStatus;
  approved_amount?: number | null;
  reviewer_remarks?: string | null;
  reviewed_by?: string | null;
  reviewed_by_name?: string | null;
  reviewed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface FieldAllowanceAuditLog {
  id: string;
  request_id: string;
  company_id: string;
  actor_id: string;
  actor_name: string;
  actor_role: string;
  action: string;
  previous_status?: string | null;
  next_status?: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface FieldAllowanceRequest {
  id: string;
  company_id: string;
  trip_code: string;
  employee_id: string;
  employee_name: string;
  requester_role?: string | null;
  department_id?: string | null;
  department_name: string;
  purpose: string;
  customer_site_name?: string | null;
  destination: string;
  start_date: string;
  end_date: string;
  travel_mode?: string | null;
  description?: string | null;
  advance_required: boolean;
  requested_amount: number;
  approved_amount: number;
  approved_expense_amount?: number;
  allocated_amount: number;
  total_spent: number;
  reimbursed_amount?: number;
  returned_amount?: number;
  confirmed_returned_amount?: number;
  balance: number;
  approved_settlement_balance?: number;
  reimbursement_due?: number;
  outstanding_reimbursement?: number;
  return_due?: number;
  outstanding_return?: number;
  advance_remaining_to_distribute?: number;
  trip_status?: FieldAllowanceTripStatus;
  advance_approval_status?: FieldAllowanceAdvanceApprovalStatus;
  advance_distribution_status?: FieldAllowanceAdvanceDistributionStatus;
  expense_claim_status?: FieldAllowanceExpenseClaimStatus;
  settlement_status?: FieldAllowanceSettlementStatus;
  balance_return_status?: FieldAllowanceBalanceReturnStatus;
  balance_returned_at?: string | null;
  balance_return_mode?: string | null;
  balance_return_reference?: string | null;
  balance_return_proof_path?: string | null;
  balance_return_remarks?: string | null;
  balance_received_by_name?: string | null;
  balance_received_at?: string | null;
  completed_at?: string | null;
  closed_without_claim_at?: string | null;
  closed_without_claim_reason?: string | null;
  settled_at?: string | null;
  cancelled_at?: string | null;
  cancellation_reason?: string | null;
  decision_remarks?: string | null;
  decided_by_name?: string | null;
  decided_at?: string | null;
  daily_reports?: FieldAllowanceDailyReport[];
  status: FieldAllowanceStatus;
  created_at: string;
  updated_at: string;
}

export interface FieldAllowanceApproval {
  id: string;
  request_id: string;
  approved_by: string;
  approver_name: string;
  approval_stage?: FieldAllowanceApprovalStage;
  decision: FieldAllowanceDecision;
  approved_amount: number;
  remarks?: string | null;
  decided_at: string;
}

export interface FieldAllowanceDistribution {
  id: string;
  request_id: string;
  distributed_by: string;
  distributor_name: string;
  transaction_type?: FieldAllowanceTransactionType;
  distributed_amount: number;
  distribution_date: string;
  payment_method: string;
  reference_number?: string | null;
  remarks?: string | null;
  payment_proof_path?: string | null;
  idempotency_key?: string | null;
  status?: 'CONFIRMED' | 'REVERSED';
  created_at: string;
  trip_code?: string;
  employee_name?: string;
  employee_id?: string;
  request_status?: FieldAllowanceStatus;
}

export interface FieldAllowanceDetail extends FieldAllowanceRequest {
  approvals: FieldAllowanceApproval[];
  distributions: FieldAllowanceDistribution[];
  daily_reports: FieldAllowanceDailyReport[];
  audit_logs?: FieldAllowanceAuditLog[];
}

export interface FieldAllowanceSummary {
  total_requests: number;
  total_allocated_members?: number;
  pending_approval: number;
  approved_requests: number;
  total_distributed_amount: number;
  active_trips: number;
  total_spent_amount: number;
  total_reimbursed_amount?: number;
  total_returned_amount?: number;
  pending_advances_to_distribute?: number;
  pending_reimbursements?: number;
  pending_returns?: number;
}

export interface FieldAllowanceInitialExpensePayload {
  expenseDate?: string;
  category: FieldAllowanceCategory;
  amount: number;
  description: string;
  attachmentPath: string;
}

export interface FieldAllowanceRequestPayload {
  purpose: string;
  customerSiteName?: string;
  destination: string;
  startDate: string;
  endDate: string;
  travelMode?: string;
  description?: string;
  advanceRequired: boolean;
  requestedAmount: number;
  submit: boolean;
  idempotencyKey?: string;
  initialExpense?: FieldAllowanceInitialExpensePayload;
}

export interface FieldAllowanceItemDecisionPayload {
  reportId: string;
  decision: FieldAllowanceDecision;
  approvedAmount?: number;
  remarks?: string;
}
