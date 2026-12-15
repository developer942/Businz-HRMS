import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import { query, withTransaction } from '../config/database.js';
import { env } from '../config/env.js';
import { BCRYPT_ROUNDS } from '../repositories/authRepository.js';
import { ACTIVE_EMPLOYEE_SQL_FILTER, employeeLimitService } from './employeeLimitService.js';
import { moduleEntitlementService } from './moduleEntitlementService.js';
import { tenantRepository } from '../repositories/tenantRepository.js';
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
         cs.custom_price,
         cs.custom_duration_days,
         cs.billing_cycle,
         sp.code AS plan_code,
         sp.name AS plan_name,
         sp.max_employees AS plan_max_employees,
         (
           SELECT COUNT(*)::int FROM public.employees e
           WHERE e.company_id = c.id AND ${ACTIVE_EMPLOYEE_SQL_FILTER}
         ) AS active_employees_count,
         (
           SELECT u.email
           FROM public.company_memberships cm
           JOIN public.users u ON u.id = cm.user_id
           WHERE cm.company_id = c.id AND cm.status = 'ACTIVE' AND LOWER(cm.role_key) = 'ceo'
           ORDER BY cm.created_at ASC
           LIMIT 1
         ) AS ceo_email,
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
            return {
                id: String(r.id),
                companyCode: String(r.company_code),
                name: String(r.name),
                legalName: String(r.legal_name || r.name),
                displayName: String(r.display_name || r.name),
                status: String(r.status),
                isGrandfathered: Boolean(r.is_grandfathered),
                timezone: String(r.timezone || 'Asia/Kolkata'),
                currency: String(r.currency || 'INR'),
                planCode: String(r.plan_code || (r.is_grandfathered ? 'GRANDFATHERED_VRM' : 'BASIC')),
                planName: String(r.plan_name || 'Basic Plan'),
                subscriptionStatus: subStatus,
                billingCycle: String(r.billing_cycle || 'MONTHLY'),
                activeEmployees: Number(r.active_employees_count || 0),
                maxEmployees: r.is_grandfathered
                    ? null
                    : (r.max_employees_override ?? r.plan_max_employees ?? null),
                customPrice: r.custom_price !== null && r.custom_price !== undefined ? Number(r.custom_price) : null,
                customDurationDays: r.custom_duration_days !== null && r.custom_duration_days !== undefined ? Number(r.custom_duration_days) : null,
                trialDays: Number(r.trial_days ?? 0),
                trialStartAt: r.trial_start_at ? new Date(r.trial_start_at).toISOString() : null,
                trialEndAt: r.trial_end_at ? new Date(r.trial_end_at).toISOString() : null,
                currentPeriodEnd: r.current_period_end ? new Date(r.current_period_end).toISOString() : null,
                daysRemaining,
                gracePeriodDays: Number(r.grace_period_days ?? 7),
                ceoEmail: r.ceo_email ? String(r.ceo_email) : null,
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
        const [usage, modules, historyRes, paymentsRes, auditRes, notifRes, membersRes, subMetaRes] = await Promise.all([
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
         LIMIT 100`, [cleanId]).catch(() => ({ rows: [] })),
            query(`SELECT custom_price, custom_duration_days, billing_cycle FROM public.company_subscriptions WHERE company_id = $1 LIMIT 1`, [cleanId]).catch(() => ({ rows: [] })),
        ]);
        const subMeta = subMetaRes.rows[0] || {};
        return {
            company: {
                ...snapshot,
                customPrice: subMeta.custom_price !== null && subMeta.custom_price !== undefined ? Number(subMeta.custom_price) : null,
                customDurationDays: subMeta.custom_duration_days !== null && subMeta.custom_duration_days !== undefined ? Number(subMeta.custom_duration_days) : null,
                billingCycle: subMeta.billing_cycle ? String(subMeta.billing_cycle) : 'MONTHLY',
            },
            usage,
            modules,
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
        const startWithTrial = input.startWithTrial !== false;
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
        if (rawAdminEmail || rawAdminPassword) {
            if (!rawAdminEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawAdminEmail)) {
                throw Object.assign(new Error('Please enter a valid Initial Company CEO email address.'), {
                    statusCode: 400,
                    code: 'INVALID_CEO_EMAIL',
                });
            }
            if (!rawAdminPassword || rawAdminPassword.length < 8) {
                throw Object.assign(new Error('Initial Company CEO password must be at least 8 characters long.'), {
                    statusCode: 400,
                    code: 'WEAK_CEO_PASSWORD',
                });
            }
            if (rawAdminEmail === env.SYSTEM_SUPER_ADMIN_EMAIL.trim().toLowerCase()) {
                throw Object.assign(new Error('Cannot assign the Platform Super Admin email as a Company CEO. Please use a dedicated email for this company.'), { statusCode: 400, code: 'PLATFORM_ADMIN_EMAIL_FORBIDDEN' });
            }
        }
        const billingCycle = input.billingCycle && ['MONTHLY', 'ANNUAL', 'CUSTOM'].includes(String(input.billingCycle).toUpperCase())
            ? String(input.billingCycle).toUpperCase()
            : (startWithTrial || planCode === 'CUSTOM' ? 'CUSTOM' : 'MONTHLY');
        const requestedDurationDays = input.durationDays !== undefined && input.durationDays !== null && Number(input.durationDays) > 0
            ? Math.floor(Number(input.durationDays))
            : (billingCycle === 'ANNUAL' ? 365 : 30);
        const companyId = `comp-${cleanCode.toLowerCase().slice(0, 12)}-${crypto.randomBytes(3).toString('hex')}`;
        await withTransaction(async (client) => {
            const dupCode = await client.query(`SELECT id FROM public.companies WHERE UPPER(company_code) = $1 LIMIT 1`, [cleanCode]);
            if (dupCode.rows[0]) {
                throw Object.assign(new Error(`Company code "${cleanCode}" already exists.`), { statusCode: 409, code: 'DUPLICATE_COMPANY_CODE' });
            }
            if (rawAdminEmail) {
                const superCheck = await client.query(`SELECT id, is_platform_super_admin FROM public.users WHERE LOWER(TRIM(email)) = $1 LIMIT 1`, [rawAdminEmail]);
                if (superCheck.rows[0]?.is_platform_super_admin) {
                    throw Object.assign(new Error('Cannot assign a Platform Super Admin account as a Company CEO. Please use a dedicated company CEO email.'), { statusCode: 400, code: 'PLATFORM_ADMIN_EMAIL_FORBIDDEN' });
                }
            }
            const planRes = await client.query(`SELECT id, code, default_grace_days FROM public.subscription_plans WHERE code = $1 AND is_active = TRUE LIMIT 1`, [planCode]);
            if (!planRes.rows[0]) {
                throw Object.assign(new Error(`Subscription plan "${planCode}" not found.`), { statusCode: 404, code: 'PLAN_NOT_FOUND' });
            }
            const planId = String(planRes.rows[0].id);
            const graceDays = input.gracePeriodDays !== undefined && Number.isFinite(Number(input.gracePeriodDays))
                ? Math.max(0, Math.floor(Number(input.gracePeriodDays)))
                : Number(planRes.rows[0].default_grace_days ?? 7);
            const initialStatus = startWithTrial ? 'TRIAL_ACTIVE' : 'ACTIVE';
            const now = new Date();
            const periodDays = startWithTrial ? trialDays : requestedDurationDays;
            const endAt = new Date(now.getTime() + periodDays * 24 * 60 * 60 * 1000);
            await client.query(`INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered, timezone, currency)
         VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7, $8)`, [
                companyId,
                cleanCode,
                cleanName,
                String(input.legalName || cleanName).trim(),
                String(input.displayName || cleanName).trim(),
                initialStatus,
                String(input.timezone || 'Asia/Kolkata').trim(),
                String(input.currency || 'INR').trim().toUpperCase(),
            ]);
            const subRes = await client.query(`INSERT INTO public.company_subscriptions (
           company_id, plan_id, status, is_grandfathered, auto_suspend_exempt,
           trial_days, trial_start_at, trial_end_at, current_period_start,
           current_period_end, grace_period_days, max_employees_override,
           custom_price, custom_duration_days, billing_cycle
         )
         VALUES ($1, $2::uuid, $3, FALSE, FALSE, $4, $5::timestamptz, $6::timestamptz, $7::timestamptz, $8::timestamptz, $9, $10, $11, $12, $13)
         RETURNING id`, [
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
                const entReason = planCode === 'CUSTOM'
                    ? 'Custom Enterprise Plan module configuration'
                    : 'Custom company onboarding module selection';
                for (const key of catalogMap.keys()) {
                    await client.query(`INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
             VALUES ($1, $2, $3, 'OVERRIDE', $4, $5)
             ON CONFLICT (company_id, module_key) DO UPDATE SET
               is_enabled = EXCLUDED.is_enabled,
               source = 'OVERRIDE',
               updated_by = EXCLUDED.updated_by,
               reason = EXCLUDED.reason,
               updated_at = NOW()`, [companyId, key, enabledSet.has(key), actor.email, entReason]);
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
            // Provision initial company CEO user (strictly isolated to this company, never Platform Super Admin)
            if (rawAdminEmail && rawAdminPassword) {
                const pwHash = await bcrypt.hash(rawAdminPassword, BCRYPT_ROUNDS);
                const empUuid = crypto.randomUUID();
                const empCode = `${cleanCode}-001`;
                const fullName = rawAdminName || `${cleanName} CEO`;
                const [firstName, ...restName] = fullName.split(/\s+/);
                const lastName = restName.join(' ') || 'CEO';
                const ceoProfileData = {
                    firstName,
                    lastName,
                    email: rawAdminEmail,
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
             id, company_id, employee_id, first_name, last_name, email, department_id,
             designation, status, password, must_change_password, account_status,
             role_id, attendance_method, gps_allowed, payroll_eligible, profile_data
           )
           VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::uuid, 'CEO', 'Active', $8, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid, 'Exempt', FALSE, TRUE, $9::jsonb)`, [empUuid, companyId, empCode, firstName, lastName, rawAdminEmail, mgmtDeptId, pwHash, JSON.stringify(ceoProfileData)]);
                const existingUser = await client.query(`SELECT id FROM public.users WHERE LOWER(TRIM(email)) = $1 LIMIT 1`, [rawAdminEmail]);
                let userId = existingUser.rows[0]?.id;
                let isDefaultMembership = true;
                if (!userId) {
                    const uIns = await client.query(`INSERT INTO public.users (email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
             VALUES ($1, $2, $3, FALSE, NULL, 'ACTIVE', FALSE)
             RETURNING id`, [rawAdminEmail, fullName, pwHash]);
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
           actor_user_id, actor_email, action, target_company_id, target_entity_type, target_entity_id, new_values, reason
         )
         VALUES ($1::uuid, $2, 'REGISTER_COMPANY', $3, 'companies', $3, $4::jsonb, 'Onboarded new SaaS tenant company')`, [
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
                }),
            ]);
        });
        tenantRepository.invalidateEntitlementCache(companyId);
        return this.getCompanyDetail(companyId);
    }
    async updateCompanyDetails(companyId, updates, actor) {
        const cleanId = String(companyId || '').trim();
        await withTransaction(async (client) => {
            const existing = await client.query(`SELECT * FROM public.companies WHERE id = $1 FOR UPDATE`, [cleanId]);
            if (!existing.rows[0]) {
                throw Object.assign(new Error(`Company "${cleanId}" not found.`), { statusCode: 404, code: 'COMPANY_NOT_FOUND' });
            }
            await client.query(`UPDATE public.companies
         SET name = COALESCE($2, name),
             legal_name = COALESCE($3, legal_name),
             display_name = COALESCE($4, display_name),
             timezone = COALESCE($5, timezone),
             currency = COALESCE($6, currency),
             updated_at = NOW()
         WHERE id = $1`, [
                cleanId,
                updates.name ? String(updates.name).trim() : null,
                updates.legalName ? String(updates.legalName).trim() : null,
                updates.displayName ? String(updates.displayName).trim() : null,
                updates.timezone ? String(updates.timezone).trim() : null,
                updates.currency ? String(updates.currency).trim().toUpperCase() : null,
            ]);
            await client.query(`INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type, target_entity_id, new_values, reason
         )
         VALUES ($1::uuid, $2, 'UPDATE_COMPANY_DETAILS', $3, 'companies', $3, $4::jsonb, 'Updated company metadata')`, [actor.userId || null, actor.email, cleanId, JSON.stringify(updates)]);
        });
        tenantRepository.invalidateEntitlementCache(cleanId);
        return this.getCompanyDetail(cleanId);
    }
    async listAuditLogs(companyId) {
        const params = [];
        const where = companyId ? (params.push(companyId), `WHERE target_company_id = $1`) : '';
        const res = await query(`SELECT * FROM public.super_admin_audit_logs ${where} ORDER BY created_at DESC LIMIT 100`, params);
        return res.rows;
    }
}
export const platformPortalService = new PlatformPortalService();
//# sourceMappingURL=platformPortalService.js.map