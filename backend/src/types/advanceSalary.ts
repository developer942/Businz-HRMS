export type AdvanceSalaryStatus =
  | 'Draft'
  | 'Pending'
  | 'Under Review'
  | 'Approved'
  | 'Rejected'
  | 'Disbursed'
  | 'Active'
  | 'Closed';

export type AdvanceSalaryRequestType =
  | 'Advance Salary'
  | 'Employee Loan'
  | 'Emergency Loan'
  | 'Salary Advance'
  | 'Custom Loan Type';

export interface AdvanceRepaymentInstallment {
  installmentNumber: number;
  periodMonth: string; // e.g. 'Dec 2026'
  scheduledAmount: number;
  actualDeducted: number;
  carriedForwardAmount?: number;
  remainingBalance: number;
  status: 'Pending' | 'Deducted' | 'Partial' | 'Carried Forward' | 'Waived';
  deductedAt?: string;
  payrollBatchId?: string;
}

export interface AdvanceManualRepayment {
  id: string;
  loanId: string;
  repaymentType?: 'PAYROLL' | 'MANUAL' | 'ADJUSTMENT';
  amount: number;
  repaymentDate: string;
  payrollPeriod?: string;
  payrollBatchId?: string;
  paymentMode: string;
  referenceNumber?: string;
  recordedBy: string;
  notes?: string;
}

export interface AdvanceAuditLogEntry {
  id: string;
  loanId: string;
  action: string;
  performedBy: string;
  performedByRole: string;
  timestamp: string;
  previousValue?: string;
  newValue?: string;
  notes?: string;
}

export interface AdvanceApprovalRecord {
  approvedBy: string;
  approvedAt: string;
  remarks?: string;
  status: 'Approved' | 'Rejected';
}

export interface AdvanceDisbursementDetails {
  disbursedAt: string;
  disbursedBy: string;
  paymentMode: string;
  transactionRef?: string;
  notes?: string;
  paymentProofUrl?: string;
}

export interface AdvanceSalaryRecord {
  id: string;
  companyId: string;
  company_id: string;
  employeeId: string;
  employeeUuid?: string;
  employeeName: string;
  department: string;
  designation: string;
  policyId: string;
  policyName: string;
  requestType: AdvanceSalaryRequestType;

  basicSalary: number;
  monthlyCtc?: number;
  eligibleLimitAmount: number;
  requestedAmount: number;
  approvedAmount?: number;
  disbursedAmount?: number;
  repaidAmount: number;
  outstandingBalance: number;

  installmentMonths: number;
  approvedMonths?: number;
  monthlyDeduction: number;
  deductionStartMonth: string;

  purpose: string;
  reasonDetails: string;
  internalHrNotes?: string;
  employeeVisibleNotes?: string;
  rejectionReason?: string;
  supportingDocumentUrl?: string;

  requestedDate: string;
  neededByDate?: string;
  status: AdvanceSalaryStatus;

  hrApproval?: AdvanceApprovalRecord;
  ceoApproval?: AdvanceApprovalRecord;
  disbursementDetails?: AdvanceDisbursementDetails;

  repaymentSchedule: AdvanceRepaymentInstallment[];
  manualRepayments: AdvanceManualRepayment[];
  repayments: AdvanceManualRepayment[];
  auditLogs: AdvanceAuditLogEntry[];
  idempotencyKey?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface AdvanceSalarySummary {
  totalRecords: number;
  pendingReviewsCount: number;
  approvedPendingDisbursementCount: number;
  activeLoanAccountsCount: number;
  totalOutstandingBalance: number;
  monthlyPayrollDeductionRun: number;
  closedCount: number;
  rejectedCount: number;
}

export interface AdvanceSalaryListFilters {
  companyId: string;
  employeeId?: string;
  employeeUuid?: string;
  status?: string;
  department?: string;
  requestType?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  pageSize?: number;
}

export interface AdvanceSalaryListResponse {
  records: AdvanceSalaryRecord[];
  summary: AdvanceSalarySummary;
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  policy: Record<string, any> | null;
}

export interface ScheduledPayrollRecoveryItem {
  advanceId: string;
  requestType: AdvanceSalaryRequestType;
  amount: number;
  installmentNumber: number;
  periodMonth: string;
  outstandingBefore: number;
}
