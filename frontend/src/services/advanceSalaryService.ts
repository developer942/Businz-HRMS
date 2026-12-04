import { authService } from './authService';
import { LoanRecord } from '../types/hrms';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '');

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

export interface AdvanceSalaryApiListResult {
  records: LoanRecord[];
  summary: AdvanceSalarySummary;
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  policy: Record<string, any> | null;
}

function buildHeaders(companyId?: string, idempotencyKey?: string): Record<string, string> {
  const token = authService.getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (companyId) headers['X-Company-Id'] = companyId;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return headers;
}

export class AdvanceSalaryApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'AdvanceSalaryApiError';
    this.status = status;
    this.code = code;
  }
}

async function parseApiResponse<T>(res: Response, fallbackMessage: string): Promise<T> {
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg =
      body?.error?.message ||
      body?.message ||
      (res.status === 401
        ? 'Session expired. Please sign in again.'
        : res.status === 403
          ? 'You do not have permission to access Advance Salary records.'
          : `${fallbackMessage} (HTTP ${res.status})`);
    throw new AdvanceSalaryApiError(msg, res.status, body?.error?.code);
  }
  if (!body || body.success !== true) {
    throw new AdvanceSalaryApiError(
      body?.error?.message || body?.message || fallbackMessage,
      res.status,
      body?.error?.code
    );
  }
  return body.data as T;
}

export async function fetchAdvanceSalaryData(params?: {
  companyId?: string;
  search?: string;
  status?: string;
  department?: string;
  requestType?: string;
  employeeId?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  pageSize?: number;
}): Promise<AdvanceSalaryApiListResult> {
  const token = authService.getToken();
  if (!token) {
    throw new Error('Authentication required to load Advance Salary records.');
  }
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (params?.status) qs.set('status', params.status);
  if (params?.department) qs.set('department', params.department);
  if (params?.requestType) qs.set('requestType', params.requestType);
  if (params?.employeeId) qs.set('employeeId', params.employeeId);
  if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params?.dateTo) qs.set('dateTo', params.dateTo);
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));

  const url = `${API_BASE_URL}/advance-salary${qs.toString() ? `?${qs.toString()}` : ''}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(params?.companyId),
  });
  return parseApiResponse<AdvanceSalaryApiListResult>(res, 'Unable to load Advance Salary records.');
}

export async function submitAdvanceSalaryApi(
  payload: Record<string, any>,
  options?: { companyId?: string; idempotencyKey?: string }
): Promise<LoanRecord> {
  const res = await fetch(`${API_BASE_URL}/advance-salary`, {
    method: 'POST',
    headers: buildHeaders(options?.companyId, options?.idempotencyKey),
    body: JSON.stringify(payload),
  });
  return parseApiResponse<LoanRecord>(res, 'Unable to submit Advance Salary request.');
}

export async function reviewAdvanceSalaryApi(
  id: string,
  payload: {
    action: 'Approve' | 'Reject';
    approvedAmount?: number;
    approvedMonths?: number;
    monthlyDeduction?: number;
    deductionStartMonth?: string;
    internalHrNotes?: string;
    employeeVisibleNotes?: string;
    rejectionReason?: string;
  },
  options?: { companyId?: string }
): Promise<LoanRecord> {
  const res = await fetch(`${API_BASE_URL}/advance-salary/${encodeURIComponent(id)}/review`, {
    method: 'POST',
    headers: buildHeaders(options?.companyId),
    body: JSON.stringify(payload),
  });
  return parseApiResponse<LoanRecord>(res, 'Unable to update Advance Salary review.');
}

export async function disburseAdvanceSalaryApi(
  id: string,
  payload: {
    disbursedDate: string;
    disbursedAmount: number;
    paymentMode: string;
    transactionRef?: string;
    notes?: string;
    paymentProofUrl?: string;
  },
  options?: { companyId?: string; idempotencyKey?: string }
): Promise<LoanRecord> {
  const res = await fetch(`${API_BASE_URL}/advance-salary/${encodeURIComponent(id)}/disburse`, {
    method: 'POST',
    headers: buildHeaders(options?.companyId, options?.idempotencyKey),
    body: JSON.stringify(payload),
  });
  return parseApiResponse<LoanRecord>(res, 'Unable to record Advance Salary disbursement.');
}

export async function recordAdvanceRepaymentApi(
  id: string,
  payload: {
    amount: number;
    repaymentDate: string;
    paymentMode: string;
    referenceNumber?: string;
    notes?: string;
  },
  options?: { companyId?: string; idempotencyKey?: string }
): Promise<LoanRecord> {
  const res = await fetch(`${API_BASE_URL}/advance-salary/${encodeURIComponent(id)}/repayments`, {
    method: 'POST',
    headers: buildHeaders(options?.companyId, options?.idempotencyKey),
    body: JSON.stringify(payload),
  });
  return parseApiResponse<LoanRecord>(res, 'Unable to record Advance Salary repayment.');
}
