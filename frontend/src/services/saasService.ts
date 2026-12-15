import { authService } from './authService';

const getApiBase = () => (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '');

async function saasRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await authService.authFetch(`${getApiBase()}/saas${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body?.error?.message || `SaaS API error (HTTP ${res.status})`);
    (err as any).status = res.status;
    (err as any).code = body?.error?.code;
    throw err;
  }
  return body.data as T;
}

export interface WorkspaceEntitlements {
  companyId: string;
  companyName: string;
  isGrandfathered: boolean;
  planCode: string;
  planName: string;
  subscriptionStatus: string;
  accessAllowed: boolean;
  inGracePeriod: boolean;
  daysRemaining: number | null;
  trialStartAt: string | null;
  trialEndAt: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  gracePeriodDays: number;
  employeeUsage: {
    activeCount: number;
    maxEmployees: number | null;
    remainingSlots: number | null;
    atOrAboveLimit: boolean;
  };
  enabledModules: string[];
}

export interface PlatformDashboardMetrics {
  totalCompanies: number;
  activeCompanies: number;
  trialCompanies: number;
  expiringTrials: number;
  paidSubscriptions: number;
  expiringSubscriptions: number;
  suspendedCompanies: number;
  pendingPayments: number;
  renewalsDue: number;
  totalActiveEmployees: number;
  verifiedRevenue: number;
  currency: string;
}

export interface SaasCompanySummary {
  id: string;
  companyCode: string;
  name: string;
  legalName: string;
  displayName: string;
  status: string;
  isGrandfathered: boolean;
  timezone: string;
  currency: string;
  planCode: string;
  planName: string;
  subscriptionStatus: string;
  billingCycle: string;
  activeEmployees: number;
  maxEmployees: number | null;
  customPrice?: number | null;
  customDurationDays?: number | null;
  trialDays?: number;
  trialStartAt?: string | null;
  trialEndAt: string | null;
  currentPeriodEnd: string | null;
  daysRemaining?: number | null;
  gracePeriodDays: number;
  ceoEmail?: string | null;
  enabledModulesCount?: number;
  enabledIntegrationsCount?: number;
  createdAt: string | null;
}

export interface RegisterCompanyPayload {
  companyCode: string;
  name: string;
  legalName?: string;
  displayName?: string;
  timezone?: string;
  currency?: string;
  planCode: string;
  startWithTrial: boolean;
  trialDays?: number;
  billingCycle?: 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
  durationDays?: number;
  gracePeriodDays?: number;
  maxEmployeesOverride?: number | null;
  customPrice?: number | null;
  moduleKeys?: string[];
  adminName?: string;
  adminEmail?: string;
  adminPassword?: string;
}

export interface SaasPlanRecord {
  id: string;
  code: string;
  name: string;
  description: string | null;
  maxEmployees: number | null;
  monthlyPrice: number;
  annualPrice: number;
  currency: string;
  defaultTrialDays: number;
  defaultGraceDays: number;
  isCustom: boolean;
  isSystem: boolean;
  isActive: boolean;
  modules: string[];
}

export interface CompanyModuleState {
  moduleKey: string;
  displayName: string;
  category: string;
  isCore: boolean;
  dependsOn: string[];
  isEnabled: boolean;
  source: 'PLAN' | 'OVERRIDE' | 'GRANDFATHERED' | 'NONE';
  reason: string | null;
}

export const saasService = {
  // Workspace / Billing
  getWorkspaceEntitlements: () => saasRequest<WorkspaceEntitlements>('/workspace/entitlements'),
  getBillingStatus: () => saasRequest<{ companyId: string; subscription: any; payments: any[]; availablePlans: SaasPlanRecord[] }>('/billing/status'),
  submitBillingPayment: (payload: {
    planCode: string;
    billingPeriod: 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
    amount: number;
    paymentMethod: string;
    paymentReference: string;
    durationDays?: number;
  }) => saasRequest<any>('/billing/payments', { method: 'POST', body: JSON.stringify(payload) }),

  // Platform Super Admin
  getDashboard: () => saasRequest<PlatformDashboardMetrics>('/dashboard'),
  listCompanies: (search = '', status = 'ALL') =>
    saasRequest<SaasCompanySummary[]>(`/companies?search=${encodeURIComponent(search)}&status=${encodeURIComponent(status)}`),
  getCompanyDetail: (companyId: string) => saasRequest<any>(`/companies/${encodeURIComponent(companyId)}`),
  registerCompany: (payload: RegisterCompanyPayload) => saasRequest<any>('/companies', { method: 'POST', body: JSON.stringify(payload) }),
  updateCompanyDetails: (companyId: string, payload: any) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}`, { method: 'PUT', body: JSON.stringify(payload) }),

  listPlans: (includeInactive = false) => saasRequest<SaasPlanRecord[]>(`/plans?includeInactive=${includeInactive}`),
  upsertPlan: (payload: any) => saasRequest<SaasPlanRecord>('/plans', { method: 'PUT', body: JSON.stringify(payload) }),
  changeCompanyPlan: (companyId: string, payload: any) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/plan`, { method: 'POST', body: JSON.stringify(payload) }),

  getModuleCatalog: () => saasRequest<any[]>('/modules'),
  setCompanyModule: (companyId: string, payload: { moduleKey: string; isEnabled: boolean; reason?: string; autoEnableDependencies?: boolean }) =>
    saasRequest<CompanyModuleState[]>(`/companies/${encodeURIComponent(companyId)}/modules`, { method: 'PUT', body: JSON.stringify(payload) }),
  restoreModuleDefaults: (companyId: string, reason = 'Restored plan defaults') =>
    saasRequest<CompanyModuleState[]>(`/companies/${encodeURIComponent(companyId)}/modules/restore-defaults`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  setEmployeeLimitOverride: (companyId: string, payload: { maxEmployeesOverride: number | null; overrideExpiresAt?: string | null; reason: string }) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/employee-limit-override`, { method: 'POST', body: JSON.stringify(payload) }),

  startTrial: (companyId: string, payload: { planCode: string; trialDays: number; maxEmployeesOverride?: number | null; reason?: string }) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/trial`, { method: 'POST', body: JSON.stringify(payload) }),
  extendTrial: (companyId: string, payload: { extraDays: number; reason: string }) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/trial/extend`, { method: 'POST', body: JSON.stringify(payload) }),

  suspendCompany: (companyId: string, reason: string) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/suspend`, { method: 'POST', body: JSON.stringify({ reason }) }),
  reactivateCompany: (companyId: string, reason: string) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/reactivate`, { method: 'POST', body: JSON.stringify({ reason }) }),

  runLifecycleSweep: () => saasRequest<any>('/lifecycle/run-sweep', { method: 'POST', body: JSON.stringify({}) }),
  runAlertsSweep: () => saasRequest<any>('/alerts/run-sweep', { method: 'POST', body: JSON.stringify({}) }),
  listPayments: (companyId?: string) =>
    saasRequest<any[]>(`/payments${companyId ? `?companyId=${encodeURIComponent(companyId)}` : ''}`),
  verifyPayment: (paymentId: string, action: 'VERIFY' | 'REJECT', reason?: string) =>
    saasRequest<any>(`/payments/${encodeURIComponent(paymentId)}/verify`, { method: 'POST', body: JSON.stringify({ action, reason }) }),
  listAuditLogs: (companyId?: string) =>
    saasRequest<any[]>(`/audit-logs${companyId ? `?companyId=${encodeURIComponent(companyId)}` : ''}`),
};
