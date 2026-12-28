import { authService } from './authService';

const getApiBase = () => (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '');

const DB_UNAVAILABLE_MESSAGE = 'Cannot connect to the database. Please try again.';

export function sanitizeApiErrorMessage(rawMessage: unknown, status?: number, code?: string): string {
  const msg = typeof rawMessage === 'string' ? rawMessage : '';
  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    code === 'DATABASE_UNAVAILABLE' ||
    /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|Failed to fetch|NetworkError|socket hang up|Connection terminated|timeout exceeded when trying to connect|Cannot connect to the database/i.test(
      msg
    )
  ) {
    return DB_UNAVAILABLE_MESSAGE;
  }
  return msg || (status ? `Request failed (HTTP ${status})` : 'Something went wrong. Please try again.');
}

async function saasRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await authService.authFetch(`${getApiBase()}/saas${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    });
  } catch (netErr: any) {
    const err = new Error(sanitizeApiErrorMessage(netErr?.message, 503, 'DATABASE_UNAVAILABLE'));
    (err as any).status = 503;
    (err as any).code = 'DATABASE_UNAVAILABLE';
    throw err;
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const rawCode = body?.error?.code;
    const friendly = sanitizeApiErrorMessage(body?.error?.message, res.status, rawCode);
    const err = new Error(friendly);
    (err as any).status = res.status;
    (err as any).code = friendly === DB_UNAVAILABLE_MESSAGE ? 'DATABASE_UNAVAILABLE' : rawCode;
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
  paymentStatus?: string;
  billingCycle?: string;
  planAmount?: number;
  currency?: string;
  lastPaidDate?: string | null;
  renewalDate?: string | null;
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
    usagePercent?: number | null;
    isNearLimit?: boolean;
    atOrAboveLimit: boolean;
  };
  enabledModules: string[];
  modules?: CompanyModuleState[];
  payments?: any[];
}

export interface PlatformOverviewData {
  kpis: {
    activeCompanies: number;
    trialCompanies: number;
    monthlyRevenue: number;
    paymentsToVerify: number;
    currency: string;
  };
  needsAttention: Array<{
    id: string;
    type: 'TRIAL_ENDING' | 'OVERDUE_PAYMENT' | 'PAYMENT_TO_VERIFY' | 'NEAR_EMPLOYEE_LIMIT' | 'SUSPENDED_COMPANY';
    severity: 'high' | 'medium';
    companyId: string;
    companyName: string;
    title: string;
    subtitle: string;
    actionLabel: string;
    actionTarget: 'company' | 'payments';
    paymentId?: string;
  }>;
  revenueLast6Months: Array<{ month: string; label: string; amount: number; count: number }>;
  newCompaniesLast6Months: Array<{ month: string; label: string; count: number }>;
  recentCompanies: SaasCompanySummary[];
  recentActivity: Array<{
    id: string;
    actorEmail: string;
    action: string;
    targetCompanyId: string | null;
    targetCompanyName: string | null;
    reason: string | null;
    ipAddress: string | null;
    createdAt: string | null;
  }>;
}

export interface SaasCompanySummary {
  id: string;
  companyCode: string;
  name: string;
  legalName: string;
  displayName: string;
  status: string;
  archivedAt?: string | null;
  isArchived?: boolean;
  isGrandfathered: boolean;
  isLegacyPlan?: boolean;
  timezone: string;
  currency: string;
  gstin?: string | null;
  address?: string | null;
  contactPerson?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  planCode: string;
  planName: string;
  planLabel?: string;
  subscriptionStatus: string;
  billingCycle: string;
  amount?: number;
  paymentStatus?: string;
  lastPaidDate?: string | null;
  pendingPaymentsCount?: number;
  activeEmployees: number;
  inactiveEmployees?: number;
  totalEmployees?: number;
  activeLoginUsers?: number;
  totalLoginUsers?: number;
  maxEmployees: number | null;
  customPrice?: number | null;
  customDurationDays?: number | null;
  trialDays?: number;
  trialStartAt?: string | null;
  trialEndAt: string | null;
  currentPeriodStart?: string | null;
  currentPeriodEnd: string | null;
  renewalDate?: string | null;
  daysRemaining?: number | null;
  gracePeriodDays: number;
  ceoName?: string | null;
  ceoEmail?: string | null;
  ceoPhone?: string | null;
  adminEmail?: string | null;
  adminName?: string | null;
  lastActiveAt?: string | null;
  enabledModulesCount?: number;
  enabledIntegrationsCount?: number;
  createdAt: string | null;
}

export interface RegisterCompanyPayload {
  companyCode: string;
  name: string;
  legalName?: string;
  displayName?: string;
  gstin?: string;
  address?: string;
  contactPerson?: string;
  contactEmail?: string;
  contactPhone?: string;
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
  adminPhone?: string;
  sendInviteLink?: boolean;
  idempotencyKey?: string;
  payment?: {
    status: 'PAID' | 'NOT_PAID';
    amount?: number;
    paymentDate?: string;
    paymentMethod?: string;
    paymentReference?: string;
    proofFilename?: string;
    proofUrl?: string;
  };
}

export interface RenewalPreviewData {
  companyId: string;
  companyName: string;
  planCode: string;
  planName: string;
  billingPeriod: 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
  durationDays: number;
  currentPeriodEnd: string | null;
  newPeriodStart: string;
  newPeriodEnd: string;
  isExtendingFromCurrentEnd: boolean;
  expectedAmount: number;
  currency: string;
}

export interface PlanUpdateImpactOverride {
  companyId: string;
  companyCode: string;
  companyName: string;
  moduleKey: string;
  displayName: string;
  isEnabled: boolean;
  reason: string | null;
}

export interface PlanUpdateImpactPreview {
  planId: string;
  planCode: string;
  planName: string;
  affectedCompaniesCount: number;
  affectedCompanies: Array<{
    companyId: string;
    companyCode: string;
    companyName: string;
    status: string;
    overridesCount: number;
  }>;
  keptOverrides: PlanUpdateImpactOverride[];
  modulesTurningOn: Array<{ moduleKey: string; displayName: string }>;
  modulesTurningOff: Array<{ moduleKey: string; displayName: string }>;
  vrmProtected: boolean;
}

export interface SaasPlanRecord {
  id: string;
  code: string;
  name: string;
  description: string | null;
  maxEmployees: number | null;
  monthlyPrice: number;
  annualPrice: number;
  priceNotSet: boolean;
  assignedCompaniesCount: number;
  currency: string;
  defaultTrialDays: number;
  defaultGraceDays: number;
  isCustom: boolean;
  isSystem: boolean;
  isActive: boolean;
  modules: string[];
  propagationSummary?: {
    appliedToExistingCompanies: boolean;
    updatedCompaniesCount: number;
    keptOverridesCount: number;
  };
}

export interface CompanyModuleState {
  moduleKey: string;
  displayName: string;
  category: string;
  description?: string | null;
  isCore: boolean;
  dependsOn: string[];
  isEnabled: boolean;
  source: 'PLAN' | 'OVERRIDE' | 'GRANDFATHERED' | 'NONE';
  reason: string | null;
}

export interface SystemJobDescriptor {
  jobKey: 'subscription_lifecycle_sweep' | 'renewal_alerts_sweep';
  name: string;
  description: string;
  scheduleLabel: string;
  lastRunAt: string | null;
  lastCompletedAt: string | null;
  lastStatus: 'IDLE' | 'RUNNING' | 'SUCCESS' | 'FAILED';
  lastTriggeredBy: string | null;
  lastSummary: Record<string, unknown>;
  lastError: string | null;
}

export interface SuperAdminSecuritySettings {
  email: string;
  totpEnabled: boolean;
  totpVerifiedAt: string | null;
  backupCodesRemaining: number;
  sessionTimeoutMinutes: number;
  privacyEnforcement: {
    employeeSalaryHidden: boolean;
    bankDetailsHidden: boolean;
    documentsHidden: boolean;
    gpsLocationHidden: boolean;
  };
}

export interface AlertRuleConfig {
  milestoneDays: number;
  isActive: boolean;
  channels: string[];
}

export const saasService = {
  // Workspace / Billing
  getWorkspaceEntitlements: () => saasRequest<WorkspaceEntitlements>('/workspace/entitlements'),
  getBillingStatus: () =>
    saasRequest<{ companyId: string; subscription: any; payments: any[]; availablePlans: SaasPlanRecord[] }>('/billing/status'),
  submitBillingPayment: (payload: {
    planCode: string;
    billingPeriod: 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
    amount: number;
    paymentMethod: string;
    paymentReference: string;
    durationDays?: number;
  }) => saasRequest<any>('/billing/payments', { method: 'POST', body: JSON.stringify(payload) }),

  // Platform Super Admin — Overview & Companies
  getOverview: () => saasRequest<PlatformOverviewData>('/overview'),
  listCompanies: (search = '', status = 'ALL') =>
    saasRequest<SaasCompanySummary[]>(`/companies?search=${encodeURIComponent(search)}&status=${encodeURIComponent(status)}`),
  getCompanyDetail: (companyId: string) => saasRequest<any>(`/companies/${encodeURIComponent(companyId)}`),
  registerCompany: (payload: RegisterCompanyPayload) =>
    saasRequest<any>('/companies', { method: 'POST', body: JSON.stringify(payload) }),
  updateCompanyDetails: (companyId: string, payload: any) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}`, { method: 'PUT', body: JSON.stringify(payload) }),

  // Plans
  listPlans: (includeInactive = true) => saasRequest<SaasPlanRecord[]>(`/plans?includeInactive=${includeInactive}`),
  previewPlanImpact: (planCode: string, moduleKeys: string[]) =>
    saasRequest<PlanUpdateImpactPreview>(`/plans/${encodeURIComponent(planCode)}/impact-preview`, {
      method: 'POST',
      body: JSON.stringify({ moduleKeys }),
    }),
  upsertPlan: (payload: any) => saasRequest<SaasPlanRecord>('/plans', { method: 'PUT', body: JSON.stringify(payload) }),
  changeCompanyPlan: (companyId: string, payload: any) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/plan`, { method: 'POST', body: JSON.stringify(payload) }),

  // Modules
  getModuleCatalog: () => saasRequest<any[]>('/modules'),
  setCompanyModule: (
    companyId: string,
    payload: { moduleKey: string; isEnabled: boolean; reason?: string; autoEnableDependencies?: boolean }
  ) =>
    saasRequest<CompanyModuleState[]>(`/companies/${encodeURIComponent(companyId)}/modules`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  restoreModuleDefaults: (companyId: string, reason = 'Restored plan defaults') =>
    saasRequest<CompanyModuleState[]>(`/companies/${encodeURIComponent(companyId)}/modules/restore-defaults`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  // Employee limits & lifecycle
  setEmployeeLimitOverride: (
    companyId: string,
    payload: { maxEmployeesOverride: number | null; overrideExpiresAt?: string | null; reason: string }
  ) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/employee-limit-override`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  startTrial: (
    companyId: string,
    payload: { planCode: string; trialDays: number; maxEmployeesOverride?: number | null; reason?: string; allowRepeatTrialOverride?: boolean }
  ) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/trial`, { method: 'POST', body: JSON.stringify(payload) }),
  extendTrial: (companyId: string, payload: { extraDays: number; reason: string }) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/trial/extend`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  suspendCompany: (companyId: string, reason: string) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/suspend`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  reactivateCompany: (companyId: string, reason: string) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/reactivate`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  archiveCompany: (companyId: string, reason: string) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/archive`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  restoreCompany: (companyId: string, reason: string) =>
    saasRequest<any>(`/companies/${encodeURIComponent(companyId)}/restore`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  previewRenewal: (
    companyId: string,
    params?: { billingPeriod?: 'MONTHLY' | 'ANNUAL' | 'CUSTOM'; durationDays?: number; planCode?: string }
  ) => {
    const qs = new URLSearchParams();
    if (params?.billingPeriod) qs.set('billingPeriod', params.billingPeriod);
    if (params?.durationDays) qs.set('durationDays', String(params.durationDays));
    if (params?.planCode) qs.set('planCode', params.planCode);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return saasRequest<RenewalPreviewData>(`/companies/${encodeURIComponent(companyId)}/renew-preview${suffix}`);
  },
  renewCompany: (
    companyId: string,
    payload: {
      planCode?: string;
      billingPeriod: 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
      durationDays?: number;
      amount: number;
      paymentDate?: string;
      paymentMethod: string;
      paymentReference: string;
      proofFilename?: string;
      proofUrl?: string;
      idempotencyKey?: string;
      reason?: string;
    }
  ) =>
    saasRequest<{ payment: any; preview: RenewalPreviewData }>(
      `/companies/${encodeURIComponent(companyId)}/renew`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  resendCompanyInvite: (companyId: string) =>
    saasRequest<{ email: string; invitePath: string; expiresAt: string }>(
      `/companies/${encodeURIComponent(companyId)}/invites/resend`,
      { method: 'POST', body: JSON.stringify({}) }
    ),

  // Payments
  listPayments: (params?: { companyId?: string; tab?: 'TO_VERIFY' | 'APPROVED' | 'REJECTED' | 'OVERDUE' }) => {
    const qs = new URLSearchParams();
    if (params?.companyId) qs.set('companyId', params.companyId);
    if (params?.tab) qs.set('tab', params.tab);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return saasRequest<any[]>(`/payments${suffix}`);
  },
  recordPayment: (payload: {
    companyId: string;
    planCode: string;
    billingPeriod: 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
    amount: number;
    paymentDate?: string;
    paymentMethod: string;
    paymentReference: string;
    proofFilename?: string;
    proofUrl?: string;
    periodStart?: string;
    periodEnd?: string;
    verifyImmediately?: boolean;
    reason?: string;
  }) => saasRequest<any>('/payments/record', { method: 'POST', body: JSON.stringify(payload) }),
  verifyPayment: (paymentId: string, action: 'VERIFY' | 'REJECT', reason?: string) =>
    saasRequest<any>(`/payments/${encodeURIComponent(paymentId)}/verify`, {
      method: 'POST',
      body: JSON.stringify({ action, reason }),
    }),

  // Activity Log
  listAuditLogs: (params?: { companyId?: string; action?: string; search?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.companyId) qs.set('companyId', params.companyId);
    if (params?.action && params.action !== 'ALL') qs.set('action', params.action);
    if (params?.search) qs.set('search', params.search);
    if (params?.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return saasRequest<any[]>(`/audit-logs${suffix}`);
  },

  // Settings — System Jobs, Security (2FA + Session Timeout), Alert Rules
  listSystemJobs: () => saasRequest<SystemJobDescriptor[]>('/system-jobs'),
  runSystemJob: (jobKey: 'subscription_lifecycle_sweep' | 'renewal_alerts_sweep') =>
    saasRequest<SystemJobDescriptor>(`/system-jobs/${encodeURIComponent(jobKey)}/run`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  getSecuritySettings: () => saasRequest<SuperAdminSecuritySettings>('/security'),
  setup2fa: () =>
    saasRequest<{ secret: string; otpauthUri: string; issuer: string; account: string }>('/security/2fa/setup', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  confirm2fa: (code: string) =>
    saasRequest<{ totpEnabled: boolean; backupCodes: string[] }>('/security/2fa/confirm', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  disable2fa: (code: string, reason: string) =>
    saasRequest<{ totpEnabled: boolean }>('/security/2fa/disable', {
      method: 'POST',
      body: JSON.stringify({ code, reason }),
    }),
  updateSessionTimeout: (sessionTimeoutMinutes: number) =>
    saasRequest<{ sessionTimeoutMinutes: number }>('/security/session-timeout', {
      method: 'PUT',
      body: JSON.stringify({ sessionTimeoutMinutes }),
    }),
  listAlertRules: () => saasRequest<AlertRuleConfig[]>('/alert-rules'),
  updateAlertRules: (rules: AlertRuleConfig[], reason = 'Updated renewal alert rules') =>
    saasRequest<AlertRuleConfig[]>('/alert-rules', {
      method: 'PUT',
      body: JSON.stringify({ rules, reason }),
    }),

  // Platform-wide Dynamic Statutory Payroll Settings (Super Admin write, append-only history)
  getStatutorySettings: (params?: { asOf?: string; month?: number; year?: number }) => {
    const qs = new URLSearchParams();
    if (params?.asOf) qs.set('asOf', params.asOf);
    if (params?.month) qs.set('month', String(params.month));
    if (params?.year) qs.set('year', String(params.year));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return saasRequest<{
      asOfDate: string;
      effectiveValues: Record<string, number>;
      effectiveRecords: Record<string, any>;
      history: any[];
    }>(`/statutory-settings${suffix}`);
  },
  createStatutorySetting: (payload: {
    settingKey: string;
    label?: string;
    value: number;
    unit?: 'PERCENT' | 'INR' | 'NUMBER';
    effectiveFrom: string;
    notes?: string;
  }) =>
    saasRequest<{
      created: any;
      asOfDate: string;
      effectiveValues: Record<string, number>;
      effectiveRecords: Record<string, any>;
      history: any[];
    }>('/statutory-settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Call Tracking Usage Counts Only (Super Admin — never phone numbers or call details)
  getCompanyCallTrackingUsage: (companyId: string) =>
    saasRequest<{
      companyId: string;
      moduleEnabled: boolean;
      activeDevicesCount: number;
      consentedEmployeesCount: number;
      totalSyncedCallsCount: number;
      callsLast30DaysCount: number;
      lastSyncAt: string | null;
      retentionDays: number;
      retentionPreview: {
        autoDeleteEnabled: boolean;
        mode: 'DRY_RUN_ONLY' | 'AUTO_DELETE_ENABLED';
        wouldDeleteCallLogs: number;
        wouldDeleteCallNotes: number;
        cutoffUtc: string;
      };
    }>(`/companies/${encodeURIComponent(companyId)}/call-tracking-usage`),

  // Biometric (ADMS) Machine Inventory (Status & Last Contact Only; NO employee punches)
  listBiometricDevices: () =>
    saasRequest<{
      summary: {
        totalActiveDevices: number;
        enabledDevices: number;
        disabledDevices: number;
        releasedDevices: number;
        companiesWithDevices: number;
      };
      devices: Array<{
        id: string;
        companyId: string;
        companyName: string;
        companyCode: string;
        moduleEnabled: boolean;
        serialNumber: string;
        deviceName: string;
        deviceModel: string;
        status: 'ENABLED' | 'DISABLED' | 'RELEASED';
        isEnabled: boolean;
        lastContactAt: string | null;
        releasedAt: string | null;
        releasedBy: string | null;
        releaseReason: string | null;
        createdAt: string;
      }>;
      releaseHistory: Array<{
        id: string;
        deviceId: string | null;
        serialNumber: string;
        deviceName: string;
        previousCompanyId: string;
        previousCompanyName: string;
        releasedBy: string;
        releaseReason: string;
        releasedAt: string;
      }>;
    }>('/biometric-devices'),

  releaseBiometricDeviceSerial: (deviceId: string, reason: string) =>
    saasRequest<{
      releaseId: string;
      deviceId: string;
      serialNumber: string;
      deviceName: string;
      previousCompanyId: string;
      releasedBy: string;
      releaseReason: string;
      releasedAt: string;
    }>(`/biometric-devices/${encodeURIComponent(deviceId)}/release`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
};
