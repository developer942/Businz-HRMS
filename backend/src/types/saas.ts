import type { AccountStatus, PlatformRole, UserRole } from './auth.js';

export type CompanyStatus =
  | 'TRIAL_PENDING'
  | 'TRIAL_ACTIVE'
  | 'TRIAL_EXPIRING'
  | 'TRIAL_EXPIRED'
  | 'ACTIVE'
  | 'GRACE_PERIOD'
  | 'PAYMENT_PENDING'
  | 'SUSPENDED'
  | 'ARCHIVED';

export type MembershipStatus = 'ACTIVE' | 'SUSPENDED' | 'REVOKED';

export type SubscriptionStatus =
  | 'TRIAL_PENDING'
  | 'TRIAL_ACTIVE'
  | 'TRIAL_EXPIRING'
  | 'TRIAL_EXPIRED'
  | 'CONVERTED_TO_PAID'
  | 'ACTIVE'
  | 'EXPIRING'
  | 'GRACE_PERIOD'
  | 'PAYMENT_PENDING'
  | 'SUSPENDED'
  | 'REACTIVATION_PENDING'
  | 'CANCELLED';

export interface CompanyMembershipSummary {
  membershipId: string;
  userId: string;
  companyId: string;
  companyCode: string;
  companyName: string;
  legalName: string;
  displayName: string;
  companyStatus: CompanyStatus;
  isGrandfathered: boolean;
  timezone: string;
  currency: string;
  employeeRecordId?: string;
  employeeCode?: string;
  roleKey: string;
  roleLabel: string;
  role: UserRole;
  departmentAccess?: string;
  branchAccess?: string;
  status: MembershipStatus;
  isBillingAdmin: boolean;
  isDefault: boolean;
  subscriptionStatus?: SubscriptionStatus;
  planCode?: string;
  planName?: string;
  maxEmployees?: number | null;
  enabledModules?: string[];
}

export interface CompanyEntitlementSnapshot {
  companyId: string;
  companyCode: string;
  companyName: string;
  legalName: string;
  displayName: string;
  companyStatus: CompanyStatus;
  isGrandfathered: boolean;
  autoSuspendExempt: boolean;
  timezone: string;
  currency: string;
  subscriptionId?: string;
  subscriptionStatus: SubscriptionStatus;
  planId?: string;
  planCode: string;
  planName: string;
  maxEmployees: number | null;
  maxEmployeesOverride: number | null;
  overrideExpiresAt: string | null;
  trialDays: number | null;
  trialStartAt: string | null;
  trialEndAt: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  gracePeriodDays: number;
  graceEndAt: string | null;
  enabledModules: string[];
}

export interface PlatformUserRecord {
  id: string;
  email: string;
  phone?: string;
  fullName: string;
  passwordHash: string;
  legacyPlainPassword?: string;
  isPlatformSuperAdmin: boolean;
  platformRole: PlatformRole | null;
  mfaEnabled: boolean;
  accountStatus: AccountStatus;
  mustChangePassword: boolean;
  tokenVersion: number;
  lastLoginAt?: string;
  passwordChangedAt?: string;
}

export interface SubscriptionAccessEvaluation {
  allowed: boolean;
  inGracePeriod: boolean;
  effectiveStatus: SubscriptionStatus | CompanyStatus;
  code?: 'SUBSCRIPTION_EXPIRED' | 'TRIAL_EXPIRED' | 'COMPANY_SUSPENDED' | 'COMPANY_ARCHIVED' | 'NO_SUBSCRIPTION';
  message?: string;
  statusCode?: 402 | 403;
  daysRemaining?: number | null;
}

export interface TenantRequestContext {
  companyId: string;
  membershipId?: string;
  platformUserId?: string;
  roleKey: string;
  isGrandfathered: boolean;
  isPlatformSuperAdmin: boolean;
  platformRole: PlatformRole | null;
  subscriptionStatus: string;
  enabledModules: string[];
  companyName?: string;
  timezone?: string;
  currency?: string;
  subscriptionAccess?: SubscriptionAccessEvaluation;
}
