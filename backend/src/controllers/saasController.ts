import { NextFunction, Request, Response } from 'express';
import { query } from '../config/database.js';
import { normalizeBillingPeriod } from '../utils/billingDates.js';
import { tenantRepository } from '../repositories/tenantRepository.js';
import { subscriptionPlanService } from '../services/subscriptionPlanService.js';
import { moduleEntitlementService } from '../services/moduleEntitlementService.js';
import { employeeLimitService } from '../services/employeeLimitService.js';
import { subscriptionLifecycleService } from '../services/subscriptionLifecycleService.js';
import { renewalAlertService } from '../services/renewalAlertService.js';
import { subscriptionPaymentService } from '../services/subscriptionPaymentService.js';
import { computeCompanyPaymentStatus, platformPortalService } from '../services/platformPortalService.js';
import { saasSystemJobsService, type SaasSystemJobKey } from '../services/saasSystemJobsService.js';
import { superAdminSecurityService } from '../services/superAdminSecurityService.js';
import { statutorySettingsRepository } from '../repositories/statutorySettingsRepository.js';
import { getPayrollMonthEndDateIso, resolveStatutorySettingsAsOf } from '../services/statutoryFormulaEngine.js';
import { callTrackingRepository } from '../repositories/callTrackingRepository.js';
import { previewCallTrackingRetention } from '../services/callTrackingRetentionService.js';
import {
  BiometricAdmsError,
  biometricAdmsRepository,
} from '../repositories/biometricAdmsRepository.js';
import { releaseAdmsSerialSchema } from '../validators/biometricAdmsValidators.js';

function actorFromReq(req: Request) {
  const ipAddress = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || null;
  return {
    userId: req.user?.platformUserId || null,
    email: req.user?.email || 'platform-admin@businz.com',
    ipAddress,
  };
}

export class SaasController {
  // ---- Public / Authenticated Workspace Entitlements ----
  async getWorkspaceEntitlements(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const companyId = req.tenant?.companyId || req.user?.company_id || 'company-a';
      const [snapshot, usage, modules, payments] = await Promise.all([
        tenantRepository.getCompanyEntitlementSnapshot(companyId),
        employeeLimitService.getUsageSummary(companyId),
        moduleEntitlementService.getCompanyEffectiveModules(companyId),
        subscriptionPaymentService.listPayments(companyId).catch(() => []),
      ]);

      if (!snapshot) {
        res.status(404).json({
          success: false,
          error: { code: 'COMPANY_NOT_FOUND', message: 'Company entitlement snapshot not found.', details: [] },
        });
        return;
      }

      const access = tenantRepository.evaluateSubscriptionAccess(snapshot, { allowRenewalRoutes: false });
      const [planRec, subMetaRes] = await Promise.all([
        subscriptionPlanService.getPlanByCode(snapshot.planCode).catch(() => null),
        query(
          `SELECT cs.billing_period, cs.locked_monthly_price, cs.locked_annual_price, cs.custom_price, cs.metadata
           FROM public.company_subscriptions cs
           WHERE cs.company_id = $1
           LIMIT 1`,
          [companyId]
        ).catch(() => ({ rows: [] as any[] })),
      ]);
      const subRow = subMetaRes.rows[0] || {};
      const billingCycle = String(subRow.billing_period || (snapshot.isGrandfathered ? 'LEGACY' : 'MONTHLY')).toUpperCase();
      const lockedMonthly = subRow.locked_monthly_price !== null && subRow.locked_monthly_price !== undefined ? Number(subRow.locked_monthly_price) : null;
      const lockedAnnual = subRow.locked_annual_price !== null && subRow.locked_annual_price !== undefined ? Number(subRow.locked_annual_price) : null;
      const customPrice = subRow.custom_price !== null && subRow.custom_price !== undefined ? Number(subRow.custom_price) : null;
      const planAmount = snapshot.isGrandfathered
        ? 0
        : customPrice !== null && customPrice > 0
          ? customPrice
          : billingCycle === 'ANNUAL'
            ? (lockedAnnual ?? (planRec ? planRec.annualPrice : 0))
            : (lockedMonthly ?? (planRec ? planRec.monthlyPrice : 0));
      const pendingPaymentsCount = (payments || []).filter((p: any) => p.status === 'PAYMENT_PENDING').length;
      const approvedPayments = (payments || []).filter((p: any) => p.status === 'PAYMENT_VERIFIED' || p.status === 'RENEWAL_APPROVED');
      const lastPaidDate = approvedPayments[0]?.payment_date || approvedPayments[0]?.verified_at || approvedPayments[0]?.created_at || null;
      const initialPaymentStatus = subRow.metadata?.initialPaymentStatus || null;
      const paymentStatus = computeCompanyPaymentStatus({
        isGrandfathered: snapshot.isGrandfathered,
        companyStatus: snapshot.companyStatus,
        subscriptionStatus: access.effectiveStatus,
        daysRemaining: access.daysRemaining ?? null,
        pendingPaymentsCount,
        approvedPaymentsCount: approvedPayments.length,
        initialPaymentStatus,
      });
      res.json({
        success: true,
        data: {
          companyId: snapshot.companyId,
          companyName: snapshot.displayName || snapshot.companyName,
          isGrandfathered: snapshot.isGrandfathered,
          planCode: snapshot.planCode,
          planName: snapshot.isGrandfathered ? 'Legacy plan' : snapshot.planName,
          subscriptionStatus: access.effectiveStatus,
          paymentStatus,
          billingCycle,
          planAmount,
          currency: snapshot.currency || 'INR',
          lastPaidDate,
          renewalDate: snapshot.currentPeriodEnd || snapshot.trialEndAt || null,
          accessAllowed: access.allowed,
          inGracePeriod: access.inGracePeriod,
          daysRemaining: access.daysRemaining ?? null,
          trialStartAt: snapshot.trialStartAt,
          trialEndAt: snapshot.trialEndAt,
          currentPeriodStart: snapshot.currentPeriodStart,
          currentPeriodEnd: snapshot.currentPeriodEnd,
          gracePeriodDays: snapshot.gracePeriodDays,
          employeeUsage: usage,
          enabledModules: snapshot.enabledModules,
          modules,
          payments,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  // ---- Company Billing / Manual Renewal Submission ----
  async getBillingStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const companyId = req.tenant?.companyId || req.user?.company_id || 'company-a';
      const [snapshot, payments, plans] = await Promise.all([
        tenantRepository.getCompanyEntitlementSnapshot(companyId),
        subscriptionPaymentService.listPayments(companyId),
        subscriptionPlanService.listPlans(false),
      ]);
      res.json({
        success: true,
        data: {
          companyId,
          subscription: snapshot,
          payments,
          availablePlans: plans.filter((p) => p.code !== 'GRANDFATHERED_VRM'),
        },
      });
    } catch (err) {
      next(err);
    }
  }

  async submitBillingPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const companyId = req.tenant?.companyId || req.user?.company_id || 'company-a';
      const role = String(req.user?.role || '').toUpperCase();
      const isPrivileged = role === 'CEO' || role === 'SUPER ADMIN' || role === 'HR MANAGER' || role === 'FINANCE MANAGER' || req.user?.isPlatformSuperAdmin;
      if (!isPrivileged) {
        res.status(403).json({
          success: false,
          error: { code: 'BILLING_PERMISSION_REQUIRED', message: 'Only authorized billing administrators, CEO, or HR/Finance managers may submit renewal payments.', details: [] },
        });
        return;
      }

      const { planCode, billingPeriod, amount, currency, paymentMethod, paymentReference, durationDays, idempotencyKey } = req.body || {};
      const payment = await subscriptionPaymentService.submitManualPayment(companyId, {
        planCode,
        billingPeriod: normalizeBillingPeriod(billingPeriod, 'MONTHLY'),
        amount: Number(amount),
        currency,
        paymentMethod: paymentMethod || 'BANK_TRANSFER',
        paymentReference,
        durationDays: durationDays ? Number(durationDays) : undefined,
        idempotencyKey,
        submittedBy: req.user?.email || req.user?.employeeId || 'company-billing-admin',
      });

      res.status(201).json({
        success: true,
        message: 'Renewal payment recorded as PAYMENT_PENDING. Workspace access will reactivate once verified by a BUSINZ Platform Super Administrator.',
        data: payment,
      });
    } catch (err) {
      next(err);
    }
  }

  // ---- Platform Super Admin: Plans ----
  async listPlans(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const includeInactive = req.query.includeInactive === 'true';
      const plans = await subscriptionPlanService.listPlans(includeInactive);
      res.json({ success: true, data: plans });
    } catch (err) {
      next(err);
    }
  }

  async previewPlanImpact(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const planCode = String(req.params.planCode || req.body?.code || '').trim();
      const moduleKeys = Array.isArray(req.body?.moduleKeys) ? req.body.moduleKeys : undefined;
      const preview = await subscriptionPlanService.getPlanUpdateImpactPreview(planCode, moduleKeys);
      res.json({ success: true, data: preview });
    } catch (err) {
      next(err);
    }
  }

  async upsertPlan(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const plan = await subscriptionPlanService.upsertPlan(req.body || {}, {
        userId: actor.userId,
        email: actor.email,
        reason: req.body?.reason,
        ipAddress: actor.ipAddress,
      });
      res.json({ success: true, data: plan });
    } catch (err) {
      next(err);
    }
  }

  async changeCompanyPlan(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const companyId = String(req.params.companyId);
      await subscriptionPlanService.changeCompanyPlan(companyId, {
        ...(req.body || {}),
        actorUserId: actor.userId,
        actorEmail: actor.email,
        ipAddress: actor.ipAddress,
      });
      const snapshot = await tenantRepository.getCompanyEntitlementSnapshot(companyId);
      res.json({ success: true, data: snapshot });
    } catch (err) {
      next(err);
    }
  }

  // ---- Platform Super Admin: Dynamic Modules ----
  async getModuleCatalog(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const catalog = await moduleEntitlementService.getCatalog();
      res.json({ success: true, data: catalog });
    } catch (err) {
      next(err);
    }
  }

  async getCompanyModules(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const modules = await moduleEntitlementService.getCompanyEffectiveModules(String(req.params.companyId));
      res.json({ success: true, data: modules });
    } catch (err) {
      next(err);
    }
  }

  async setCompanyModule(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const { moduleKey, isEnabled, reason, autoEnableDependencies } = req.body || {};
      const modules = await moduleEntitlementService.setCompanyModule(
        String(req.params.companyId),
        moduleKey,
        Boolean(isEnabled),
        {
          userId: actor.userId,
          email: actor.email,
          reason,
          autoEnableDependencies: Boolean(autoEnableDependencies),
          ipAddress: actor.ipAddress,
        }
      );
      res.json({ success: true, data: modules });
    } catch (err) {
      next(err);
    }
  }

  async restoreCompanyModuleDefaults(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const modules = await moduleEntitlementService.restorePlanDefaults(String(req.params.companyId), {
        userId: actor.userId,
        email: actor.email,
        reason: req.body?.reason,
        ipAddress: actor.ipAddress,
      });
      res.json({ success: true, data: modules });
    } catch (err) {
      next(err);
    }
  }

  // ---- Platform Super Admin: Employee Limit Override ----
  async setEmployeeLimitOverride(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const { maxEmployeesOverride, overrideExpiresAt, reason } = req.body || {};
      const summary = await employeeLimitService.setEmployeeLimitOverride(String(req.params.companyId), {
        maxEmployeesOverride: maxEmployeesOverride === null ? null : Number(maxEmployeesOverride),
        overrideExpiresAt: overrideExpiresAt || null,
        reason: reason || 'Super Admin employee limit override',
        actorUserId: actor.userId,
        actorEmail: actor.email,
        ipAddress: actor.ipAddress,
      });
      res.json({ success: true, data: summary });
    } catch (err) {
      next(err);
    }
  }

  // ---- Platform Super Admin: Free Trial & Lifecycle ----
  async startCompanyTrial(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const trial = await subscriptionLifecycleService.startCompanyTrial(String(req.params.companyId), {
        ...(req.body || {}),
        actorUserId: actor.userId,
        actorEmail: actor.email,
        ipAddress: actor.ipAddress,
      });
      res.status(201).json({ success: true, data: trial });
    } catch (err) {
      next(err);
    }
  }

  async extendCompanyTrial(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const trial = await subscriptionLifecycleService.extendTrial(String(req.params.companyId), {
        extraDays: Number(req.body?.extraDays),
        reason: String(req.body?.reason || ''),
        actorUserId: actor.userId,
        actorEmail: actor.email,
        ipAddress: actor.ipAddress,
      });
      res.json({ success: true, data: trial });
    } catch (err) {
      next(err);
    }
  }

  async suspendOrReactivateCompany(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const companyId = String(req.params.companyId);
      const action = req.path.endsWith('/suspend') ? 'SUSPEND' : 'REACTIVATE';
      await subscriptionLifecycleService.suspendOrReactivateCompany(companyId, action, {
        userId: actor.userId,
        email: actor.email,
        reason: String(req.body?.reason || `${action} via Super Admin`),
        ipAddress: actor.ipAddress,
      });
      res.json({ success: true, companyId, action });
    } catch (err) {
      next(err);
    }
  }

  async archiveOrRestoreCompany(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const companyId = String(req.params.companyId);
      const action = req.path.endsWith('/archive') ? 'ARCHIVE' : 'RESTORE';
      const result = await subscriptionLifecycleService.archiveOrRestoreCompany(companyId, action, {
        userId: actor.userId,
        email: actor.email,
        reason: String(req.body?.reason || `${action} via Super Admin`),
        ipAddress: actor.ipAddress,
      });
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  async previewCompanyRenewal(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const companyId = String(req.params.companyId);
      const billingPeriod = typeof req.query.billingPeriod === 'string'
        ? normalizeBillingPeriod(req.query.billingPeriod)
        : undefined;
      const durationDays = typeof req.query.durationDays === 'string' && Number(req.query.durationDays) > 0
        ? Number(req.query.durationDays)
        : undefined;
      const planCode = typeof req.query.planCode === 'string' && req.query.planCode.trim()
        ? req.query.planCode.trim().toUpperCase()
        : undefined;
      const preview = await subscriptionPaymentService.previewRenewal(companyId, {
        billingPeriod,
        durationDays,
        planCode,
      });
      res.json({ success: true, data: preview });
    } catch (err) {
      next(err);
    }
  }

  async renewCompanySubscription(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const companyId = String(req.params.companyId);
      const {
        planCode,
        billingPeriod,
        durationDays,
        amount,
        currency,
        paymentDate,
        paymentMethod,
        paymentReference,
        proofUrl,
        proofFilename,
        idempotencyKey,
        reason,
      } = req.body || {};
      const result = await subscriptionPaymentService.renewCompanySubscription(companyId, {
        planCode,
        billingPeriod: normalizeBillingPeriod(billingPeriod, 'MONTHLY'),
        durationDays: durationDays ? Number(durationDays) : undefined,
        amount: Number(amount),
        currency,
        paymentDate: paymentDate || null,
        paymentMethod: paymentMethod || 'BANK_TRANSFER',
        paymentReference,
        proofUrl: proofUrl || null,
        proofFilename: proofFilename || null,
        idempotencyKey,
        reason,
        actorUserId: actor.userId,
        actorEmail: actor.email,
        ipAddress: actor.ipAddress,
      });
      res.status(201).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  async resendCompanyAdminInvite(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const companyId = String(req.params.companyId);
      const invite = await platformPortalService.resendCompanyAdminInvite(companyId, actor);
      res.status(201).json({ success: true, data: invite });
    } catch (err) {
      next(err);
    }
  }

  async runLifecycleSweep(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const allowClockOverride = process.env.NODE_ENV !== 'production';
      const nowUtc = allowClockOverride && req.body?.nowUtc ? new Date(req.body.nowUtc) : new Date();
      const result = await subscriptionLifecycleService.evaluateAndTransitionSubscriptions(nowUtc);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  // ---- Platform Super Admin: Renewal Alerts ----
  async listAlertRules(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const rules = await renewalAlertService.listAlertRules();
      res.json({ success: true, data: rules });
    } catch (err) {
      next(err);
    }
  }

  async updateAlertRules(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const rules = await renewalAlertService.updateAlertRules(req.body?.rules || [], {
        userId: actor.userId,
        email: actor.email,
        reason: req.body?.reason,
      });
      res.json({ success: true, data: rules });
    } catch (err) {
      next(err);
    }
  }

  async runRenewalAlertsSweep(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const allowClockOverride = process.env.NODE_ENV !== 'production';
      const nowUtc = allowClockOverride && req.body?.nowUtc ? new Date(req.body.nowUtc) : new Date();
      const result = await renewalAlertService.processDueRenewalAlerts(nowUtc);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  // ---- Platform Super Admin: Payments & Reactivation ----
  async listPayments(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const companyId = typeof req.query.companyId === 'string' ? req.query.companyId : undefined;
      const tab = typeof req.query.tab === 'string' ? req.query.tab : undefined;
      const payments = await subscriptionPaymentService.listPayments(companyId, tab);
      res.json({ success: true, data: payments });
    } catch (err) {
      next(err);
    }
  }

  async recordPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const {
        companyId,
        planCode,
        billingPeriod,
        amount,
        currency,
        paymentDate,
        paymentMethod,
        paymentReference,
        durationDays,
        proofUrl,
        proofFilename,
        periodStart,
        periodEnd,
        verifyImmediately,
        reason,
      } = req.body || {};
      const payment = await subscriptionPaymentService.recordAdminPayment(String(companyId || ''), {
        planCode,
        billingPeriod: normalizeBillingPeriod(billingPeriod, 'MONTHLY'),
        amount: Number(amount),
        currency,
        paymentDate: paymentDate || null,
        paymentMethod: paymentMethod || 'BANK_TRANSFER',
        paymentReference,
        durationDays: durationDays ? Number(durationDays) : undefined,
        proofUrl: proofUrl || null,
        proofFilename: proofFilename || null,
        periodStart: periodStart || null,
        periodEnd: periodEnd || null,
        submittedBy: actor.email,
        actorUserId: actor.userId,
        verifyImmediately: Boolean(verifyImmediately),
        reason,
        ipAddress: actor.ipAddress,
      });
      res.status(201).json({ success: true, data: payment });
    } catch (err) {
      next(err);
    }
  }

  async verifyPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const action = req.body?.action === 'REJECT' ? 'REJECT' : 'VERIFY';
      const updated = await subscriptionPaymentService.verifyPaymentAndReactivate(String(req.params.paymentId), {
        action,
        verifiedBy: actor.email,
        verifiedUserId: actor.userId,
        reason: req.body?.reason,
        ipAddress: actor.ipAddress,
      });
      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }

  async listAuditLogs(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const companyId = typeof req.query.companyId === 'string' ? req.query.companyId : undefined;
      const action = typeof req.query.action === 'string' ? req.query.action : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 200;
      const logs = await platformPortalService.listAuditLogs(companyId, action, search, limit);
      res.json({ success: true, data: logs });
    } catch (err) {
      next(err);
    }
  }

  async getOverview(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const overview = await platformPortalService.getOverviewData();
      res.json({ success: true, data: overview });
    } catch (err) {
      next(err);
    }
  }

  async getDashboard(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const metrics = await platformPortalService.getDashboardMetrics();
      res.json({ success: true, data: metrics });
    } catch (err) {
      next(err);
    }
  }

  // ---- Platform Super Admin: System Jobs ----
  async listSystemJobs(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const jobs = await saasSystemJobsService.listJobs();
      res.json({ success: true, data: jobs });
    } catch (err) {
      next(err);
    }
  }

  async runSystemJob(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const jobKey = String(req.params.jobKey || '') as SaasSystemJobKey;
      if (jobKey !== 'subscription_lifecycle_sweep' && jobKey !== 'renewal_alerts_sweep') {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_JOB_KEY', message: `Unknown system job "${jobKey}".`, details: [] },
        });
        return;
      }
      const result = await saasSystemJobsService.runJob(jobKey, actor.email, actor);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  // ---- Platform Super Admin: Security (2FA & Session Timeout) ----
  async getSecuritySettings(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const settings = await superAdminSecurityService.getSecuritySettings(actor.email, actor.userId);
      res.json({ success: true, data: settings });
    } catch (err) {
      next(err);
    }
  }

  async initiate2faSetup(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const setup = await superAdminSecurityService.initiateTotpSetup(actor.email, actor.userId, actor.ipAddress);
      res.json({ success: true, data: setup });
    } catch (err) {
      next(err);
    }
  }

  async confirm2faSetup(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const code = String(req.body?.code || '');
      const result = await superAdminSecurityService.confirmTotpSetup(actor.email, code, actor.userId, actor.ipAddress);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  async disable2fa(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const code = String(req.body?.code || '');
      const reason = String(req.body?.reason || '');
      const result = await superAdminSecurityService.disableTotp(actor.email, code, reason, actor.userId, actor.ipAddress);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  async updateSessionTimeout(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const minutes = Number(req.body?.sessionTimeoutMinutes ?? req.body?.minutes);
      const result = await superAdminSecurityService.updateSessionTimeout(actor.email, minutes, actor.userId, actor.ipAddress);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  async listCompanies(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const companies = await platformPortalService.listCompanies(search, status);
      res.json({ success: true, data: companies });
    } catch (err) {
      next(err);
    }
  }

  async getCompanyDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const detail = await platformPortalService.getCompanyDetail(String(req.params.companyId));
      res.json({ success: true, data: detail });
    } catch (err) {
      next(err);
    }
  }

  async registerCompany(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const detail = await platformPortalService.registerNewCompany(req.body || {}, actor);
      res.status(201).json({ success: true, data: detail });
    } catch (err) {
      next(err);
    }
  }

  async updateCompanyDetails(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const detail = await platformPortalService.updateCompanyDetails(String(req.params.companyId), req.body || {}, actor);
      res.json({ success: true, data: detail });
    } catch (err) {
      next(err);
    }
  }

  // ---- Platform Super Admin: Dynamic Statutory Payroll Settings (Effective-Dated Append-Only) ----
  async getStatutorySettings(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const month = req.query.month ? Number(req.query.month) : undefined;
      const year = req.query.year ? Number(req.query.year) : undefined;
      const asOfParam = typeof req.query.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.asOf.trim())
        ? req.query.asOf.trim()
        : undefined;
      const asOfDate = asOfParam
        || (month && year ? getPayrollMonthEndDateIso(month, year) : new Date().toISOString().slice(0, 10));
      const history = await statutorySettingsRepository.listHistory();
      const resolved = resolveStatutorySettingsAsOf(history, asOfDate);
      res.json({
        success: true,
        data: {
          asOfDate: resolved.asOfDate,
          effectiveValues: resolved.values,
          effectiveRecords: resolved.records,
          history,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  async createStatutorySetting(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = actorFromReq(req);
      const body = req.body || {};
      const settingKey = String(body.settingKey ?? body.setting_key ?? '').trim().toUpperCase();
      const effectiveFrom = String(body.effectiveFrom ?? body.effective_from ?? '').trim().slice(0, 10);
      const numericValue = Number(body.value);

      // Snapshot previous active value on that effective date for audit log diff
      const priorHistory = await statutorySettingsRepository.listHistory();
      const priorEffective = resolveStatutorySettingsAsOf(priorHistory, effectiveFrom || new Date().toISOString().slice(0, 10));
      const oldRecord = priorEffective.records[settingKey] || null;

      const created = await statutorySettingsRepository.appendSetting({
        settingKey,
        label: body.label,
        value: numericValue,
        unit: body.unit,
        effectiveFrom,
        notes: body.notes,
        changedByUserId: actor.userId,
        changedByName: String(req.user?.name || actor.email || 'Platform Super Admin'),
        changedByEmail: actor.email,
      });

      // Record immutable Super Admin audit trail entry
      await query(
        `INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'UPDATE_STATUTORY_SETTING', NULL, 'statutory_settings', $3, $4::jsonb, $5::jsonb, $6, $7)`,
        [
          actor.userId,
          actor.email,
          created.id,
          JSON.stringify(oldRecord ? {
            settingKey: oldRecord.settingKey,
            value: oldRecord.value,
            effectiveFrom: oldRecord.effectiveFrom,
            sequenceNo: oldRecord.sequenceNo,
          } : null),
          JSON.stringify({
            settingKey: created.settingKey,
            label: created.label,
            value: created.value,
            unit: created.unit,
            effectiveFrom: created.effectiveFrom,
            notes: created.notes,
            sequenceNo: created.sequenceNo,
          }),
          created.notes || `Updated statutory setting ${created.settingKey} to ${created.value} effective ${created.effectiveFrom}`,
          actor.ipAddress,
        ]
      ).catch(() => {});

      const updatedHistory = await statutorySettingsRepository.listHistory();
      const resolvedNow = resolveStatutorySettingsAsOf(updatedHistory, new Date().toISOString().slice(0, 10));
      res.status(201).json({
        success: true,
        data: {
          created,
          asOfDate: resolvedNow.asOfDate,
          effectiveValues: resolvedNow.values,
          effectiveRecords: resolvedNow.records,
          history: updatedHistory,
        },
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: { code: 'STATUTORY_SETTING_ERROR', message: err?.message || 'Failed to save statutory setting', details: [] },
      });
    }
  }

  // ---- Platform Super Admin: Call Tracking Usage Counts Only (NO phone numbers / NO call details) ----
  async getCompanyCallTrackingUsage(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const companyId = String(req.params.companyId || '').trim();
      const usage = await callTrackingRepository.getSuperAdminUsageCounts(companyId);
      res.json({ success: true, data: usage });
    } catch (err) {
      next(err);
    }
  }

  async getCallTrackingRetentionPreview(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const preview = await previewCallTrackingRetention();
      res.json({ success: true, data: preview });
    } catch (err) {
      next(err);
    }
  }

  // ---- Platform Super Admin: Biometric ADMS Machine Inventory (Status & Last Contact Only; NO Employee Punches) ----
  async listBiometricDevices(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await biometricAdmsRepository.listAllDevicesForSuperAdmin();
      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async releaseBiometricDeviceSerial(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const deviceId = String(req.params.deviceId || '').trim();
      const parsed = releaseAdmsSerialSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.errors[0]?.message || 'A release reason is required.',
            details: [],
          },
        });
        return;
      }

      const actor = actorFromReq(req);
      const data = await biometricAdmsRepository.releaseDeviceSerialAsSuperAdmin({
        deviceId,
        reason: parsed.data.reason,
        actorEmail: actor.email,
        actorUserId: actor.userId,
        ipAddress: actor.ipAddress,
      });
      res.status(200).json({ success: true, data });
    } catch (err) {
      if (err instanceof BiometricAdmsError) {
        res.status(err.statusCode).json({
          success: false,
          error: { code: err.code, message: err.message, details: [] },
        });
        return;
      }
      next(err);
    }
  }
}

export const saasController = new SaasController();
