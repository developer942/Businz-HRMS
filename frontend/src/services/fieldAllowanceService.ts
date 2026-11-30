import { getApiBaseUrl } from '../config/api';
import { authService } from './authService';
import type {
  FieldAllowanceDailyReport,
  FieldAllowanceDecision,
  FieldAllowanceDetail,
  FieldAllowanceDistribution,
  FieldAllowanceItemDecisionPayload,
  FieldAllowanceRequest,
  FieldAllowanceRequestPayload,
  FieldAllowanceSummary,
} from '../types/fieldAllowance';

const base = () => `${getApiBaseUrl()}/field-allowance`;

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = authService.getToken();
  const response = await fetch(`${base()}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const details = body?.error?.details;
    throw new Error(
      details?.length
        ? details.map((item: any) => item.message).filter(Boolean).join(', ')
        : body?.error?.message || 'Unable to complete the request'
    );
  }
  return body.data as T;
}

const queryString = (filters: Record<string, string | undefined>) => {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value) params.set(key, value);
  });
  const value = params.toString();
  return value ? `?${value}` : '';
};

export const fieldAllowanceService = {
  list: (filters: { status?: string; department?: string; search?: string; scope?: 'mine' } = {}) =>
    request<FieldAllowanceRequest[]>(`/requests${queryString(filters)}`),

  detail: (id: string) => request<FieldAllowanceDetail>(`/requests/${id}`),

  create: (payload: FieldAllowanceRequestPayload) =>
    request<FieldAllowanceRequest>('/requests', { method: 'POST', body: JSON.stringify(payload) }),

  update: (id: string, payload: FieldAllowanceRequestPayload) =>
    request<FieldAllowanceRequest>(`/requests/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),

  cancel: (id: string, reason: string) =>
    request<FieldAllowanceRequest>(`/requests/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }),

  decide: (
    id: string,
    payload: {
      decision: FieldAllowanceDecision;
      approvedAmount?: number;
      remarks?: string;
      itemDecisions?: FieldAllowanceItemDecisionPayload[];
    }
  ) => request<FieldAllowanceRequest>(`/requests/${id}/decision`, { method: 'POST', body: JSON.stringify(payload) }),

  distribute: (
    id: string,
    payload: {
      distributedAmount: number;
      distributionDate: string;
      paymentMethod: string;
      referenceNumber?: string;
      paymentProofPath?: string;
      remarks?: string;
      idempotencyKey?: string;
      transactionType?: 'ADVANCE_DISTRIBUTION' | 'REIMBURSEMENT_PAYMENT';
    }
  ) =>
    request<FieldAllowanceDistribution>(`/requests/${id}/distributions`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  reimburse: (
    id: string,
    payload: {
      distributedAmount: number;
      distributionDate: string;
      paymentMethod: string;
      referenceNumber?: string;
      paymentProofPath?: string;
      remarks?: string;
      idempotencyKey?: string;
    }
  ) =>
    request<FieldAllowanceDistribution>(`/requests/${id}/reimbursements`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  addDailyReport: (
    id: string,
    payload: { expenseDate: string; category: string; amount: number; description: string; attachmentPath: string }
  ) =>
    request<FieldAllowanceDailyReport>(`/requests/${id}/daily-reports`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateDailyReport: (
    id: string,
    reportId: string,
    payload: { expenseDate: string; category: string; amount: number; description: string; attachmentPath: string }
  ) =>
    request<FieldAllowanceDailyReport>(`/requests/${id}/daily-reports/${reportId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteDailyReport: (id: string, reportId: string) =>
    request<{ deleted: boolean }>(`/requests/${id}/daily-reports/${reportId}`, {
      method: 'DELETE',
    }),

  complete: (id: string) => request<FieldAllowanceRequest>(`/requests/${id}/complete`, { method: 'POST' }),

  completeWithoutClaim: (id: string, payload: { confirmNoClaim: true; reason?: string }) =>
    request<FieldAllowanceRequest>(`/requests/${id}/complete-without-claim`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  submitBalance: (
    id: string,
    payload: {
      amount?: number;
      paymentMethod?: string;
      referenceNumber?: string;
      paymentProofPath?: string;
      remarks?: string;
    } = {}
  ) =>
    request<FieldAllowanceRequest>(`/requests/${id}/submit-balance`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  confirmBalance: (
    id: string,
    payload: {
      amountReceived?: number;
      receiptDate?: string;
      paymentMethod?: string;
      referenceNumber?: string;
      paymentProofPath?: string;
      remarks?: string;
      idempotencyKey?: string;
    } = {}
  ) =>
    request<FieldAllowanceRequest>(`/requests/${id}/confirm-balance`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  summary: () => request<FieldAllowanceSummary>('/summary'),

  distributions: (
    filters: { search?: string; startDate?: string; endDate?: string; transactionType?: string } = {}
  ) => request<FieldAllowanceDistribution[]>(`/distributions${queryString(filters)}`),
};
