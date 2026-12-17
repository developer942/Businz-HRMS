import { hasDatabaseTable, query, runWithTenantContext } from '../config/database.js';
import { memoryCache } from '../services/cacheService.js';
const ENTITLEMENT_CACHE_PREFIX = 'tenant:entitlement:';
const ENTITLEMENT_CACHE_TTL_MS = 15_000;
export function mapRoleKeyToUserRole(roleKey, roleLabel) {
    const key = String(roleKey || '').trim().toLowerCase();
    const label = String(roleLabel || '').trim().toLowerCase();
    // Company roles NEVER auto-grant Platform Super Admin
    if (key === 'ceo' || label === 'ceo')
        return 'CEO';
    if (key === 'hr_admin' || key === 'hr' || label.includes('hr'))
        return 'HR Manager';
    if (key === 'finance_manager' || key === 'accounts' || label.includes('finance') || label.includes('account')) {
        return 'Finance Manager';
    }
    if (key === 'dept_manager' || key === 'department_manager' || label.includes('department manager')) {
        return 'Department Manager';
    }
    if (key === 'manager' || label === 'manager')
        return 'Manager';
    return 'Employee';
}
export class TenantRepository {
    async isSaaSIdentityReady() {
        try {
            const [hasUsers, hasCompanies, hasMemberships] = await Promise.all([
                hasDatabaseTable('users'),
                hasDatabaseTable('companies'),
                hasDatabaseTable('company_memberships'),
            ]);
            return hasUsers && hasCompanies && hasMemberships;
        }
        catch {
            return false;
        }
    }
    invalidateEntitlementCache(companyId) {
        if (!companyId) {
            memoryCache.invalidatePattern(ENTITLEMENT_CACHE_PREFIX);
            return;
        }
        memoryCache.invalidate(`${ENTITLEMENT_CACHE_PREFIX}${companyId}`);
    }
    async findPlatformUserByIdentifier(identifier, targetCompanyId) {
        const clean = String(identifier || '').trim();
        if (!clean)
            return null;
        if (!(await hasDatabaseTable('users')))
            return null;
        const cleanLower = clean.toLowerCase();
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean);
        return runWithTenantContext(null, true, async () => {
            let result;
            if (cleanLower.includes('@')) {
                result = await query(`SELECT * FROM public.users WHERE LOWER(TRIM(email)) = $1 LIMIT 1`, [cleanLower]);
            }
            else if (isUuid) {
                result = await query(`SELECT u.*
           FROM public.users u
           LEFT JOIN public.company_memberships cm ON cm.user_id = u.id
           WHERE u.id = $1::uuid OR cm.employee_record_id = $1::uuid
           ORDER BY cm.is_default DESC NULLS LAST, cm.created_at ASC NULLS LAST
           LIMIT 1`, [clean]);
            }
            else if (targetCompanyId) {
                result = await query(`SELECT u.*
           FROM public.users u
           JOIN public.company_memberships cm ON cm.user_id = u.id
           WHERE LOWER(TRIM(cm.employee_code)) = $1
             AND cm.company_id = $2
           ORDER BY cm.is_default DESC, cm.created_at ASC
           LIMIT 1`, [cleanLower, targetCompanyId]);
            }
            else {
                result = await query(`SELECT u.*
           FROM public.users u
           JOIN public.company_memberships cm ON cm.user_id = u.id
           WHERE LOWER(TRIM(cm.employee_code)) = $1
           ORDER BY cm.is_default DESC, cm.created_at ASC
           LIMIT 1`, [cleanLower]);
            }
            const row = result.rows[0];
            if (!row)
                return null;
            return {
                id: String(row.id),
                email: String(row.email || '').trim().toLowerCase(),
                phone: row.phone ? String(row.phone).trim() : undefined,
                fullName: String(row.full_name || 'Staff').trim(),
                passwordHash: String(row.password_hash || ''),
                legacyPlainPassword: row.legacy_plain_password ? String(row.legacy_plain_password) : undefined,
                isPlatformSuperAdmin: Boolean(row.is_platform_super_admin),
                platformRole: row.platform_role === 'PLATFORM_SUPER_ADMIN' ? 'PLATFORM_SUPER_ADMIN' : null,
                mfaEnabled: Boolean(row.mfa_enabled),
                accountStatus: String(row.account_status || 'ACTIVE').toUpperCase() || 'ACTIVE',
                mustChangePassword: Boolean(row.must_change_password),
                tokenVersion: Number(row.token_version) || 1,
                lastLoginAt: row.last_login_at ? new Date(row.last_login_at).toISOString() : undefined,
                passwordChangedAt: row.password_changed_at ? new Date(row.password_changed_at).toISOString() : undefined,
            };
        });
    }
    async getAuthorizedMemberships(userId) {
        if (!userId || !(await this.isSaaSIdentityReady()))
            return [];
        const hasSubs = await hasDatabaseTable('company_subscriptions');
        const hasPlans = await hasDatabaseTable('subscription_plans');
        const res = await runWithTenantContext(null, true, () => query(`SELECT
           cm.id AS membership_id,
           cm.user_id,
           cm.company_id,
           cm.employee_record_id,
           cm.employee_code,
           cm.role_key,
           cm.role_label,
           cm.department_access,
           cm.branch_access,
           cm.status AS membership_status,
           cm.is_billing_admin,
           cm.is_default,
           c.company_code,
           c.name AS company_name,
           c.legal_name,
           c.display_name,
           c.status AS company_status,
           c.is_grandfathered,
           c.timezone,
           c.currency
           ${hasSubs ? ', cs.status AS subscription_status' : ", 'ACTIVE'::text AS subscription_status"}
           ${hasPlans ? ', sp.code AS plan_code, sp.name AS plan_name, sp.max_employees' : ", 'STANDARD'::text AS plan_code, 'Standard Plan'::text AS plan_name, NULL::integer AS max_employees"}
         FROM public.company_memberships cm
         JOIN public.companies c ON c.id = cm.company_id
         ${hasSubs ? 'LEFT JOIN public.company_subscriptions cs ON cs.company_id = c.id' : ''}
         ${hasPlans && hasSubs ? 'LEFT JOIN public.subscription_plans sp ON sp.id = cs.plan_id' : ''}
         WHERE cm.user_id = $1::uuid
           AND cm.status = 'ACTIVE'
           AND c.status <> 'ARCHIVED'
         ORDER BY cm.is_default DESC, c.is_grandfathered DESC, cm.created_at ASC`, [userId]));
        const summaries = [];
        for (const row of res.rows) {
            const rowCompanyId = String(row.company_id);
            const { enabledModules, subStatus, planCode, planName, maxEmployees } = await runWithTenantContext(rowCompanyId, false, async () => {
                const mods = await this.getEnabledModuleKeys(rowCompanyId);
                let statusVal = row.subscription_status ? String(row.subscription_status) : null;
                let pCode = row.plan_code ? String(row.plan_code) : null;
                let pName = row.plan_name ? String(row.plan_name) : null;
                let maxEmp = row.max_employees !== null && row.max_employees !== undefined ? Number(row.max_employees) : null;
                if (hasSubs && !statusVal) {
                    const subRes = await query(`SELECT cs.status AS subscription_status
                      ${hasPlans ? ', sp.code AS plan_code, sp.name AS plan_name, sp.max_employees' : ''}
                 FROM public.company_subscriptions cs
                 ${hasPlans ? 'LEFT JOIN public.subscription_plans sp ON sp.id = cs.plan_id' : ''}
                WHERE cs.company_id = $1
                LIMIT 1`, [rowCompanyId]).catch(() => ({ rows: [] }));
                    if (subRes.rows[0]) {
                        statusVal = subRes.rows[0].subscription_status ? String(subRes.rows[0].subscription_status) : null;
                        pCode = subRes.rows[0].plan_code ? String(subRes.rows[0].plan_code) : pCode;
                        pName = subRes.rows[0].plan_name ? String(subRes.rows[0].plan_name) : pName;
                        maxEmp = subRes.rows[0].max_employees !== null && subRes.rows[0].max_employees !== undefined ? Number(subRes.rows[0].max_employees) : maxEmp;
                    }
                }
                return { enabledModules: mods, subStatus: statusVal, planCode: pCode, planName: pName, maxEmployees: maxEmp };
            });
            summaries.push({
                membershipId: String(row.membership_id),
                userId: String(row.user_id),
                companyId: rowCompanyId,
                companyCode: String(row.company_code || rowCompanyId),
                companyName: String(row.company_name || rowCompanyId),
                legalName: String(row.legal_name || row.company_name || rowCompanyId),
                displayName: String(row.display_name || row.company_name || rowCompanyId),
                companyStatus: String(row.company_status || 'ACTIVE'),
                isGrandfathered: Boolean(row.is_grandfathered),
                timezone: String(row.timezone || 'Asia/Kolkata'),
                currency: String(row.currency || 'INR'),
                employeeRecordId: row.employee_record_id ? String(row.employee_record_id) : undefined,
                employeeCode: row.employee_code ? String(row.employee_code) : undefined,
                roleKey: String(row.role_key || 'employee'),
                roleLabel: String(row.role_label || 'Employee'),
                role: mapRoleKeyToUserRole(row.role_key, row.role_label),
                departmentAccess: row.department_access ? String(row.department_access) : undefined,
                branchAccess: row.branch_access ? String(row.branch_access) : undefined,
                status: String(row.membership_status || 'ACTIVE'),
                isBillingAdmin: Boolean(row.is_billing_admin),
                isDefault: Boolean(row.is_default),
                subscriptionStatus: (subStatus || 'ACTIVE'),
                planCode: planCode || undefined,
                planName: planName || undefined,
                maxEmployees,
                enabledModules,
            });
        }
        return summaries;
    }
    async findMembershipForUserCompany(userId, companyId) {
        const cleanCompanyId = String(companyId || '').trim();
        if (!userId || !cleanCompanyId)
            return null;
        const all = await this.getAuthorizedMemberships(userId);
        return all.find((m) => m.companyId === cleanCompanyId) || null;
    }
    async getEnabledModuleKeys(companyId) {
        const cleanId = String(companyId || '').trim();
        if (!cleanId)
            return [];
        if (!(await hasDatabaseTable('company_module_entitlements'))) {
            return [];
        }
        const hasCatalog = await hasDatabaseTable('modules_catalog').catch(() => false);
        const res = await runWithTenantContext(cleanId, false, () => hasCatalog
            ? query(`SELECT cme.module_key
             FROM public.company_module_entitlements cme
             LEFT JOIN public.modules_catalog mc ON mc.module_key = cme.module_key
             WHERE cme.company_id = $1
               AND cme.is_enabled = TRUE
               AND COALESCE(mc.is_active, TRUE) = TRUE
             ORDER BY cme.module_key ASC`, [cleanId])
            : query(`SELECT module_key
             FROM public.company_module_entitlements
             WHERE company_id = $1 AND is_enabled = TRUE
             ORDER BY module_key ASC`, [cleanId]));
        return res.rows.map((r) => String(r.module_key));
    }
    async getCompanyEntitlementSnapshot(companyId) {
        const cleanId = String(companyId || '').trim();
        if (!cleanId)
            return null;
        const isTestEnv = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
        const cacheKey = `${ENTITLEMENT_CACHE_PREFIX}${cleanId}`;
        if (!isTestEnv) {
            const cached = memoryCache.get(cacheKey);
            if (cached)
                return cached;
        }
        if (!(await hasDatabaseTable('companies')))
            return null;
        const hasSubs = await hasDatabaseTable('company_subscriptions');
        const hasPlans = await hasDatabaseTable('subscription_plans');
        const res = await runWithTenantContext(cleanId, false, () => query(`SELECT
           c.id AS company_id,
           c.company_code,
           c.name AS company_name,
           c.legal_name,
           c.display_name,
           c.status AS company_status,
           c.is_grandfathered,
           c.timezone,
           c.currency
           ${hasSubs
            ? `, cs.id AS subscription_id, cs.status AS subscription_status, cs.auto_suspend_exempt,
                  cs.trial_days, cs.trial_start_at, cs.trial_end_at, cs.current_period_start,
                  cs.current_period_end, cs.grace_period_days, cs.grace_end_at,
                  cs.max_employees_override, cs.override_expires_at`
            : `, NULL::uuid AS subscription_id, 'ACTIVE'::text AS subscription_status, c.is_grandfathered AS auto_suspend_exempt,
                  0 AS trial_days, NULL::timestamptz AS trial_start_at, NULL::timestamptz AS trial_end_at,
                  NULL::timestamptz AS current_period_start, NULL::timestamptz AS current_period_end,
                  7 AS grace_period_days, NULL::timestamptz AS grace_end_at,
                  NULL::integer AS max_employees_override, NULL::timestamptz AS override_expires_at`}
           ${hasPlans && hasSubs
            ? `, sp.id AS plan_id, sp.code AS plan_code, sp.name AS plan_name, sp.max_employees`
            : `, NULL::uuid AS plan_id, 'GRANDFATHERED_VRM'::text AS plan_code, 'VRM Legacy Enterprise'::text AS plan_name, NULL::integer AS max_employees`}
         FROM public.companies c
         ${hasSubs ? 'LEFT JOIN public.company_subscriptions cs ON cs.company_id = c.id' : ''}
         ${hasPlans && hasSubs ? 'LEFT JOIN public.subscription_plans sp ON sp.id = cs.plan_id' : ''}
         WHERE c.id = $1
         LIMIT 1`, [cleanId]));
        const row = res.rows[0];
        if (!row)
            return null;
        const enabledModules = await this.getEnabledModuleKeys(cleanId);
        const snapshot = {
            companyId: String(row.company_id),
            companyCode: String(row.company_code || row.company_id),
            companyName: String(row.company_name || row.company_id),
            legalName: String(row.legal_name || row.company_name || row.company_id),
            displayName: String(row.display_name || row.company_name || row.company_id),
            companyStatus: String(row.company_status || 'ACTIVE'),
            isGrandfathered: Boolean(row.is_grandfathered),
            autoSuspendExempt: Boolean(row.auto_suspend_exempt || row.is_grandfathered),
            timezone: String(row.timezone || 'Asia/Kolkata'),
            currency: String(row.currency || 'INR'),
            subscriptionId: row.subscription_id ? String(row.subscription_id) : undefined,
            subscriptionStatus: String(row.subscription_status || 'ACTIVE'),
            planId: row.plan_id ? String(row.plan_id) : undefined,
            planCode: String(row.plan_code || (row.is_grandfathered ? 'GRANDFATHERED_VRM' : 'STANDARD')),
            planName: String(row.plan_name || 'Standard Plan'),
            maxEmployees: row.max_employees !== null && row.max_employees !== undefined ? Number(row.max_employees) : null,
            maxEmployeesOverride: row.max_employees_override !== null && row.max_employees_override !== undefined
                ? Number(row.max_employees_override)
                : null,
            overrideExpiresAt: row.override_expires_at ? new Date(row.override_expires_at).toISOString() : null,
            trialDays: row.trial_days !== null && row.trial_days !== undefined ? Number(row.trial_days) : null,
            trialStartAt: row.trial_start_at ? new Date(row.trial_start_at).toISOString() : null,
            trialEndAt: row.trial_end_at ? new Date(row.trial_end_at).toISOString() : null,
            currentPeriodStart: row.current_period_start ? new Date(row.current_period_start).toISOString() : null,
            currentPeriodEnd: row.current_period_end ? new Date(row.current_period_end).toISOString() : null,
            gracePeriodDays: Number(row.grace_period_days ?? 7),
            graceEndAt: row.grace_end_at ? new Date(row.grace_end_at).toISOString() : null,
            enabledModules,
        };
        if (!isTestEnv) {
            memoryCache.set(cacheKey, snapshot, ENTITLEMENT_CACHE_TTL_MS);
        }
        return snapshot;
    }
    evaluateSubscriptionAccess(snapshot, options) {
        // Non-negotiable VRM preservation: grandfathered company NEVER hits trial/subscription suspension
        if (snapshot.isGrandfathered || snapshot.autoSuspendExempt) {
            return {
                allowed: true,
                inGracePeriod: false,
                effectiveStatus: 'ACTIVE',
                daysRemaining: null,
            };
        }
        if (snapshot.companyStatus === 'ARCHIVED') {
            return {
                allowed: false,
                inGracePeriod: false,
                effectiveStatus: 'ARCHIVED',
                code: 'COMPANY_ARCHIVED',
                statusCode: 403,
                message: 'This company workspace has been archived. Contact BUSINZ support for assistance.',
            };
        }
        if (snapshot.companyStatus === 'SUSPENDED' || snapshot.subscriptionStatus === 'SUSPENDED') {
            if (options?.allowRenewalRoutes) {
                return {
                    allowed: true,
                    inGracePeriod: false,
                    effectiveStatus: 'SUSPENDED',
                    code: 'COMPANY_SUSPENDED',
                };
            }
            return {
                allowed: false,
                inGracePeriod: false,
                effectiveStatus: 'SUSPENDED',
                code: 'COMPANY_SUSPENDED',
                statusCode: 403,
                message: 'Company subscription access is suspended. Please complete renewal verification to restore access.',
            };
        }
        if (snapshot.subscriptionStatus === 'REACTIVATION_PENDING') {
            if (options?.allowRenewalRoutes) {
                return { allowed: true, inGracePeriod: false, effectiveStatus: 'REACTIVATION_PENDING', code: 'SUBSCRIPTION_EXPIRED' };
            }
            return {
                allowed: false,
                inGracePeriod: false,
                effectiveStatus: 'REACTIVATION_PENDING',
                code: 'SUBSCRIPTION_EXPIRED',
                statusCode: 402,
                message: 'Subscription reactivation is pending platform administrator payment verification.',
            };
        }
        const nowMs = (options?.nowUtc || new Date()).getTime();
        const graceDays = Math.max(0, Number(snapshot.gracePeriodDays ?? 7));
        const graceMs = graceDays * 24 * 60 * 60 * 1000;
        // Trial lifecycle evaluation using authoritative server UTC clock
        const isTrialStatus = ['TRIAL_PENDING', 'TRIAL_ACTIVE', 'TRIAL_EXPIRING', 'TRIAL_EXPIRED'].includes(snapshot.subscriptionStatus);
        if (isTrialStatus) {
            if (snapshot.subscriptionStatus === 'TRIAL_EXPIRED') {
                if (options?.allowRenewalRoutes) {
                    return { allowed: true, inGracePeriod: false, effectiveStatus: 'TRIAL_EXPIRED', code: 'TRIAL_EXPIRED' };
                }
                return {
                    allowed: false,
                    inGracePeriod: false,
                    effectiveStatus: 'TRIAL_EXPIRED',
                    code: 'TRIAL_EXPIRED',
                    statusCode: 402,
                    message: 'Your free trial has expired. Please renew or upgrade your subscription to continue.',
                };
            }
            if (snapshot.trialEndAt) {
                const trialEndMs = new Date(snapshot.trialEndAt).getTime();
                if (nowMs > trialEndMs) {
                    if (options?.allowRenewalRoutes) {
                        return { allowed: true, inGracePeriod: false, effectiveStatus: 'TRIAL_EXPIRED', code: 'TRIAL_EXPIRED' };
                    }
                    return {
                        allowed: false,
                        inGracePeriod: false,
                        effectiveStatus: 'TRIAL_EXPIRED',
                        code: 'TRIAL_EXPIRED',
                        statusCode: 402,
                        message: 'Your free trial period has ended. Please select a plan to restore workspace access.',
                    };
                }
                const daysRemaining = Math.max(0, Math.ceil((trialEndMs - nowMs) / (24 * 60 * 60 * 1000)));
                return {
                    allowed: true,
                    inGracePeriod: false,
                    effectiveStatus: daysRemaining <= 1 ? 'TRIAL_EXPIRING' : 'TRIAL_ACTIVE',
                    daysRemaining,
                };
            }
        }
        // Paid subscription expiration + configurable grace period evaluation
        if (snapshot.currentPeriodEnd) {
            const periodEndMs = new Date(snapshot.currentPeriodEnd).getTime();
            if (nowMs > periodEndMs) {
                const effectiveGraceEndMs = snapshot.graceEndAt
                    ? new Date(snapshot.graceEndAt).getTime()
                    : periodEndMs + graceMs;
                if (graceDays > 0 && nowMs <= effectiveGraceEndMs) {
                    const graceDaysLeft = Math.max(0, Math.ceil((effectiveGraceEndMs - nowMs) / (24 * 60 * 60 * 1000)));
                    return {
                        allowed: true,
                        inGracePeriod: true,
                        effectiveStatus: 'GRACE_PERIOD',
                        daysRemaining: graceDaysLeft,
                    };
                }
                if (options?.allowRenewalRoutes) {
                    return {
                        allowed: true,
                        inGracePeriod: false,
                        effectiveStatus: 'SUSPENDED',
                        code: 'SUBSCRIPTION_EXPIRED',
                    };
                }
                return {
                    allowed: false,
                    inGracePeriod: false,
                    effectiveStatus: 'SUSPENDED',
                    code: 'SUBSCRIPTION_EXPIRED',
                    statusCode: 402,
                    message: 'Your company subscription and grace period have expired. Please submit renewal payment to reactivate.',
                };
            }
            const daysRemaining = Math.max(0, Math.ceil((periodEndMs - nowMs) / (24 * 60 * 60 * 1000)));
            return {
                allowed: true,
                inGracePeriod: false,
                effectiveStatus: daysRemaining <= 7 ? 'EXPIRING' : 'ACTIVE',
                daysRemaining,
            };
        }
        return {
            allowed: true,
            inGracePeriod: false,
            effectiveStatus: snapshot.subscriptionStatus || 'ACTIVE',
            daysRemaining: null,
        };
    }
}
export const tenantRepository = new TenantRepository();
//# sourceMappingURL=tenantRepository.js.map