// VRM Enterprise HRMS - Petty Cash Frontend Service
import { getApiBaseUrl } from '../config/api';
import { authService } from './authService';
import type {
  PettyCashAccount,
  PettyCashRequest,
  PettyCashDisbursement,
  PettyCashReceipt,
  PettyCashExpense,
  PettyCashLedgerEntry,
  PettyCashCategory,
  PettyCashAuditLog,
  PettyCashDashboardSummary,
  AssignCustodianPayload,
  ReconcileCustodianPayload,
  CreatePettyCashRequestPayload,
  CeoApprovalPayload,
  DisburseCashPayload,
  ConfirmReceiptPayload,
  AddExpensePayload,
} from '../types/pettyCash';

const API_BASE = `${getApiBaseUrl()}/petty-cash`;
const PETTY_CASH_READ_CACHE_TTL_MS = 60_000;

interface CachedReadEntry<T> {
  data: T;
  expiresAt: number;
}

let activeCustodianCache: CachedReadEntry<PettyCashAccount | null> | null = null;
let inFlightActiveCustodian: Promise<PettyCashAccount | null> | null = null;
const requestsCache = new Map<string, CachedReadEntry<PettyCashRequest[]>>();
const inFlightRequests = new Map<string, Promise<PettyCashRequest[]>>();

function invalidatePettyCashReadCache() {
  activeCustodianCache = null;
  requestsCache.clear();
}

interface ApiResponse<T> {
  success: boolean;
  data: T;
  message?: string;
  error?: string;
  details?: any;
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };

  const url = `${API_BASE}${endpoint}`;
  const response = await authService.authFetch(url, {
    ...options,
    headers,
  });

  const body = (await response.json().catch(() => ({}))) as ApiResponse<T>;

  if (!response.ok) {
    let errorMsg = `Request failed with status ${response.status}`;
    if (typeof body.message === 'string' && body.message.trim()) {
      errorMsg = body.message;
    } else if (typeof body.error === 'string' && body.error.trim()) {
      errorMsg = body.error;
    } else if (body.error && typeof body.error === 'object') {
      const errObj = body.error as any;
      if (Array.isArray(errObj.details) && errObj.details.length > 0) {
        errorMsg = errObj.details.map((d: any) => d.message || d.field).join(', ');
      } else if (typeof errObj.message === 'string') {
        errorMsg = errObj.message;
      }
    } else if (Array.isArray(body.details) && body.details.length > 0) {
      errorMsg = body.details.map((d: any) => d.message || d.field).join(', ');
    }
    throw new Error(errorMsg);
  }

  if (method !== 'GET') {
    invalidatePettyCashReadCache();
  }

  return body.data;
}

export const pettyCashService = {
  // 1. Custodian & Account (60s cache + in-flight deduplication)
  async getActiveCustodianAccount(options?: { force?: boolean }): Promise<PettyCashAccount | null> {
    const now = Date.now();
    if (!options?.force && activeCustodianCache && activeCustodianCache.expiresAt > now) {
      return activeCustodianCache.data;
    }
    if (!options?.force && inFlightActiveCustodian) {
      return inFlightActiveCustodian;
    }
    const promise = request<PettyCashAccount | null>('/custodian/active')
      .then((data) => {
        activeCustodianCache = { data, expiresAt: Date.now() + PETTY_CASH_READ_CACHE_TTL_MS };
        return data;
      })
      .finally(() => {
        if (inFlightActiveCustodian === promise) {
          inFlightActiveCustodian = null;
        }
      });
    inFlightActiveCustodian = promise;
    return promise;
  },

  async getAccountHistory(): Promise<PettyCashAccount[]> {
    return request<PettyCashAccount[]>('/custodian/history');
  },

  async assignCustodian(payload: AssignCustodianPayload): Promise<PettyCashAccount> {
    return request<PettyCashAccount>('/custodian/assign', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async reconcileAndTransferCustodian(payload: ReconcileCustodianPayload): Promise<PettyCashAccount> {
    const physicalCash = Number(payload.physicalCashCounted ?? payload.physicalCashCount ?? 0);
    const body = {
      ...payload,
      physicalCashCount: physicalCash,
      physicalCashCounted: physicalCash,
      transferRemainingBalance: payload.transferRemainingBalance ?? true,
    };
    const result = await request<PettyCashAccount | { previousAccount: PettyCashAccount; newAccount: PettyCashAccount }>(
      '/custodian/reassign',
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    );
    return ((result as any)?.newAccount ?? result) as PettyCashAccount;
  },

  // 2. Fund Requests (60s cache + in-flight deduplication)
  async requestPettyCash(payload: CreatePettyCashRequestPayload): Promise<PettyCashRequest> {
    return request<PettyCashRequest>('/requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async getRequests(filters?: { status?: string; employeeId?: string; force?: boolean }): Promise<PettyCashRequest[]> {
    const params = new URLSearchParams();
    if (filters?.status) params.set('status', filters.status);
    if (filters?.employeeId) params.set('employeeId', filters.employeeId);
    const qs = params.toString();
    const cacheKey = qs || '__ALL__';
    const now = Date.now();

    if (!filters?.force) {
      const cached = requestsCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return cached.data;
      }
      const pending = inFlightRequests.get(cacheKey);
      if (pending) {
        return pending;
      }
    }

    const promise = request<PettyCashRequest[]>(`/requests${qs ? `?${qs}` : ''}`)
      .then((data) => {
        requestsCache.set(cacheKey, { data, expiresAt: Date.now() + PETTY_CASH_READ_CACHE_TTL_MS });
        return data;
      })
      .finally(() => {
        if (inFlightRequests.get(cacheKey) === promise) {
          inFlightRequests.delete(cacheKey);
        }
      });
    inFlightRequests.set(cacheKey, promise);
    return promise;
  },

  async approveRequest(requestId: string, payload: CeoApprovalPayload): Promise<PettyCashRequest> {
    return request<PettyCashRequest>(`/requests/${requestId}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // 3. Disbursements (Accounts)
  async disburseCash(requestId: string, payload: DisburseCashPayload): Promise<PettyCashDisbursement> {
    return request<PettyCashDisbursement>(`/requests/${requestId}/disburse`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async getDisbursements(filters?: { status?: string }): Promise<PettyCashDisbursement[]> {
    const params = new URLSearchParams();
    if (filters?.status) params.set('status', filters.status);
    const qs = params.toString();
    return request<PettyCashDisbursement[]>(`/disbursements${qs ? `?${qs}` : ''}`);
  },

  // 4. Receipt Confirmation (Custodian)
  async confirmCashReceipt(
    payload: ConfirmReceiptPayload
  ): Promise<{ receipt: PettyCashReceipt; newBalance: number }> {
    return request<{ receipt: PettyCashReceipt; newBalance: number }>('/receipts/confirm', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        idempotencyKey: payload.idempotencyKey || `rcp-idem-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
      }),
    });
  },

  // 5. Daily Expenses (Custodian)
  async recordDailyExpense(
    payload: AddExpensePayload
  ): Promise<{ expense: PettyCashExpense; newBalance: number; isLowBalance: boolean }> {
    return request<{ expense: PettyCashExpense; newBalance: number; isLowBalance: boolean }>('/expenses', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        idempotencyKey: payload.idempotencyKey || `exp-idem-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
      }),
    });
  },

  async getExpenses(filters?: {
    categoryId?: string;
    startDate?: string;
    endDate?: string;
    isReversed?: boolean;
    flaggedOnly?: boolean;
  }): Promise<PettyCashExpense[]> {
    const params = new URLSearchParams();
    if (filters?.categoryId) params.set('categoryId', filters.categoryId);
    if (filters?.startDate) params.set('startDate', filters.startDate);
    if (filters?.endDate) params.set('endDate', filters.endDate);
    if (filters?.isReversed !== undefined) params.set('isReversed', String(filters.isReversed));
    if (filters?.flaggedOnly !== undefined) params.set('flaggedOnly', String(filters.flaggedOnly));
    const qs = params.toString();
    return request<PettyCashExpense[]>(`/expenses${qs ? `?${qs}` : ''}`);
  },

  async reverseExpense(
    expenseId: string,
    reason: string
  ): Promise<{ expense: PettyCashExpense; restoredBalance: number }> {
    return request<{ expense: PettyCashExpense; restoredBalance: number }>(`/expenses/${expenseId}/reverse`, {
      method: 'POST',
      body: JSON.stringify({ reason, reversalReason: reason }),
    });
  },

  async resubmitExpense(
    expenseId: string,
    data: { reason: string; billAttachmentUrl?: string; paymentMode?: string }
  ): Promise<{ expense: PettyCashExpense; newBalance: number }> {
    return request<{ expense: PettyCashExpense; newBalance: number }>(`/expenses/${expenseId}/resubmit`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async flagExpense(expenseId: string, reviewNotes?: string): Promise<PettyCashExpense> {
    return request<PettyCashExpense>(`/expenses/${expenseId}/flag`, {
      method: 'POST',
      body: JSON.stringify({ reviewNotes }),
    });
  },

  // 6. Categories
  async getCategories(): Promise<PettyCashCategory[]> {
    const raw = await request<any[]>('/categories');
    return (raw || []).map((c) => ({
      ...c,
      name: c.name || c.category_name || '',
      category_name: c.category_name || c.name || '',
    }));
  },

  async createCategory(categoryName: string, description?: string): Promise<PettyCashCategory> {
    return request<PettyCashCategory>('/categories', {
      method: 'POST',
      body: JSON.stringify({ categoryName, description }),
    });
  },

  // 7. Ledger
  async getLedger(filters?: {
    transactionType?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<PettyCashLedgerEntry[]> {
    const params = new URLSearchParams();
    if (filters?.transactionType) params.set('transactionType', filters.transactionType);
    if (filters?.startDate) params.set('startDate', filters.startDate);
    if (filters?.endDate) params.set('endDate', filters.endDate);
    const qs = params.toString();
    const raw = await request<any[]>(`/ledger${qs ? `?${qs}` : ''}`);
    return (raw || []).map((row, idx) => {
      const txType = String(row.transaction_type || '').toUpperCase();
      const refType = String(row.reference_type || '').toUpperCase();
      const amt = Number(row.amount ?? 0);
      const isCredit =
        txType === 'CREDIT' ||
        txType === 'REVERSAL' ||
        txType === 'CASH_DISBURSEMENT_CREDIT' ||
        txType === 'EXPENSE_REVERSAL_CREDIT';
      const isDebit =
        txType === 'DEBIT' ||
        txType === 'ADJUSTMENT' ||
        txType === 'DAILY_EXPENSE_DEBIT';
      const normalizedType =
        txType === 'CREDIT' && refType === 'RECONCILIATION_ADJUSTMENT'
          ? 'RECONCILIATION_TRANSFER'
          : txType === 'CREDIT'
          ? 'CASH_DISBURSEMENT_CREDIT'
          : txType === 'DEBIT'
          ? 'DAILY_EXPENSE_DEBIT'
          : txType === 'REVERSAL'
          ? 'EXPENSE_REVERSAL_CREDIT'
          : txType === 'ADJUSTMENT'
          ? 'RECONCILIATION_TRANSFER'
          : (row.transaction_type || 'MANUAL_ADJUSTMENT');

      return {
        ...row,
        entry_number: row.entry_number || `PCL-${String(idx + 1).padStart(4, '0')}`,
        transaction_type: normalizedType,
        credit_amount: row.credit_amount != null ? Number(row.credit_amount) : (isCredit ? amt : 0),
        debit_amount: row.debit_amount != null ? Number(row.debit_amount) : (isDebit ? amt : 0),
        running_balance:
          row.running_balance != null
            ? Number(row.running_balance)
            : Number(row.balance_after ?? 0),
      } as PettyCashLedgerEntry;
    });
  },

  // 8. Dashboards & Reports
  async getDashboardSummary(): Promise<PettyCashDashboardSummary> {
    try {
      const [acc, reqs] = await Promise.all([
        this.getActiveCustodianAccount().catch(() => null),
        this.getRequests().catch(() => []),
      ]);
      const availableBalance = Number(acc?.current_balance ?? (acc as any)?.currentBalance ?? 0);
      const totalCashReceived = Number(acc?.total_cash_received ?? (acc as any)?.totalCashReceived ?? 0);
      const totalExpenses = Number(acc?.total_spent ?? (acc as any)?.totalSpent ?? 0);
      const pendingRequestsCount = Array.isArray(reqs)
        ? reqs.filter((r) => r.status === 'PENDING_CEO_APPROVAL').length
        : 0;
      const pendingDisbursementsCount = Array.isArray(reqs)
        ? reqs.filter((r) => r.status === 'APPROVED_BY_CEO').length
        : 0;
      const pendingReceiptsCount = Array.isArray(reqs)
        ? reqs.filter((r) => r.status === 'DISBURSED_PENDING_RECEIPT').length
        : 0;
      const lowBalanceWarning = Boolean(
        acc && availableBalance > 0 && availableBalance <= Number(acc.low_balance_threshold || 1000)
      );

      return {
        activeAccount: acc,
        availableBalance,
        totalCashReceived,
        totalExpenses,
        pendingRequestsCount,
        pendingDisbursementsCount,
        pendingReceiptsCount,
        recentTransactions: [],
        recentExpenses: [],
        lowBalanceWarning,
      };
    } catch {
      return {
        activeAccount: null,
        availableBalance: 0,
        totalCashReceived: 0,
        totalExpenses: 0,
        pendingRequestsCount: 0,
        pendingDisbursementsCount: 0,
        pendingReceiptsCount: 0,
        recentTransactions: [],
        recentExpenses: [],
        lowBalanceWarning: false,
      };
    }
  },

  async getCeoDashboard(): Promise<any> {
    return request<any>('/dashboards/ceo');
  },

  async getReports(params: {
    startDate?: string;
    endDate?: string;
    categoryId?: string;
    employeeId?: string;
  }): Promise<{
    summary: {
      totalCredits: number;
      totalDebits: number;
      availableBalance: number;
      expenseCount: number;
      creditCount: number;
    };
    categoryWise: Record<string, number>;
    dailyBreakdown: Record<string, number>;
    expenses: PettyCashExpense[];
    disbursements: PettyCashDisbursement[];
    ledger: PettyCashLedgerEntry[];
  }> {
    const q = new URLSearchParams();
    if (params.startDate) q.set('startDate', params.startDate);
    if (params.endDate) q.set('endDate', params.endDate);
    if (params.categoryId) q.set('categoryId', params.categoryId);
    if (params.employeeId) q.set('employeeId', params.employeeId);
    const qs = q.toString();
    return request<any>(`/reports/ledger${qs ? `?${qs}` : ''}`);
  },

  // 9. File Upload
  async uploadAttachment(
    file: File,
    entityType: 'REQUEST' | 'DISBURSEMENT' | 'EXPENSE' | 'RECONCILIATION' = 'EXPENSE'
  ): Promise<{ fileUrl: string; originalFileName: string; fileSize: number }> {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = async () => {
        const base64Url = (reader.result as string) || '';
        try {
          const token = authService.getToken();
          const response = await fetch(`${API_BASE}/attachments/upload`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
              fileData: base64Url,
              fileName: file.name,
              fileSize: file.size,
              mimeType: file.type || 'application/octet-stream',
              entityType,
            }),
          });

          if (response.ok) {
            const body = await response.json();
            if (body.data?.fileUrl) {
              resolve(body.data);
              return;
            }
          }
        } catch (err) {
          console.warn('[pettyCashService] Remote attachment upload fallback to local base64:', err);
        }

        // Resilient fallback to direct Base64 Data URL so upload never blocks user
        resolve({
          fileUrl: base64Url,
          originalFileName: file.name,
          fileSize: file.size,
        });
      };

      reader.onerror = () => {
        resolve({
          fileUrl: '',
          originalFileName: file.name,
          fileSize: file.size,
        });
      };

      reader.readAsDataURL(file);
    });
  },
};
