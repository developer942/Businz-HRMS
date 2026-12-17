import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import { hasDatabaseColumn, hasDatabaseTable, query, withTransaction } from '../config/database.js';
import { env } from '../config/env.js';
import { BCRYPT_ROUNDS } from '../repositories/authRepository.js';
import { ACTIVE_EMPLOYEE_SQL_FILTER, employeeLimitService } from './employeeLimitService.js';
import { moduleEntitlementService } from './moduleEntitlementService.js';
import { tenantRepository } from '../repositories/tenantRepository.js';
import { calculateBillingPeriodEnd, normalizeBillingPeriod } from '../utils/billingDates.js';
export function computeCompanyPaymentStatus(row) {
    if (row.isGrandfathered)
        return 'LEGACY';
    const compStat = String(row.companyStatus || '').toUpperCase();
    const subStat = String(row.subscriptionStatus || '').toUpperCase();
    if (compStat === 'SUSPENDED' || subStat === 'SUSPENDED')
        return 'SUSPENDED';
    if (row.pendingPaymentsCount > 0 || subStat === 'PAYMENT_PENDING' || subStat === 'REACTIVATION_PENDING') {
        return 'TO_VERIFY';
    }
    if (subStat === 'GRACE_PERIOD')
        return 'GRACE_PERIOD';
    if (subStat === 'TRIAL_EXPIRED' || (row.daysRemaining !== null && row.daysRemaining < 0)) {
        return 'OVERDUE';
    }
    if (['TRIAL_ACTIVE', 'TRIAL_PENDING', 'TRIAL_EXPIRING'].includes(subStat)) {
        return 'TRIAL';
    }
    if (subStat === 'EXPIRING' || (row.daysRemaining !== null && row.daysRemaining <= 7 && row.daysRemaining >= 0)) {
        return 'DUE_SOON';
    }
    if (row.approvedPaymentsCount > 0)
        return 'PAID';
    if (String(row.initialPaymentStatus || '').toUpperCase() === 'NOT_PAID')
        return 'NOT_PAID';
    return 'NOT_PAID';
}
export class PlatformPortalService {
    async getDashboardMetrics() {
        const compRes = await query(`SELECT
         COUNT(*) FILTER (WHERE c.status <> 'ARCHIVED')::int AS total_companies,
         COUNT(*) FILTER (WHERE c.status = 'ACTIVE')::int AS active_companies,
         COUNT(*) FILTER (WHERE COALESCE(cs.status, c.status) IN ('TRIAL_PENDING', 'TRIAL_ACTIVE', 'TRIAL_EXPIRING'))::int AS trial_companies,
         COUNT(*) FILTER (
           WHERE COALESCE(cs.status, '') IN ('TRIAL_ACTIVE', 'TRIAL_EXPIRING')
             AND cs.trial_end_at IS NOT NULL
             AND cs.trial_end_at <= NOW() + INTERVAL '2 days'
             AND cs.trial_end_at >= NOW()
         )::int AS expiring_trials,
         COUNT(*) FILTER (
           WHERE COALESCE(cs.status, '') IN ('ACTIVE', 'EXPIRING', 'CONVERTED_TO_PAID')
             AND COALESCE(cs.is_grandfathered, c.is_grandfathered) = FALSE
         )::int AS paid_subscriptions,
         COUNT(*) FILTER (
           WHERE COALESCE(cs.status, '') IN ('ACTIVE', 'EXPIRING', 'GRACE_PERIOD')
             AND COALESCE(cs.is_grandfathered, c.is_grandfathered) = FALSE
             AND cs.current_period_end IS NOT NULL
             AND cs.current_period_end <= NOW() + INTERVAL '7 days'
         )::int AS expiring_subscriptions,
         COUNT(*) FILTER (WHERE c.status = 'SUSPENDED' OR COALESCE(cs.status, '') = 'SUSPENDED')::int AS suspended_companies,
         COUNT(*) FILTER (
           WHERE COALESCE(cs.status, '') IN ('TRIAL_EXPIRING', 'TRIAL_EXPIRED', 'EXPIRING', 'GRACE_PERIOD')
             AND COALESCE(cs.is_grandfathered, c.is_grandfathered) = FALSE
         )::int AS renewals_due
       FROM public.companies c
       LEFT JOIN public.company_subscriptions cs ON cs.company_id = c.id`);
        const empRes = await query(`SELECT COUNT(*)::int AS total_active_employees
       FROM public.employees
       WHERE ${ACTIVE_EMPLOYEE_SQL_FILTER}`);
        const payRes = await query(`SELECT
         COUNT(*) FILTER (WHERE status = 'PAYMENT_PENDING')::int AS pending_payments,
         COALESCE(SUM(amount) FILTER (WHERE status IN ('PAYMENT_VERIFIED', 'RENEWAL_APPROVED')), 0)::numeric(14,2) AS verified_revenue
       FROM public.subscription_payments`);
        const c = compRes.rows[0] || {};
        const e = empRes.rows[0] || {};
        const p = payRes.rows[0] || {};
        return {
            totalCompanies: Number(c.total_companies || 0),
            activeCompanies: Number(c.active_companies || 0),
            trialCompanies: Number(c.trial_companies || 0),
            expiringTrials: Number(c.expiring_trials || 0),
            paidSubscriptions: Number(c.paid_subscriptions || 0),
            expiringSubscriptions: Number(c.expiring_subscriptions || 0),
            suspendedCompanies: Number(c.suspended_companies || 0),
            pendingPayments: Number(p.pending_payments || 0),
            renewalsDue: Number(c.renewals_due || 0),
            totalActiveEmployees: Number(e.total_active_employees || 0),
            verifiedRevenue: Number(p.verified_revenue || 0),
            currency: 'INR',
        };
    }
    async getOverviewData() {
        const [companies, payStatsRes, revMonthsRes, compMonthsRes, pendingPaysRes, recentLogsRes] = await Promise.all([
            this.listCompanies(),
            query(`SELECT
           COUNT(*) FILTER (WHERE status = 'PAYMENT_PENDING')::int AS payments_to_verify,
           COALESCE(
             SUM(amount) FILTER (
               WHERE status IN ('PAYMENT_VERIFIED', 'RENEWAL_APPROVED')
                 AND date_trunc('month', COALESCE(verified_at, created_at)) = date_trunc('month', NOW())
             ),
             0
           )::numeric(14,2) AS monthly_revenue,
           COALESCE(
             SUM(amount) FILTER (WHERE status IN ('PAYMENT_VERIFIED', 'RENEWAL_APPROVED')),
             0
           )::numeric(14,2) AS total_verified_revenue
         FROM public.subscription_payments`),
            query(`SELECT to_char(date_trunc('month', COALESCE(verified_at, created_at)), 'YYYY-MM') AS ym,
                COALESCE(SUM(amount), 0)::numeric(14,2) AS revenue,
                COUNT(*)::int AS payments_count
         FROM public.subscription_payments
         WHERE status IN ('PAYMENT_VERIFIED', 'RENEWAL_APPROVED')
           AND COALESCE(verified_at, created_at) >= date_trunc('month', NOW()) - INTERVAL '5 months'
         GROUP BY 1
         ORDER BY 1 ASC`),
            query(`SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS ym,
                COUNT(*)::int AS companies_count
         FROM public.companies
         WHERE status <> 'ARCHIVED'
           AND created_at >= date_trunc('month', NOW()) - INTERVAL '5 months'
         GROUP BY 1
         ORDER BY 1 ASC`),
            query(`SELECT sp.id, sp.company_id, c.name AS company_name, sp.amount, sp.currency,
                sp.payment_reference, sp.plan_code, sp.billing_period, sp.created_at
         FROM public.subscription_payments sp
         LEFT JOIN public.companies c ON c.id = sp.company_id
         WHERE sp.status = 'PAYMENT_PENDING'
         ORDER BY sp.created_at ASC
         LIMIT 20`),
            query(`SELECT sal.id, sal.actor_email, sal.action, sal.target_company_id,
                c.name AS target_company_name, sal.reason, sal.ip_address, sal.created_at
         FROM public.super_admin_audit_logs sal
         LEFT JOIN public.companies c ON c.id = sal.target_company_id
         ORDER BY sal.created_at DESC
         LIMIT 5`),
        ]);
        const activeCompanies = companies.filter((c) => c.status === 'ACTIVE').length;
        const trialCompanies = companies.filter((c) => ['TRIAL_PENDING', 'TRIAL_ACTIVE', 'TRIAL_EXPIRING'].includes(c.subscriptionStatus)).length;
        const payStats = payStatsRes.rows[0] || {};
        const monthlyRevenue = Number(payStats.monthly_revenue || 0);
        const paymentsToVerify = Number(payStats.payments_to_verify || 0);
        // Build last 6 calendar months buckets (UTC) with deterministic zero-fill
        const now = new Date();
        const revMap = new Map();
        for (const r of revMonthsRes.rows) {
            revMap.set(String(r.ym), { revenue: Number(r.revenue || 0), count: Number(r.payments_count || 0) });
        }
        const compMap = new Map();
        for (const r of compMonthsRes.rows) {
            compMap.set(String(r.ym), Number(r.companies_count || 0));
        }
        const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const revenueLast6Months = [];
        const newCompaniesLast6Months = [];
        for (let i = 5; i >= 0; i--) {
            const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
            const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
            const label = `${monthNames[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(-2)}`;
            const rev = revMap.get(ym) || { revenue: 0, count: 0 };
            revenueLast6Months.push({ month: ym, label, amount: rev.revenue, count: rev.count });
            newCompaniesLast6Months.push({ month: ym, label, count: compMap.get(ym) || 0 });
        }
        // Build actionable "Needs Attention" list
        const needsAttention = [];
        for (const p of pendingPaysRes.rows) {
            needsAttention.push({
                id: `pay-${p.id}`,
                type: 'PAYMENT_TO_VERIFY',
                severity: 'high',
                companyId: String(p.company_id),
                companyName: String(p.company_name || p.company_id),
                title: `Payment pending review (${p.currency || 'INR'} ${Number(p.amount || 0).toLocaleString('en-IN')})`,
                subtitle: `Ref: ${p.payment_reference} · ${p.plan_code || 'Plan'} (${p.billing_period || 'MONTHLY'})`,
                actionLabel: 'Review Payment',
                actionTarget: 'payments',
                paymentId: String(p.id),
            });
        }
        for (const c of companies) {
            if (c.isGrandfathered)
                continue;
            if (['TRIAL_ACTIVE', 'TRIAL_EXPIRING', 'TRIAL_EXPIRED'].includes(c.subscriptionStatus)) {
                if (c.daysRemaining !== null && c.daysRemaining <= 3) {
                    needsAttention.push({
                        id: `trial-${c.id}`,
                        type: 'TRIAL_ENDING',
                        severity: c.daysRemaining <= 0 ? 'high' : 'medium',
                        companyId: c.id,
                        companyName: c.name,
                        title: c.daysRemaining <= 0 ? 'Free trial has ended' : `Trial ending in ${c.daysRemaining} day${c.daysRemaining === 1 ? '' : 's'}`,
                        subtitle: `${c.planLabel} · ${c.activeEmployees} active employees`,
                        actionLabel: 'Extend or Convert',
                        actionTarget: 'company',
                    });
                }
            }
            if (c.subscriptionStatus === 'GRACE_PERIOD' || (c.subscriptionStatus === 'ACTIVE' && c.daysRemaining !== null && c.daysRemaining < 0)) {
                needsAttention.push({
                    id: `overdue-${c.id}`,
                    type: 'OVERDUE_PAYMENT',
                    severity: 'high',
                    companyId: c.id,
                    companyName: c.name,
                    title: 'Renewal payment overdue',
                    subtitle: `Status: ${c.subscriptionStatus.replace(/_/g, ' ')} · ${c.planLabel}`,
                    actionLabel: 'Record Payment',
                    actionTarget: 'payments',
                });
            }
            if (c.status === 'SUSPENDED' || c.subscriptionStatus === 'SUSPENDED') {
                needsAttention.push({
                    id: `susp-${c.id}`,
                    type: 'SUSPENDED_COMPANY',
                    severity: 'high',
                    companyId: c.id,
                    companyName: c.name,
                    title: 'Company is suspended',
                    subtitle: 'Access is paused. All employee and payroll data is preserved.',
                    actionLabel: 'Manage Company',
                    actionTarget: 'company',
                });
            }
            if (c.maxEmployees && c.maxEmployees > 0 && c.activeEmployees / c.maxEmployees >= 0.8) {
                const pct = Math.round((c.activeEmployees / c.maxEmployees) * 100);
                needsAttention.push({
                    id: `limit-${c.id}`,
                    type: 'NEAR_EMPLOYEE_LIMIT',
                    severity: pct >= 95 ? 'high' : 'medium',
                    companyId: c.id,
                    companyName: c.name,
                    title: `Near employee limit (${c.activeEmployees} / ${c.maxEmployees})`,
                    subtitle: `${pct}% of ${c.planLabel} seats used`,
                    actionLabel: 'Upgrade Plan',
                    actionTarget: 'company',
                });
            }
        }
        const recentCompanies = [...companies]
            .sort((a, b) => {
            const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
            const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
            return tb - ta;
        })
            .slice(0, 5);
        return {
            kpis: {
                activeCompanies,
                trialCompanies,
                monthlyRevenue,
                paymentsToVerify,
                currency: 'INR',
            },
            needsAttention,
            revenueLast6Months,
            newCompaniesLast6Months,
            recentCompanies,
            recentActivity: recentLogsRes.rows.map((row) => ({
                id: String(row.id),
                actorEmail: String(row.actor_email),
                action: String(row.action),
                targetCompanyId: row.target_company_id ? String(row.target_company_id) : null,
                targetCompanyName: row.target_company_name ? String(row.target_company_name) : null,
                reason: row.reason ? String(row.reason) : null,
                ipAddress: row.ip_address ? String(row.ip_address) : null,
                createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
            })),
        };
    }
    async listCompanies(search, statusFilter) {
        const params = [];
        const clauses = [];
        if (search && search.trim()) {
            params.push(`%${search.trim().toLowerCase()}%`);
            const idx = params.length;
            clauses.push(`(LOWER(c.id) LIKE $${idx} OR LOWER(c.company_code) LIKE $${idx} OR LOWER(c.name) LIKE $${idx})`);
        }
        if (statusFilter && statusFilter.trim() && statusFilter.trim().toUpperCase() !== 'ALL') {
            const normStatus = statusFilter.trim().toUpperCase();
            if (normStatus === 'TRIAL_ALL') {
                clauses.push(`UPPER(COALESCE(cs.status, c.status)) IN ('TRIAL_PENDING', 'TRIAL_ACTIVE', 'TRIAL_EXPIRING', 'TRIAL_EXPIRED')`);
            }
            else {
                params.push(normStatus);
                clauses.push(`(UPPER(c.status) = $${params.length} OR UPPER(COALESCE(cs.status, '')) = $${params.length})`);
            }
        }
        const hasLockedMax = await hasDatabaseColumn('company_subscriptions', 'locked_max_employees').catch(() => false);
        const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
        const res = await query(`SELECT
         c.*,
         cs.id AS subscription_id,
         cs.status AS subscription_status,
         cs.trial_days,
         cs.trial_start_at,
         cs.trial_end_at,
         cs.current_period_start,
         cs.current_period_end,
         cs.grace_period_days,
         cs.max_employees_override,
         ${hasLockedMax ? 'cs.locked_max_employees,' : 'NULL::integer AS locked_max_employees,'}
         cs.custom_price,
         cs.custom_duration_days,
         cs.billing_cycle,
         sp.code AS plan_code,
         sp.name AS plan_name,
         sp.max_employees AS plan_max_employees,
         sp.monthly_price AS plan_monthly_price,
         sp.annual_price AS plan_annual_price,
         (
           SELECT COUNT(*)::int FROM public.subscription_payments pay
           WHERE pay.company_id = c.id AND pay.status = 'PAYMENT_PENDING'
         ) AS pending_payments_count,
         (
           SELECT COUNT(*)::int FROM public.subscription_payments pay
           WHERE pay.company_id = c.id AND pay.status IN ('PAYMENT_VERIFIED', 'RENEWAL_APPROVED')
         ) AS approved_payments_count,
         (
           SELECT MAX(COALESCE(pay.payment_date, pay.verified_at, pay.created_at))
           FROM public.subscription_payments pay
           WHERE pay.company_id = c.id AND pay.status IN ('PAYMENT_VERIFIED', 'RENEWAL_APPROVED')
         ) AS last_paid_date,
         (
           SELECT u.phone
           FROM public.company_memberships cm
           JOIN public.users u ON u.id = cm.user_id
           WHERE cm.company_id = c.id AND cm.status = 'ACTIVE' AND LOWER(cm.role_key) = 'ceo'
           ORDER BY cm.created_at ASC
           LIMIT 1
         ) AS ceo_phone,
         (
           SELECT COUNT(*)::int FROM public.employees e
           WHERE e.company_id = c.id AND ${ACTIVE_EMPLOYEE_SQL_FILTER}
         ) AS active_employees_count,
         (
           SELECT COUNT(*)::int FROM public.employees e
           WHERE e.company_id = c.id AND NOT (${ACTIVE_EMPLOYEE_SQL_FILTER})
         ) AS inactive_employees_count,
         (
           SELECT COUNT(*)::int FROM public.employees e
           WHERE e.company_id = c.id
         ) AS total_employees_count,
         (
           SELECT COUNT(*)::int FROM public.company_memberships cm
           WHERE cm.company_id = c.id AND cm.status = 'ACTIVE'
         ) AS active_login_users_count,
         (
           SELECT COUNT(*)::int FROM public.company_memberships cm
           WHERE cm.company_id = c.id
         ) AS total_login_users_count,
         (
           SELECT u.email
           FROM public.company_memberships cm
           JOIN public.users u ON u.id = cm.user_id
           WHERE cm.company_id = c.id AND cm.status = 'ACTIVE' AND LOWER(cm.role_key) = 'ceo'
           ORDER BY cm.created_at ASC
           LIMIT 1
         ) AS ceo_email,
         (
           SELECT u.full_name
           FROM public.company_memberships cm
           JOIN public.users u ON u.id = cm.user_id
           WHERE cm.company_id = c.id AND cm.status = 'ACTIVE' AND LOWER(cm.role_key) = 'ceo'
           ORDER BY cm.created_at ASC
           LIMIT 1
         ) AS ceo_name,
         (
           SELECT MAX(u.last_login_at)
           FROM public.company_memberships cm
           JOIN public.users u ON u.id = cm.user_id
           WHERE cm.company_id = c.id AND cm.status = 'ACTIVE'
         ) AS last_active_at,
         (
           SELECT COUNT(*)::int
           FROM public.company_module_entitlements cme
           JOIN public.modules_catalog mc ON mc.module_key = cme.module_key AND mc.is_active = TRUE
           WHERE cme.company_id = c.id AND cme.is_enabled = TRUE AND mc.category <> 'Integrations'
         ) AS enabled_hrms_modules_count,
         (
           SELECT COUNT(*)::int
           FROM public.company_module_entitlements cme
           JOIN public.modules_catalog mc ON mc.module_key = cme.module_key AND mc.is_active = TRUE
           WHERE cme.company_id = c.id AND cme.is_enabled = TRUE AND mc.category = 'Integrations'
         ) AS enabled_integrations_count
       FROM public.companies c
       LEFT JOIN public.company_subscriptions cs ON cs.company_id = c.id
       LEFT JOIN public.subscription_plans sp ON sp.id = cs.plan_id
       ${whereClause}
       ORDER BY c.is_grandfathered DESC, c.created_at DESC`, params);
        const nowMs = Date.now();
        return res.rows.map((r) => {
            const subStatus = String(r.subscription_status || r.status || 'ACTIVE');
            const isTrial = subStatus.startsWith('TRIAL_');
            const expiryRaw = isTrial ? (r.trial_end_at || r.current_period_end) : r.current_period_end;
            const daysRemaining = r.is_grandfathered || !expiryRaw
                ? null
                : Math.ceil((new Date(expiryRaw).getTime() - nowMs) / (24 * 60 * 60 * 1000));
            const isGrandfathered = Boolean(r.is_grandfathered);
            const planCode = String(r.plan_code || (isGrandfathered ? 'GRANDFATHERED_VRM' : 'BASIC'));
            const planName = isGrandfathered ? 'Legacy plan' : String(r.plan_name || 'Basic Plan');
            const billingCycle = String(r.billing_cycle || 'MONTHLY').toUpperCase();
            const metaObj = r.metadata && typeof r.metadata === 'object' ? r.metadata : {};
            const effectiveAmount = isGrandfathered
                ? 0
                : r.custom_price !== null && r.custom_price !== undefined
                    ? Number(r.custom_price)
                    : billingCycle === 'ANNUAL'
                        ? Number(r.plan_annual_price || 0)
                        : Number(r.plan_monthly_price || 0);
            const paymentStatus = computeCompanyPaymentStatus({
                isGrandfathered,
                companyStatus: String(r.status || 'ACTIVE'),
                subscriptionStatus: subStatus,
                daysRemaining,
                pendingPaymentsCount: Number(r.pending_payments_count || 0),
                approvedPaymentsCount: Number(r.approved_payments_count || 0),
                initialPaymentStatus: metaObj.initialPaymentStatus || null,
            });
            return {
                id: String(r.id),
                companyCode: String(r.company_code),
                name: String(r.name),
                legalName: String(r.legal_name || r.name),
                displayName: String(r.display_name || r.name),
                status: String(r.status),
                archivedAt: r.archived_at ? new Date(r.archived_at).toISOString() : null,
                isArchived: String(r.status || '').toUpperCase() === 'ARCHIVED' || Boolean(r.archived_at),
                isGrandfathered,
                isLegacyPlan: isGrandfathered,
                timezone: String(r.timezone || 'Asia/Kolkata'),
                currency: String(r.currency || 'INR'),
                gstin: metaObj.gstin ? String(metaObj.gstin) : null,
                address: metaObj.address ? String(metaObj.address) : null,
                contactPerson: metaObj.contactPerson ? String(metaObj.contactPerson) : null,
                contactEmail: r.billing_email ? String(r.billing_email) : (metaObj.contactEmail ? String(metaObj.contactEmail) : null),
                contactPhone: r.billing_phone ? String(r.billing_phone) : (metaObj.contactPhone ? String(metaObj.contactPhone) : null),
                planCode,
                planName,
                planLabel: isGrandfathered ? 'Legacy plan' : planName,
                subscriptionStatus: subStatus,
                billingCycle,
                amount: effectiveAmount,
                paymentStatus,
                lastPaidDate: r.last_paid_date ? new Date(r.last_paid_date).toISOString() : null,
                pendingPaymentsCount: Number(r.pending_payments_count || 0),
                activeEmployees: Number(r.active_employees_count || 0),
                inactiveEmployees: Number(r.inactive_employees_count || 0),
                totalEmployees: Number(r.total_employees_count || 0),
                activeLoginUsers: Number(r.active_login_users_count || 0),
                totalLoginUsers: Number(r.total_login_users_count || 0),
                maxEmployees: isGrandfathered
                    ? null
                    : (r.max_employees_override ?? r.locked_max_employees ?? r.plan_max_employees ?? null),
                customPrice: r.custom_price !== null && r.custom_price !== undefined ? Number(r.custom_price) : null,
                customDurationDays: r.custom_duration_days !== null && r.custom_duration_days !== undefined ? Number(r.custom_duration_days) : null,
                trialDays: Number(r.trial_days ?? 0),
                trialStartAt: r.trial_start_at ? new Date(r.trial_start_at).toISOString() : null,
                trialEndAt: r.trial_end_at ? new Date(r.trial_end_at).toISOString() : null,
                currentPeriodStart: r.current_period_start ? new Date(r.current_period_start).toISOString() : null,
                currentPeriodEnd: r.current_period_end ? new Date(r.current_period_end).toISOString() : null,
                renewalDate: isGrandfathered ? null : (expiryRaw ? new Date(expiryRaw).toISOString() : null),
                daysRemaining,
                gracePeriodDays: Number(r.grace_period_days ?? 7),
                ceoName: r.ceo_name ? String(r.ceo_name) : null,
                ceoEmail: r.ceo_email ? String(r.ceo_email) : null,
                ceoPhone: r.ceo_phone ? String(r.ceo_phone) : (metaObj.adminPhone ? String(metaObj.adminPhone) : null),
                adminEmail: r.ceo_email ? String(r.ceo_email) : null,
                adminName: r.ceo_name ? String(r.ceo_name) : null,
                lastActiveAt: r.last_active_at ? new Date(r.last_active_at).toISOString() : null,
                enabledModulesCount: Number(r.enabled_hrms_modules_count || 0),
                enabledIntegrationsCount: Number(r.enabled_integrations_count || 0),
                createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
            };
        });
    }
    async getCompanyDetail(companyId) {
        const cleanId = String(companyId || '').trim();
        const snapshot = await tenantRepository.getCompanyEntitlementSnapshot(cleanId);
        if (!snapshot) {
            throw Object.assign(new Error(`Company "${cleanId}" not found.`), { statusCode: 404, code: 'COMPANY_NOT_FOUND' });
        }
        const [usage, modules, historyRes, paymentsRes, auditRes, notifRes, membersRes, subMetaRes, countsRes, entityCountsRes] = await Promise.all([
            employeeLimitService.getUsageSummary(cleanId),
            moduleEntitlementService.getCompanyEffectiveModules(cleanId),
            query(`SELECT * FROM public.subscription_history WHERE company_id = $1 ORDER BY created_at DESC LIMIT 50`, [cleanId]),
            query(`SELECT * FROM public.subscription_payments WHERE company_id = $1 ORDER BY created_at DESC LIMIT 50`, [cleanId]),
            query(`SELECT * FROM public.super_admin_audit_logs WHERE target_company_id = $1 ORDER BY created_at DESC LIMIT 50`, [cleanId]),
            query(`SELECT * FROM public.subscription_renewal_notifications WHERE company_id = $1 ORDER BY created_at DESC LIMIT 50`, [cleanId]),
            query(`SELECT cm.id AS membership_id,
                cm.user_id,
                u.email,
                u.full_name,
                u.account_status,
                u.last_login_at,
                cm.employee_record_id,
                cm.employee_code,
                cm.role_key,
                cm.role_label,
                cm.department_access,
                cm.status AS membership_status,
                cm.is_billing_admin,
                cm.created_at
         FROM public.company_memberships cm
         JOIN public.users u ON u.id = cm.user_id
         WHERE cm.company_id = $1
         ORDER BY CASE LOWER(cm.role_key)
                    WHEN 'ceo' THEN 1
                    WHEN 'hr_admin' THEN 2
                    WHEN 'finance_manager' THEN 3
                    WHEN 'dept_manager' THEN 4
                    ELSE 5
                  END ASC,
                  cm.created_at ASC
         LIMIT 200`, [cleanId]).catch(() => ({ rows: [] })),
            query(`SELECT cs.custom_price, cs.custom_duration_days, cs.billing_cycle,
                sp.monthly_price, sp.annual_price,
                c.billing_email, c.billing_phone, c.metadata, c.archived_at
         FROM public.companies c
         LEFT JOIN public.company_subscriptions cs ON cs.company_id = c.id
         LEFT JOIN public.subscription_plans sp ON sp.id = cs.plan_id
         WHERE c.id = $1 LIMIT 1`, [cleanId]).catch(() => ({ rows: [] })),
            query(`SELECT
           (SELECT COUNT(*)::int FROM public.employees WHERE company_id = $1 AND ${ACTIVE_EMPLOYEE_SQL_FILTER}) AS active_employees,
           (SELECT COUNT(*)::int FROM public.employees WHERE company_id = $1 AND NOT (${ACTIVE_EMPLOYEE_SQL_FILTER})) AS inactive_employees,
           (SELECT COUNT(*)::int FROM public.employees WHERE company_id = $1) AS total_employees,
           (SELECT COUNT(*)::int FROM public.company_memberships WHERE company_id = $1 AND status = 'ACTIVE') AS active_login_users,
           (SELECT COUNT(*)::int FROM public.company_memberships WHERE company_id = $1 AND status <> 'ACTIVE') AS inactive_login_users,
           (SELECT COUNT(*)::int FROM public.company_memberships WHERE company_id = $1) AS total_login_users`, [cleanId]).catch(() => ({ rows: [{}] })),
            Promise.all([
                query(`SELECT COUNT(*)::int AS cnt FROM public.departments WHERE company_id = $1`, [cleanId]).catch(() => ({ rows: [{ cnt: 0 }] })),
                query(`SELECT COUNT(*)::int AS cnt FROM public.attendance_records WHERE company_id = $1`, [cleanId]).catch(() => ({ rows: [{ cnt: 0 }] })),
                query(`SELECT COUNT(*)::int AS cnt FROM public.leave_requests WHERE company_id = $1`, [cleanId]).catch(() => ({ rows: [{ cnt: 0 }] })),
                query(`SELECT COUNT(*)::int AS cnt FROM public.payroll_records WHERE company_id = $1`, [cleanId]).catch(() => ({ rows: [{ cnt: 0 }] })),
                query(`SELECT COUNT(*)::int AS cnt FROM public.assets WHERE company_id = $1`, [cleanId]).catch(() => ({ rows: [{ cnt: 0 }] })),
            ]),
        ]);
        const subMeta = subMetaRes.rows[0] || {};
        const cRow = countsRes.rows[0] || {};
        const [deptCnt, attCnt, leaveCnt, payCnt, assetCnt] = entityCountsRes;
        const isLegacy = Boolean(snapshot.isGrandfathered);
        const metaObj = subMeta.metadata && typeof subMeta.metadata === 'object' ? subMeta.metadata : {};
        const billingCycle = subMeta.billing_cycle ? String(subMeta.billing_cycle).toUpperCase() : 'MONTHLY';
        const effectiveAmount = isLegacy
            ? 0
            : subMeta.custom_price !== null && subMeta.custom_price !== undefined
                ? Number(subMeta.custom_price)
                : billingCycle === 'ANNUAL'
                    ? Number(subMeta.annual_price || 0)
                    : Number(subMeta.monthly_price || 0);
        const paymentsList = paymentsRes.rows || [];
        const pendingPaymentsCount = paymentsList.filter((p) => p.status === 'PAYMENT_PENDING').length;
        const approvedPayments = paymentsList.filter((p) => p.status === 'PAYMENT_VERIFIED' || p.status === 'RENEWAL_APPROVED');
        const lastPaidDate = approvedPayments[0]
            ? new Date(approvedPayments[0].payment_date || approvedPayments[0].verified_at || approvedPayments[0].created_at).toISOString()
            : null;
        const expiryIso = snapshot.subscriptionStatus?.startsWith('TRIAL_')
            ? (snapshot.trialEndAt || snapshot.currentPeriodEnd)
            : snapshot.currentPeriodEnd;
        const daysRemaining = isLegacy || !expiryIso
            ? null
            : Math.ceil((new Date(expiryIso).getTime() - Date.now()) / (24 * 60 * 60 * 1000));
        const paymentStatus = computeCompanyPaymentStatus({
            isGrandfathered: isLegacy,
            companyStatus: snapshot.companyStatus,
            subscriptionStatus: snapshot.subscriptionStatus,
            daysRemaining,
            pendingPaymentsCount,
            approvedPaymentsCount: approvedPayments.length,
            initialPaymentStatus: metaObj.initialPaymentStatus || null,
        });
        const ceoMember = (membersRes.rows || []).find((m) => String(m.role_key || '').toLowerCase() === 'ceo') || null;
        return {
            company: {
                ...snapshot,
                isLegacyPlan: isLegacy,
                isArchived: snapshot.companyStatus === 'ARCHIVED' || Boolean(subMeta.archived_at),
                archivedAt: subMeta.archived_at ? new Date(subMeta.archived_at).toISOString() : null,
                planLabel: isLegacy ? 'Legacy plan' : snapshot.planName,
                customPrice: subMeta.custom_price !== null && subMeta.custom_price !== undefined ? Number(subMeta.custom_price) : null,
                customDurationDays: subMeta.custom_duration_days !== null && subMeta.custom_duration_days !== undefined ? Number(subMeta.custom_duration_days) : null,
                billingCycle,
                amount: effectiveAmount,
                paymentStatus,
                lastPaidDate,
                renewalDate: isLegacy ? null : (expiryIso || null),
                daysRemaining,
                gstin: metaObj.gstin ? String(metaObj.gstin) : null,
                address: metaObj.address ? String(metaObj.address) : null,
                contactPerson: metaObj.contactPerson ? String(metaObj.contactPerson) : null,
                contactEmail: subMeta.billing_email ? String(subMeta.billing_email) : (metaObj.contactEmail ? String(metaObj.contactEmail) : null),
                contactPhone: subMeta.billing_phone ? String(subMeta.billing_phone) : (metaObj.contactPhone ? String(metaObj.contactPhone) : null),
                ceoName: ceoMember ? String(ceoMember.full_name || ceoMember.email) : null,
                ceoEmail: ceoMember ? String(ceoMember.email) : null,
                ceoPhone: metaObj.adminPhone ? String(metaObj.adminPhone) : null,
            },
            usage,
            employeeCounts: {
                active: Number(cRow.active_employees ?? usage.activeCount ?? 0),
                inactive: Number(cRow.inactive_employees ?? 0),
                total: Number(cRow.total_employees ?? usage.activeCount ?? 0),
            },
            loginUserCounts: {
                active: Number(cRow.active_login_users ?? 0),
                inactive: Number(cRow.inactive_login_users ?? 0),
                total: Number(cRow.total_login_users ?? 0),
            },
            entityCounts: {
                departments: Number(deptCnt.rows[0]?.cnt || 0),
                attendance: Number(attCnt.rows[0]?.cnt || 0),
                leave: Number(leaveCnt.rows[0]?.cnt || 0),
                payroll: Number(payCnt.rows[0]?.cnt || 0),
                assets: Number(assetCnt.rows[0]?.cnt || 0),
            },
            modules,
            // Strict privacy guard: expose ONLY login-user identity metadata (never salary, bank, documents, or GPS coordinates)
            members: membersRes.rows.map((m) => ({
                membershipId: String(m.membership_id),
                userId: String(m.user_id),
                email: String(m.email),
                fullName: String(m.full_name || m.email),
                accountStatus: String(m.account_status || 'ACTIVE'),
                employeeCode: m.employee_code ? String(m.employee_code) : null,
                roleKey: String(m.role_key || 'employee'),
                roleLabel: String(m.role_label || 'Employee'),
                department: m.department_access ? String(m.department_access) : null,
                status: String(m.membership_status || 'ACTIVE'),
                isBillingAdmin: Boolean(m.is_billing_admin),
                lastLoginAt: m.last_login_at ? new Date(m.last_login_at).toISOString() : null,
                createdAt: m.created_at ? new Date(m.created_at).toISOString() : null,
            })),
            history: historyRes.rows,
            payments: paymentsRes.rows,
            auditLogs: auditRes.rows,
            renewalNotifications: notifRes.rows,
        };
    }
    async registerNewCompany(input, actor) {
        const cleanCode = String(input.companyCode || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
        const cleanName = String(input.name || '').trim();
        if (!cleanCode || cleanCode.length < 2 || !cleanName) {
            throw Object.assign(new Error('Company Code (at least 2 alphanumeric characters) and Company Name are required.'), {
                statusCode: 400,
                code: 'INVALID_COMPANY_INPUT',
            });
        }
        const planCode = String(input.planCode || 'STANDARD').trim().toUpperCase();
        const startWithTrial = input.startWithTrial !== undefined
            ? Boolean(input.startWithTrial)
            : input.startTrial !== undefined
                ? Boolean(input.startTrial)
                : true;
        const trialDays = input.trialDays !== undefined ? Number(input.trialDays) : 3;
        if (startWithTrial && (!Number.isInteger(trialDays) || trialDays < 1 || trialDays > 365)) {
            throw Object.assign(new Error('Trial days must be a whole number between 1 and 365.'), {
                statusCode: 400,
                code: 'INVALID_TRIAL_DAYS',
            });
        }
        const rawMaxOverride = input.maxEmployeesOverride;
        let maxEmployeesOverride = null;
        if (rawMaxOverride !== undefined && rawMaxOverride !== null && String(rawMaxOverride).trim() !== '') {
            const parsed = Number(rawMaxOverride);
            if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100000) {
                throw Object.assign(new Error('Custom Max Employees must be a whole number greater than 0.'), {
                    statusCode: 400,
                    code: 'INVALID_EMPLOYEE_LIMIT',
                });
            }
            maxEmployeesOverride = parsed;
        }
        const rawCustomPrice = input.customPrice;
        let customPrice = null;
        if (rawCustomPrice !== undefined && rawCustomPrice !== null && String(rawCustomPrice).trim() !== '') {
            const parsedPrice = Number(rawCustomPrice);
            if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
                throw Object.assign(new Error('Custom price must be a non-negative number.'), {
                    statusCode: 400,
                    code: 'INVALID_CUSTOM_PRICE',
                });
            }
            customPrice = parsedPrice;
        }
        const rawAdminEmail = String(input.adminEmail || '').trim().toLowerCase();
        const rawAdminPassword = String(input.adminPassword || '').trim();
        const rawAdminName = String(input.adminName || '').trim();
        const useInviteLink = Boolean(rawAdminEmail && (!rawAdminPassword || input.sendInviteLink));
        if (rawAdminEmail || rawAdminPassword) {
            if (!rawAdminEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawAdminEmail)) {
                throw Object.assign(new Error('Please enter a valid Initial Company Admin email address.'), {
                    statusCode: 400,
                    code: 'INVALID_CEO_EMAIL',
                });
            }
            if (!useInviteLink && rawAdminPassword.length < 8) {
                throw Object.assign(new Error('Initial Company Admin password must be at least 8 characters long.'), {
                    statusCode: 400,
                    code: 'WEAK_CEO_PASSWORD',
                });
            }
            if (rawAdminEmail === env.SYSTEM_SUPER_ADMIN_EMAIL.trim().toLowerCase()) {
                throw Object.assign(new Error('Cannot assign the Platform Super Admin email as a Company Admin. Please use a dedicated email for this company.'), { statusCode: 400, code: 'PLATFORM_ADMIN_EMAIL_FORBIDDEN' });
            }
        }
        const billingCycle = normalizeBillingPeriod(input.billingCycle, startWithTrial || planCode === 'CUSTOM' ? 'CUSTOM' : 'MONTHLY');
        const requestedDurationDays = input.durationDays !== undefined && input.durationDays !== null && Number(input.durationDays) > 0
            ? Math.floor(Number(input.durationDays))
            : (billingCycle === 'ANNUAL' ? 365 : 30);
        const companyId = `comp-${cleanCode.toLowerCase().slice(0, 12)}-${crypto.randomBytes(3).toString('hex')}`;
        const cleanIdemKey = input.idempotencyKey ? String(input.idempotencyKey).trim() : '';
        const cleanGstin = input.gstin ? String(input.gstin).trim().toUpperCase() : null;
        const cleanAddress = input.address ? String(input.address).trim() : null;
        const cleanContactPerson = input.contactPerson ? String(input.contactPerson).trim() : null;
        const cleanContactEmail = input.contactEmail ? String(input.contactEmail).trim().toLowerCase() : null;
        const cleanContactPhone = input.contactPhone ? String(input.contactPhone).trim() : null;
        const cleanAdminPhone = input.adminPhone ? String(input.adminPhone).trim() : null;
        const initialPayment = input.payment || null;
        const hasLockedCols = await hasDatabaseColumn('company_subscriptions', 'locked_max_employees').catch(() => false);
        const hasInvitesTable = await hasDatabaseTable('company_admin_invites').catch(() => false);
        let generatedInvite = null;
        let existingIdempotentCompanyId = null;
        await withTransaction(async (client) => {
            // Double-click / retry protection via idempotencyKey
            if (cleanIdemKey) {
                const existingIdem = await client.query(`SELECT id FROM public.companies WHERE metadata->>'idempotencyKey' = $1 LIMIT 1`, [cleanIdemKey]);
                if (existingIdem.rows[0]) {
                    existingIdempotentCompanyId = String(existingIdem.rows[0].id);
                    return;
                }
            }
            const dupCode = await client.query(`SELECT id FROM public.companies WHERE UPPER(company_code) = $1 LIMIT 1`, [cleanCode]);
            if (dupCode.rows[0]) {
                throw Object.assign(new Error(`Company code "${cleanCode}" already exists.`), { statusCode: 409, code: 'DUPLICATE_COMPANY_CODE' });
            }
            if (rawAdminEmail) {
                const superCheck = await client.query(`SELECT id, is_platform_super_admin FROM public.users WHERE LOWER(TRIM(email)) = $1 LIMIT 1`, [rawAdminEmail]);
                if (superCheck.rows[0]?.is_platform_super_admin) {
                    throw Object.assign(new Error('Cannot assign a Platform Super Admin account as a Company Admin. Please use a dedicated company email.'), { statusCode: 400, code: 'PLATFORM_ADMIN_EMAIL_FORBIDDEN' });
                }
                if (superCheck.rows[0] && !input.allowExistingUserEmail) {
                    throw Object.assign(new Error(`Email "${rawAdminEmail}" is already registered to another user account. Please use a unique email for this company's CEO.`), { statusCode: 409, code: 'DUPLICATE_CEO_EMAIL' });
                }
            }
            const planRes = await client.query(`SELECT id, code, name, max_employees, monthly_price, annual_price, is_custom, default_grace_days
         FROM public.subscription_plans WHERE code = $1 AND is_active = TRUE LIMIT 1`, [planCode]);
            if (!planRes.rows[0]) {
                throw Object.assign(new Error(`Subscription plan "${planCode}" not found.`), { statusCode: 404, code: 'PLAN_NOT_FOUND' });
            }
            const plan = planRes.rows[0];
            const isPriceNotSet = !plan.is_custom &&
                plan.code !== 'GRANDFATHERED_VRM' &&
                ((billingCycle === 'ANNUAL' && Number(plan.annual_price || 0) <= 0) ||
                    (billingCycle !== 'ANNUAL' && Number(plan.monthly_price || 0) <= 0)) &&
                Number(plan.monthly_price || 0) <= 0 &&
                Number(plan.annual_price || 0) <= 0;
            if (!startWithTrial && isPriceNotSet) {
                throw Object.assign(new Error(`Plan "${plan.name}" has no price set yet ("Price not set"). Set its monthly or yearly price in Plans before assigning it as a paid plan to a new customer, or start a free trial instead.`), { statusCode: 400, code: 'PLAN_PRICE_NOT_SET' });
            }
            if (!startWithTrial && !plan.is_custom && plan.code !== 'GRANDFATHERED_VRM') {
                const selectedPrice = billingCycle === 'ANNUAL' ? Number(plan.annual_price || 0) : Number(plan.monthly_price || 0);
                if (selectedPrice <= 0) {
                    throw Object.assign(new Error(`${plan.name} does not have a ${billingCycle === 'ANNUAL' ? 'yearly' : 'monthly'} price set yet. Set the price in Plans or start a free trial.`), { statusCode: 400, code: 'PLAN_PRICE_NOT_SET' });
                }
            }
            if (initialPayment && initialPayment.status === 'PAID') {
                const pAmt = Number(initialPayment.amount || 0);
                const pRef = String(initialPayment.paymentReference || '').trim();
                if (!Number.isFinite(pAmt) || pAmt <= 0 || !pRef) {
                    throw Object.assign(new Error('When marking payment as Paid, both a positive amount and payment reference number are required.'), { statusCode: 400, code: 'INVALID_PAYMENT_SUBMISSION' });
                }
            }
            const planId = String(plan.id);
            const graceDays = input.gracePeriodDays !== undefined && Number.isFinite(Number(input.gracePeriodDays))
                ? Math.max(0, Math.floor(Number(input.gracePeriodDays)))
                : Number(plan.default_grace_days ?? 7);
            const initialStatus = startWithTrial ? 'TRIAL_ACTIVE' : 'ACTIVE';
            const now = new Date();
            const billingCalc = startWithTrial
                ? {
                    endUtc: new Date(now.getTime() + trialDays * 24 * 60 * 60 * 1000),
                    durationDays: trialDays,
                    anchorDay: now.getUTCDate(),
                }
                : calculateBillingPeriodEnd(now, billingCycle, {
                    customDays: billingCycle === 'CUSTOM' ? requestedDurationDays : null,
                });
            const periodDays = billingCalc.durationDays;
            const endAt = billingCalc.endUtc;
            const hasAnchorCol = await hasDatabaseColumn('company_subscriptions', 'billing_anchor_day').catch(() => false);
            const companyMetadata = {
                gstin: cleanGstin,
                address: cleanAddress,
                contactPerson: cleanContactPerson,
                contactEmail: cleanContactEmail,
                contactPhone: cleanContactPhone,
                adminPhone: cleanAdminPhone,
                idempotencyKey: cleanIdemKey || undefined,
                initialPaymentStatus: startWithTrial ? 'TRIAL' : (initialPayment?.status || 'NOT_PAID'),
            };
            await client.query(`INSERT INTO public.companies (
           id, company_code, name, legal_name, display_name, status, is_grandfathered,
           timezone, currency, billing_email, billing_phone, metadata
         )
         VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7, $8, $9, $10, $11::jsonb)`, [
                companyId,
                cleanCode,
                cleanName,
                String(input.legalName || cleanName).trim(),
                String(input.displayName || cleanName).trim(),
                initialStatus,
                String(input.timezone || 'Asia/Kolkata').trim(),
                String(input.currency || 'INR').trim().toUpperCase(),
                cleanContactEmail || rawAdminEmail || null,
                cleanContactPhone || cleanAdminPhone || null,
                JSON.stringify(companyMetadata),
            ]);
            const subRes = await client.query(hasLockedCols
                ? `INSERT INTO public.company_subscriptions (
               company_id, plan_id, status, is_grandfathered, auto_suspend_exempt,
               trial_days, trial_start_at, trial_end_at, current_period_start,
               current_period_end, grace_period_days, max_employees_override,
               custom_price, custom_duration_days, billing_cycle,
               locked_max_employees, locked_monthly_price, locked_annual_price${hasAnchorCol ? ', billing_anchor_day' : ''}
             )
             VALUES ($1, $2::uuid, $3, FALSE, FALSE, $4, $5::timestamptz, $6::timestamptz, $7::timestamptz, $8::timestamptz, $9, $10, $11, $12, $13, $14, $15, $16${hasAnchorCol ? ', $17' : ''})
             RETURNING id`
                : `INSERT INTO public.company_subscriptions (
               company_id, plan_id, status, is_grandfathered, auto_suspend_exempt,
               trial_days, trial_start_at, trial_end_at, current_period_start,
               current_period_end, grace_period_days, max_employees_override,
               custom_price, custom_duration_days, billing_cycle${hasAnchorCol ? ', billing_anchor_day' : ''}
             )
             VALUES ($1, $2::uuid, $3, FALSE, FALSE, $4, $5::timestamptz, $6::timestamptz, $7::timestamptz, $8::timestamptz, $9, $10, $11, $12, $13${hasAnchorCol ? ', $14' : ''})
             RETURNING id`, hasLockedCols
                ? [
                    companyId,
                    planId,
                    initialStatus,
                    startWithTrial ? trialDays : 0,
                    startWithTrial ? now.toISOString() : null,
                    startWithTrial ? endAt.toISOString() : null,
                    now.toISOString(),
                    endAt.toISOString(),
                    graceDays,
                    maxEmployeesOverride,
                    customPrice,
                    billingCycle === 'CUSTOM' ? periodDays : null,
                    billingCycle,
                    plan.max_employees ?? null,
                    plan.monthly_price ?? null,
                    plan.annual_price ?? null,
                    ...(hasAnchorCol ? [billingCalc.anchorDay] : []),
                ]
                : [
                    companyId,
                    planId,
                    initialStatus,
                    startWithTrial ? trialDays : 0,
                    startWithTrial ? now.toISOString() : null,
                    startWithTrial ? endAt.toISOString() : null,
                    now.toISOString(),
                    endAt.toISOString(),
                    graceDays,
                    maxEmployeesOverride,
                    customPrice,
                    billingCycle === 'CUSTOM' ? periodDays : null,
                    billingCycle,
                    ...(hasAnchorCol ? [billingCalc.anchorDay] : []),
                ]);
            // Provision company module entitlements (supports Custom Plan / Custom Trial module lists + automatic core & dependency resolution)
            const requestedKeys = Array.isArray(input.moduleKeys)
                ? Array.from(new Set(input.moduleKeys.map((k) => String(k || '').trim()).filter(Boolean)))
                : [];
            if (requestedKeys.length > 0) {
                const catalogRes = await client.query(`SELECT module_key, is_core, depends_on FROM public.modules_catalog WHERE is_active = TRUE`);
                const catalogMap = new Map();
                for (const row of catalogRes.rows) {
                    catalogMap.set(String(row.module_key), {
                        isCore: Boolean(row.is_core),
                        dependsOn: Array.isArray(row.depends_on) ? row.depends_on.map(String) : [],
                    });
                }
                const enabledSet = new Set();
                const addWithDeps = (key) => {
                    const item = catalogMap.get(key);
                    if (!item || enabledSet.has(key))
                        return;
                    enabledSet.add(key);
                    for (const dep of item.dependsOn) {
                        addWithDeps(dep);
                    }
                };
                for (const [key, meta] of catalogMap.entries()) {
                    if (meta.isCore)
                        addWithDeps(key);
                }
                for (const key of requestedKeys) {
                    addWithDeps(key);
                }
                // Compare requested modules against the selected plan's template so modules matching the plan
                // are stored with source='PLAN' (inheriting future plan updates when Super Admin chooses "Yes"),
                // while ONLY modules explicitly customized differently for this company are stored with source='OVERRIDE'.
                const planDefaultsRes = await client.query(`SELECT pmm.module_key
           FROM public.plan_module_mappings pmm
           JOIN public.modules_catalog mc ON mc.module_key = pmm.module_key AND mc.is_active = TRUE
           WHERE pmm.plan_id = $1::uuid AND pmm.is_enabled = TRUE`, [planId]);
                const planDefaultSet = new Set(planDefaultsRes.rows.map((r) => String(r.module_key)));
                for (const [key, meta] of catalogMap.entries()) {
                    if (meta.isCore)
                        planDefaultSet.add(key);
                }
                const overrideReason = planCode === 'CUSTOM'
                    ? 'Custom company module selection'
                    : 'Custom company onboarding override';
                for (const key of catalogMap.keys()) {
                    const isEnabled = enabledSet.has(key);
                    const matchesPlanDefault = isEnabled === planDefaultSet.has(key);
                    if (matchesPlanDefault) {
                        if (isEnabled) {
                            await client.query(`INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
                 VALUES ($1, $2, TRUE, 'PLAN', $3, 'Initial company onboarding')
                 ON CONFLICT (company_id, module_key) DO UPDATE SET
                   is_enabled = TRUE,
                   source = 'PLAN',
                   updated_by = EXCLUDED.updated_by,
                   reason = EXCLUDED.reason,
                   updated_at = NOW()`, [companyId, key, actor.email]);
                        }
                    }
                    else {
                        await client.query(`INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
               VALUES ($1, $2, $3, 'OVERRIDE', $4, $5)
               ON CONFLICT (company_id, module_key) DO UPDATE SET
                 is_enabled = EXCLUDED.is_enabled,
                 source = 'OVERRIDE',
                 updated_by = EXCLUDED.updated_by,
                 reason = EXCLUDED.reason,
                 updated_at = NOW()`, [companyId, key, isEnabled, actor.email, overrideReason]);
                    }
                }
            }
            else {
                await client.query(`INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
           SELECT $1, pmm.module_key, pmm.is_enabled, 'PLAN', $3, 'Initial company onboarding'
           FROM public.plan_module_mappings pmm
           JOIN public.modules_catalog mc ON mc.module_key = pmm.module_key AND mc.is_active = TRUE
           WHERE pmm.plan_id = $2::uuid`, [companyId, planId, actor.email]);
            }
            // Provision standard starter departments isolated strictly to the new company
            const mgmtDeptId = crypto.randomUUID();
            await client.query(`INSERT INTO public.departments (id, company_id, name, code, budget) VALUES
           ($1::uuid, $2, 'Management', 'MGMT', 0),
           ($3::uuid, $2, 'Human Resources', 'HR', 0),
           ($4::uuid, $2, 'Accounts', 'ACC', 0),
           ($5::uuid, $2, 'Operations', 'OPS', 0)
         ON CONFLICT DO NOTHING`, [mgmtDeptId, companyId, crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]);
            // Provision initial company CEO user (strictly isolated to this company, never Platform Super Admin).
            // In invite-link mode (default from Add Company Wizard), we NEVER set or expose a plain password —
            // instead we issue a 48-hour single-use invite token hashed with SHA-256 so the admin sets their own password.
            if (rawAdminEmail && (rawAdminPassword || useInviteLink)) {
                const secretToHash = useInviteLink ? crypto.randomBytes(32).toString('base64url') : rawAdminPassword;
                const pwHash = await bcrypt.hash(secretToHash, BCRYPT_ROUNDS);
                const empUuid = crypto.randomUUID();
                const empCode = `${cleanCode}-001`;
                const fullName = rawAdminName || `${cleanName} CEO`;
                const [firstName, ...restName] = fullName.split(/\s+/);
                const lastName = restName.join(' ') || 'CEO';
                const ceoProfileData = {
                    firstName,
                    lastName,
                    email: rawAdminEmail,
                    phone: cleanAdminPhone || '',
                    department: 'Management',
                    departmentId: mgmtDeptId,
                    designation: 'CEO',
                    role: 'CEO',
                    status: 'Active',
                    attendanceMethod: 'Exempt',
                    gpsAllowed: false,
                    systemAccess: {
                        role: 'CEO',
                        roleExplicitlySet: true,
                        status: 'Active',
                    },
                    tokenVersion: 1,
                    rowVersion: 1,
                };
                await client.query(`INSERT INTO public.employees (
             id, company_id, employee_id, first_name, last_name, email, phone, department_id,
             designation, status, password, must_change_password, account_status,
             role_id, attendance_method, gps_allowed, payroll_eligible, profile_data
           )
           VALUES ($1::uuid, $2, $3, $4, $5, $6, $11, $7::uuid, 'CEO', 'Active', $8, $10, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid, 'Exempt', FALSE, TRUE, $9::jsonb)`, [empUuid, companyId, empCode, firstName, lastName, rawAdminEmail, mgmtDeptId, pwHash, JSON.stringify(ceoProfileData), useInviteLink, cleanAdminPhone]);
                const existingUser = await client.query(`SELECT id FROM public.users WHERE LOWER(TRIM(email)) = $1 LIMIT 1`, [rawAdminEmail]);
                let userId = existingUser.rows[0]?.id;
                let isDefaultMembership = true;
                if (!userId) {
                    const uIns = await client.query(`INSERT INTO public.users (email, phone, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
             VALUES ($1, $5, $2, $3, FALSE, NULL, 'ACTIVE', $4)
             RETURNING id`, [rawAdminEmail, fullName, pwHash, useInviteLink, cleanAdminPhone]);
                    userId = uIns.rows[0].id;
                }
                else {
                    const otherMem = await client.query(`SELECT 1 FROM public.company_memberships WHERE user_id = $1::uuid AND status = 'ACTIVE' LIMIT 1`, [String(userId)]);
                    isDefaultMembership = otherMem.rows.length === 0;
                }
                await client.query(`INSERT INTO public.company_memberships (
             user_id, company_id, employee_record_id, employee_code,
             role_key, role_label, department_access, status, is_billing_admin, is_default
           )
           VALUES ($1::uuid, $2, $3::uuid, $4, 'ceo', 'CEO', 'Management', 'ACTIVE', TRUE, $5)
           ON CONFLICT (user_id, company_id) DO UPDATE SET
             employee_record_id = EXCLUDED.employee_record_id,
             employee_code = EXCLUDED.employee_code,
             role_key = 'ceo',
             role_label = 'CEO',
             department_access = 'Management',
             status = 'ACTIVE',
             is_billing_admin = TRUE,
             revoked_at = NULL,
             updated_at = NOW()`, [String(userId), companyId, empUuid, empCode, isDefaultMembership]);
                if (useInviteLink && hasInvitesTable) {
                    const rawToken = crypto.randomBytes(32).toString('base64url');
                    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
                    const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
                    await client.query(`INSERT INTO public.company_admin_invites (company_id, user_id, email, token_hash, expires_at, created_by_email)
             VALUES ($1, $2::uuid, $3, $4, $5::timestamptz, $6)`, [companyId, String(userId), rawAdminEmail, tokenHash, expiresAt, actor.email]);
                    generatedInvite = {
                        email: rawAdminEmail,
                        invitePath: `/accept-invite?token=${rawToken}`,
                        expiresAt,
                    };
                }
            }
            // Optional atomic initial payment record inside the SAME onboarding transaction
            if (initialPayment && initialPayment.status === 'PAID') {
                const payRef = String(initialPayment.paymentReference || '').trim();
                const payAmt = Number(initialPayment.amount || 0);
                const payDate = initialPayment.paymentDate ? new Date(initialPayment.paymentDate).toISOString() : now.toISOString();
                const payIdemKey = `onboard:${companyId}:${payRef.toLowerCase()}`;
                await client.query(`INSERT INTO public.subscription_payments (
             company_id, subscription_id, plan_id, plan_code, billing_period, duration_days,
             amount, currency, payment_method, payment_reference, payment_date, status,
             submitted_by, verified_by, verified_at, idempotency_key,
             proof_url, proof_filename, period_start, period_end
           )
           VALUES (
             $1, $2::uuid, $3::uuid, $4, $5, $6,
             $7, $8, $9, $10, $11::timestamptz, 'RENEWAL_APPROVED',
             $12, $12, NOW(), $13,
             $14, $15, $16::timestamptz, $17::timestamptz
           )`, [
                    companyId,
                    String(subRes.rows[0].id),
                    planId,
                    planCode,
                    billingCycle,
                    periodDays,
                    payAmt,
                    String(input.currency || 'INR').trim().toUpperCase(),
                    String(initialPayment.paymentMethod || 'BANK_TRANSFER').trim().toUpperCase(),
                    payRef,
                    payDate,
                    actor.email,
                    payIdemKey,
                    initialPayment.proofUrl || null,
                    initialPayment.proofFilename || null,
                    now.toISOString(),
                    endAt.toISOString(),
                ]);
            }
            await client.query(`INSERT INTO public.subscription_history (
           company_id, subscription_id, event_type, new_status, new_plan_code, actor_user_id, actor_email, reason, metadata
         )
         VALUES ($1, $2::uuid, $3, $4, $5, $6::uuid, $7, $8, $9::jsonb)`, [
                companyId,
                String(subRes.rows[0].id),
                startWithTrial ? 'TRIAL_STARTED' : 'COMPANY_CREATED',
                initialStatus,
                planCode,
                actor.userId || null,
                actor.email,
                startWithTrial
                    ? `New company registered with ${trialDays}-day free trial via BUSINZ Super Admin Portal`
                    : `New company registered on ${planCode} (${billingCycle}) via BUSINZ Super Admin Portal`,
                JSON.stringify({
                    startWithTrial,
                    trialDays: startWithTrial ? trialDays : 0,
                    maxEmployeesOverride,
                    customPrice,
                    customModulesCount: requestedKeys.length || null,
                }),
            ]);
            await client.query(`INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'REGISTER_COMPANY', $3, 'companies', $3, $4::jsonb, 'Onboarded new SaaS tenant company', $5)`, [
                actor.userId || null,
                actor.email,
                companyId,
                JSON.stringify({
                    companyCode: cleanCode,
                    name: cleanName,
                    planCode,
                    startWithTrial,
                    trialDays: startWithTrial ? trialDays : 0,
                    maxEmployeesOverride,
                    customPrice,
                    customModulesCount: requestedKeys.length || null,
                    ceoEmail: rawAdminEmail || null,
                    inviteLinkIssued: Boolean(generatedInvite),
                }),
                actor.ipAddress || null,
            ]);
        });
        if (existingIdempotentCompanyId) {
            return this.getCompanyDetail(existingIdempotentCompanyId);
        }
        tenantRepository.invalidateEntitlementCache(companyId);
        const detail = await this.getCompanyDetail(companyId);
        return generatedInvite ? { ...detail, adminInvite: generatedInvite } : detail;
    }
    /**
     * Invalidates prior unused admin invites for a company and generates a fresh 48-hour
     * single-use SHA-256 invite link for the company CEO.
     */
    async resendCompanyAdminInvite(companyId, actor) {
        const cleanId = String(companyId || '').trim();
        if (!(await hasDatabaseTable('company_admin_invites'))) {
            throw Object.assign(new Error('Company invite table is not available.'), { statusCode: 500, code: 'INVITES_UNAVAILABLE' });
        }
        let result = null;
        await withTransaction(async (client) => {
            const ceoRes = await client.query(`SELECT cm.user_id, u.email
         FROM public.company_memberships cm
         JOIN public.users u ON u.id = cm.user_id
         WHERE cm.company_id = $1 AND cm.status = 'ACTIVE' AND LOWER(cm.role_key) = 'ceo'
         ORDER BY cm.created_at ASC
         LIMIT 1`, [cleanId]);
            const ceo = ceoRes.rows[0];
            if (!ceo) {
                throw Object.assign(new Error('No active Company CEO user found for this company.'), {
                    statusCode: 404,
                    code: 'CEO_NOT_FOUND',
                });
            }
            // Mark any prior unused invites for this company as expired so only the newest link is active
            await client.query(`UPDATE public.company_admin_invites
         SET expires_at = NOW() - INTERVAL '1 second'
         WHERE company_id = $1 AND used_at IS NULL`, [cleanId]);
            const rawToken = crypto.randomBytes(32).toString('base64url');
            const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
            const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
            await client.query(`INSERT INTO public.company_admin_invites (company_id, user_id, email, token_hash, expires_at, created_by_email)
         VALUES ($1, $2::uuid, $3, $4, $5::timestamptz, $6)`, [cleanId, String(ceo.user_id), String(ceo.email), tokenHash, expiresAt, actor.email]);
            await client.query(`INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'RESEND_COMPANY_ADMIN_INVITE', $3, 'company_admin_invites', $3, $4::jsonb, 'Reissued one-time CEO setup invite link', $5)`, [
                actor.userId || null,
                actor.email,
                cleanId,
                JSON.stringify({ email: String(ceo.email), expiresAt }),
                actor.ipAddress || null,
            ]);
            result = {
                email: String(ceo.email),
                invitePath: `/accept-invite?token=${rawToken}`,
                expiresAt,
            };
        });
        if (!result)
            throw new Error('Failed to generate invite link.');
        return result;
    }
    async updateCompanyDetails(companyId, updates, actor) {
        const cleanId = String(companyId || '').trim();
        await withTransaction(async (client) => {
            const existing = await client.query(`SELECT * FROM public.companies WHERE id = $1 FOR UPDATE`, [cleanId]);
            if (!existing.rows[0]) {
                throw Object.assign(new Error(`Company "${cleanId}" not found.`), { statusCode: 404, code: 'COMPANY_NOT_FOUND' });
            }
            const prev = existing.rows[0];
            const prevMeta = prev.metadata && typeof prev.metadata === 'object' ? { ...prev.metadata } : {};
            if (updates.gstin !== undefined)
                prevMeta.gstin = String(updates.gstin || '').trim().toUpperCase() || null;
            if (updates.address !== undefined)
                prevMeta.address = String(updates.address || '').trim() || null;
            if (updates.contactPerson !== undefined)
                prevMeta.contactPerson = String(updates.contactPerson || '').trim() || null;
            if (updates.contactEmail !== undefined)
                prevMeta.contactEmail = String(updates.contactEmail || '').trim().toLowerCase() || null;
            if (updates.contactPhone !== undefined)
                prevMeta.contactPhone = String(updates.contactPhone || '').trim() || null;
            await client.query(`UPDATE public.companies
         SET name = COALESCE($2, name),
             legal_name = COALESCE($3, legal_name),
             display_name = COALESCE($4, display_name),
             timezone = COALESCE($5, timezone),
             currency = COALESCE($6, currency),
             billing_email = COALESCE($7, billing_email),
             billing_phone = COALESCE($8, billing_phone),
             metadata = $9::jsonb,
             updated_at = NOW()
         WHERE id = $1`, [
                cleanId,
                updates.name ? String(updates.name).trim() : null,
                updates.legalName ? String(updates.legalName).trim() : null,
                updates.displayName ? String(updates.displayName).trim() : null,
                updates.timezone ? String(updates.timezone).trim() : null,
                updates.currency ? String(updates.currency).trim().toUpperCase() : null,
                updates.contactEmail ? String(updates.contactEmail).trim().toLowerCase() : null,
                updates.contactPhone ? String(updates.contactPhone).trim() : null,
                JSON.stringify(prevMeta),
            ]);
            await client.query(`INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'UPDATE_COMPANY_DETAILS', $3, 'companies', $3, $4::jsonb, $5::jsonb, $6, $7)`, [
                actor.userId || null,
                actor.email,
                cleanId,
                JSON.stringify({
                    name: prev.name,
                    legalName: prev.legal_name,
                    displayName: prev.display_name,
                    timezone: prev.timezone,
                    currency: prev.currency,
                }),
                JSON.stringify(updates),
                updates.reason || 'Updated company details',
                actor.ipAddress || null,
            ]);
        });
        tenantRepository.invalidateEntitlementCache(cleanId);
        return this.getCompanyDetail(cleanId);
    }
    async listAuditLogs(companyId, actionFilter, search, limit = 200) {
        const params = [];
        const clauses = [];
        if (companyId) {
            params.push(companyId);
            clauses.push(`sal.target_company_id = $${params.length}`);
        }
        if (actionFilter && actionFilter.trim() && actionFilter.trim().toUpperCase() !== 'ALL') {
            params.push(actionFilter.trim().toUpperCase());
            clauses.push(`UPPER(sal.action) = $${params.length}`);
        }
        if (search && search.trim()) {
            params.push(`%${search.trim().toLowerCase()}%`);
            const idx = params.length;
            clauses.push(`(LOWER(sal.actor_email) LIKE $${idx} OR LOWER(sal.action) LIKE $${idx} OR LOWER(COALESCE(sal.reason, '')) LIKE $${idx} OR LOWER(COALESCE(sal.target_company_id, '')) LIKE $${idx} OR LOWER(COALESCE(c.name, '')) LIKE $${idx})`);
        }
        const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
        const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
        params.push(safeLimit);
        const res = await query(`SELECT sal.*, c.name AS target_company_name
       FROM public.super_admin_audit_logs sal
       LEFT JOIN public.companies c ON c.id = sal.target_company_id
       ${where}
       ORDER BY sal.created_at DESC
       LIMIT $${params.length}`, params);
        return res.rows;
    }
}
export const platformPortalService = new PlatformPortalService();
//# sourceMappingURL=platformPortalService.js.map