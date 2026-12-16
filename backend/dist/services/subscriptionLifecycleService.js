import { withTransaction } from '../config/database.js';
import { tenantRepository } from '../repositories/tenantRepository.js';
export class SubscriptionLifecycleService {
    /**
     * Starts a configurable free trial (default 3 days; supports 7, 14, 30, or custom days)
     * using authoritative UTC server timestamps. Blocks VRM ('company-a') from entering trial
     * and prevents unauthorized repeated free trials.
     */
    async startCompanyTrial(companyId, input) {
        const cleanCompanyId = String(companyId || '').trim();
        const trialDays = input.trialDays !== undefined ? Number(input.trialDays) : 3;
        if (!cleanCompanyId || !Number.isInteger(trialDays) || trialDays < 1 || trialDays > 365) {
            throw Object.assign(new Error('trialDays must be an integer between 1 and 365.'), {
                statusCode: 400,
                code: 'INVALID_TRIAL_DAYS',
            });
        }
        const planCode = String(input.planCode || 'STANDARD').trim().toUpperCase();
        const startAt = input.startAtUtc ? new Date(input.startAtUtc) : new Date();
        if (Number.isNaN(startAt.getTime())) {
            throw Object.assign(new Error('Invalid startAtUtc timestamp.'), { statusCode: 400, code: 'INVALID_TIMESTAMP' });
        }
        const endAt = new Date(startAt.getTime() + trialDays * 24 * 60 * 60 * 1000);
        const nowMs = Date.now();
        const initialStatus = startAt.getTime() > nowMs ? 'TRIAL_PENDING' : 'TRIAL_ACTIVE';
        let resultRow = null;
        await withTransaction(async (client) => {
            const compRes = await client.query(`SELECT id, is_grandfathered FROM public.companies WHERE id = $1 FOR UPDATE`, [cleanCompanyId]);
            if (!compRes.rows[0]) {
                throw Object.assign(new Error(`Company "${cleanCompanyId}" not found.`), { statusCode: 404, code: 'COMPANY_NOT_FOUND' });
            }
            if (compRes.rows[0].is_grandfathered || cleanCompanyId === 'company-a') {
                throw Object.assign(new Error('VRM Structures (company-a) is grandfathered and must never be placed on a free trial.'), { statusCode: 403, code: 'GRANDFATHERED_TENANT_PROTECTED' });
            }
            const planRes = await client.query(`SELECT id, code, default_grace_days FROM public.subscription_plans WHERE code = $1 AND is_active = TRUE LIMIT 1`, [planCode]);
            if (!planRes.rows[0]) {
                throw Object.assign(new Error(`Plan "${planCode}" not found.`), { statusCode: 404, code: 'PLAN_NOT_FOUND' });
            }
            const planId = String(planRes.rows[0].id);
            const graceDays = Number(planRes.rows[0].default_grace_days ?? 7);
            const priorTrialRes = await client.query(`SELECT EXISTS (
           SELECT 1 FROM public.subscription_history
           WHERE company_id = $1 AND event_type IN ('TRIAL_STARTED', 'TRIAL_EXPIRED')
         ) AS had_prior_trial`, [cleanCompanyId]);
            const existingSubRes = await client.query(`SELECT id, status, trial_start_at FROM public.company_subscriptions WHERE company_id = $1 FOR UPDATE`, [cleanCompanyId]);
            const hadPriorTrial = Boolean(priorTrialRes.rows[0]?.had_prior_trial || existingSubRes.rows[0]?.trial_start_at);
            if (hadPriorTrial && !input.allowRepeatTrialOverride) {
                throw Object.assign(new Error('Company has already used its free trial. Repeated free trials are blocked unless explicitly overridden by a Platform Super Admin.'), { statusCode: 409, code: 'DUPLICATE_FREE_TRIAL_BLOCKED' });
            }
            if (existingSubRes.rows[0]) {
                const upd = await client.query(`UPDATE public.company_subscriptions
           SET plan_id = $2::uuid,
               status = $3,
               trial_days = $4,
               trial_start_at = $5::timestamptz,
               trial_end_at = $6::timestamptz,
               current_period_start = $5::timestamptz,
               current_period_end = $6::timestamptz,
               grace_period_days = $7,
               grace_end_at = NULL,
               max_employees_override = $8,
               updated_at = NOW()
           WHERE company_id = $1
           RETURNING *`, [
                    cleanCompanyId,
                    planId,
                    initialStatus,
                    trialDays,
                    startAt.toISOString(),
                    endAt.toISOString(),
                    graceDays,
                    input.maxEmployeesOverride ?? null,
                ]);
                resultRow = upd.rows[0];
            }
            else {
                const ins = await client.query(`INSERT INTO public.company_subscriptions (
             company_id, plan_id, status, is_grandfathered, auto_suspend_exempt,
             trial_days, trial_start_at, trial_end_at, current_period_start,
             current_period_end, grace_period_days, max_employees_override, billing_cycle
           )
           VALUES ($1, $2::uuid, $3, FALSE, FALSE, $4, $5::timestamptz, $6::timestamptz, $5::timestamptz, $6::timestamptz, $7, $8, 'CUSTOM')
           RETURNING *`, [
                    cleanCompanyId,
                    planId,
                    initialStatus,
                    trialDays,
                    startAt.toISOString(),
                    endAt.toISOString(),
                    graceDays,
                    input.maxEmployeesOverride ?? null,
                ]);
                resultRow = ins.rows[0];
            }
            await client.query(`UPDATE public.companies SET status = $2, updated_at = NOW() WHERE id = $1`, [cleanCompanyId, initialStatus]);
            // Provision trial module entitlements (custom moduleKeys if given, else plan defaults)
            await client.query(`DELETE FROM public.company_module_entitlements WHERE company_id = $1`, [cleanCompanyId]);
            if (Array.isArray(input.moduleKeys) && input.moduleKeys.length > 0) {
                for (const modKey of Array.from(new Set(input.moduleKeys))) {
                    await client.query(`INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
             SELECT $1, mc.module_key, TRUE, 'OVERRIDE', $3, 'Trial custom module access'
             FROM public.modules_catalog mc WHERE mc.module_key = $2
             ON CONFLICT (company_id, module_key) DO NOTHING`, [cleanCompanyId, modKey, input.actorEmail]);
                }
            }
            else {
                await client.query(`INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
           SELECT $1, pmm.module_key, pmm.is_enabled, 'PLAN', $3, 'Trial plan default modules'
           FROM public.plan_module_mappings pmm WHERE pmm.plan_id = $2::uuid`, [cleanCompanyId, planId, input.actorEmail]);
            }
            await client.query(`INSERT INTO public.subscription_history (
           company_id, subscription_id, event_type, new_status, new_plan_code,
           actor_user_id, actor_email, reason, metadata
         )
         VALUES ($1, $2::uuid, 'TRIAL_STARTED', $3, $4, $5::uuid, $6, $7, $8::jsonb)`, [
                cleanCompanyId,
                String(resultRow.id),
                initialStatus,
                planCode,
                input.actorUserId || null,
                input.actorEmail,
                input.reason || `Started ${trialDays}-day free trial on ${planCode}`,
                JSON.stringify({ trialDays, startAt: startAt.toISOString(), endAt: endAt.toISOString() }),
            ]);
            await client.query(`INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'START_COMPANY_TRIAL', $3, 'company_subscriptions', $4, $5::jsonb, $6::jsonb, $7, $8)`, [
                input.actorUserId || null,
                input.actorEmail,
                cleanCompanyId,
                String(resultRow.id),
                existingSubRes.rows[0] ? JSON.stringify({ status: existingSubRes.rows[0].status, trialStartAt: existingSubRes.rows[0].trial_start_at }) : null,
                JSON.stringify({ planCode, trialDays, startAt: startAt.toISOString(), endAt: endAt.toISOString() }),
                input.reason || `Configured ${trialDays}-day trial`,
                input.ipAddress || null,
            ]);
        });
        tenantRepository.invalidateEntitlementCache(cleanCompanyId);
        return resultRow;
    }
    async extendTrial(companyId, input) {
        const cleanCompanyId = String(companyId || '').trim();
        const extraDays = Number(input.extraDays);
        if (!cleanCompanyId || !Number.isInteger(extraDays) || extraDays < 1 || extraDays > 180) {
            throw Object.assign(new Error('extraDays must be an integer between 1 and 180.'), { statusCode: 400, code: 'INVALID_INPUT' });
        }
        if (!input.reason || input.reason.trim().length < 3) {
            throw Object.assign(new Error('Audit reason is required to extend a trial.'), { statusCode: 400, code: 'REASON_REQUIRED' });
        }
        let updated = null;
        await withTransaction(async (client) => {
            const subRes = await client.query(`SELECT cs.*, c.is_grandfathered
         FROM public.company_subscriptions cs
         JOIN public.companies c ON c.id = cs.company_id
         WHERE cs.company_id = $1
         FOR UPDATE OF cs`, [cleanCompanyId]);
            const sub = subRes.rows[0];
            if (!sub) {
                throw Object.assign(new Error(`Subscription not found for company "${cleanCompanyId}".`), { statusCode: 404, code: 'SUBSCRIPTION_NOT_FOUND' });
            }
            if (sub.is_grandfathered) {
                throw Object.assign(new Error('Grandfathered VRM tenant does not use trials.'), { statusCode: 403, code: 'GRANDFATHERED_TENANT_PROTECTED' });
            }
            const baseMs = Math.max(Date.now(), sub.trial_end_at ? new Date(sub.trial_end_at).getTime() : Date.now());
            const newEndIso = new Date(baseMs + extraDays * 24 * 60 * 60 * 1000).toISOString();
            const upd = await client.query(`UPDATE public.company_subscriptions
         SET status = 'TRIAL_ACTIVE',
             trial_days = COALESCE(trial_days, 0) + $2,
             trial_end_at = $3::timestamptz,
             current_period_end = $3::timestamptz,
             trial_extension_count = COALESCE(trial_extension_count, 0) + 1,
             updated_at = NOW()
         WHERE company_id = $1
         RETURNING *`, [cleanCompanyId, extraDays, newEndIso]);
            updated = upd.rows[0];
            await client.query(`UPDATE public.companies SET status = 'TRIAL_ACTIVE', updated_at = NOW() WHERE id = $1`, [cleanCompanyId]);
            await client.query(`INSERT INTO public.subscription_history (
           company_id, subscription_id, event_type, previous_status, new_status,
           actor_user_id, actor_email, reason, metadata
         )
         VALUES ($1, $2::uuid, 'TRIAL_EXTENDED', $3, 'TRIAL_ACTIVE', $4::uuid, $5, $6, $7::jsonb)`, [
                cleanCompanyId,
                String(sub.id),
                String(sub.status),
                input.actorUserId || null,
                input.actorEmail,
                input.reason,
                JSON.stringify({ extraDays, newTrialEndAt: newEndIso }),
            ]);
            await client.query(`INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'EXTEND_TRIAL', $3, 'company_subscriptions', $4, $5::jsonb, $6::jsonb, $7, $8)`, [
                input.actorUserId || null,
                input.actorEmail,
                cleanCompanyId,
                String(sub.id),
                JSON.stringify({ status: sub.status, trialEndAt: sub.trial_end_at }),
                JSON.stringify({ status: 'TRIAL_ACTIVE', trialEndAt: newEndIso, extraDays }),
                input.reason,
                input.ipAddress || null,
            ]);
        });
        tenantRepository.invalidateEntitlementCache(cleanCompanyId);
        return updated;
    }
    /**
     * Authoritative, idempotent UTC subscription state-machine transition sweep.
     * Safe under repeated executions. Never modifies or deletes employees, passwords,
     * or historical records; strictly adjusts subscription & company access status.
     */
    async evaluateAndTransitionSubscriptions(nowUtc = new Date()) {
        const nowMs = nowUtc.getTime();
        const transitions = [];
        let evaluatedCount = 0;
        let skippedGrandfatheredCount = 0;
        await withTransaction(async (client) => {
            const res = await client.query(`SELECT cs.*, c.status AS company_status, c.is_grandfathered AS company_grandfathered, sp.code AS plan_code
         FROM public.company_subscriptions cs
         JOIN public.companies c ON c.id = cs.company_id
         LEFT JOIN public.subscription_plans sp ON sp.id = cs.plan_id
         FOR UPDATE OF cs`);
            for (const row of res.rows) {
                if (row.is_grandfathered || row.auto_suspend_exempt || row.company_grandfathered || row.company_id === 'company-a') {
                    skippedGrandfatheredCount++;
                    continue;
                }
                evaluatedCount++;
                const currentStatus = String(row.status);
                if (currentStatus === 'CANCELLED' || currentStatus === 'SUSPENDED' || currentStatus === 'REACTIVATION_PENDING') {
                    continue;
                }
                let targetStatus = currentStatus;
                let targetCompanyStatus = String(row.company_status || 'ACTIVE');
                const isTrial = ['TRIAL_PENDING', 'TRIAL_ACTIVE', 'TRIAL_EXPIRING', 'TRIAL_EXPIRED'].includes(currentStatus);
                if (isTrial) {
                    const startMs = row.trial_start_at ? new Date(row.trial_start_at).getTime() : null;
                    const endMs = row.trial_end_at ? new Date(row.trial_end_at).getTime() : null;
                    if (startMs && nowMs < startMs) {
                        targetStatus = 'TRIAL_PENDING';
                        targetCompanyStatus = 'TRIAL_PENDING';
                    }
                    else if (endMs && nowMs > endMs) {
                        targetStatus = 'TRIAL_EXPIRED';
                        targetCompanyStatus = 'TRIAL_EXPIRED';
                    }
                    else if (endMs) {
                        const daysLeft = Math.ceil((endMs - nowMs) / (24 * 60 * 60 * 1000));
                        targetStatus = daysLeft <= 1 ? 'TRIAL_EXPIRING' : 'TRIAL_ACTIVE';
                        targetCompanyStatus = targetStatus;
                    }
                }
                else if (row.current_period_end) {
                    const periodEndMs = new Date(row.current_period_end).getTime();
                    const graceDays = Math.max(0, Number(row.grace_period_days ?? 7));
                    const graceEndMs = row.grace_end_at
                        ? new Date(row.grace_end_at).getTime()
                        : periodEndMs + graceDays * 24 * 60 * 60 * 1000;
                    if (nowMs > periodEndMs) {
                        if (graceDays > 0 && nowMs <= graceEndMs) {
                            targetStatus = 'GRACE_PERIOD';
                            targetCompanyStatus = 'GRACE_PERIOD';
                        }
                        else {
                            targetStatus = 'SUSPENDED';
                            targetCompanyStatus = 'SUSPENDED';
                        }
                    }
                    else {
                        const daysLeft = Math.ceil((periodEndMs - nowMs) / (24 * 60 * 60 * 1000));
                        if (currentStatus !== 'PAYMENT_PENDING') {
                            targetStatus = daysLeft <= 7 ? 'EXPIRING' : 'ACTIVE';
                            targetCompanyStatus = 'ACTIVE';
                        }
                    }
                }
                if (targetStatus !== currentStatus || targetCompanyStatus !== String(row.company_status)) {
                    await client.query(`UPDATE public.company_subscriptions
             SET status = $2,
                 suspended_at = CASE WHEN $2 = 'SUSPENDED' THEN COALESCE(suspended_at, $3::timestamptz) ELSE suspended_at END,
                 grace_end_at = CASE
                   WHEN $2 = 'GRACE_PERIOD' AND grace_end_at IS NULL AND current_period_end IS NOT NULL
                   THEN current_period_end + (grace_period_days || ' days')::interval
                   ELSE grace_end_at
                 END,
                 updated_at = NOW()
             WHERE id = $1::uuid`, [String(row.id), targetStatus, nowUtc.toISOString()]);
                    await client.query(`UPDATE public.companies SET status = $2, updated_at = NOW() WHERE id = $1`, [String(row.company_id), targetCompanyStatus]);
                    await client.query(`INSERT INTO public.subscription_history (
               company_id, subscription_id, event_type, previous_status, new_status,
               previous_plan_code, new_plan_code, actor_email, reason, metadata
             )
             VALUES ($1, $2::uuid, 'LIFECYCLE_TRANSITION', $3, $4, $5, $5, 'SYSTEM_SCHEDULER', $6, $7::jsonb)`, [
                        String(row.company_id),
                        String(row.id),
                        currentStatus,
                        targetStatus,
                        row.plan_code || null,
                        `Automatic UTC lifecycle evaluation at ${nowUtc.toISOString()}`,
                        JSON.stringify({ evaluatedAtUtc: nowUtc.toISOString() }),
                    ]);
                    transitions.push({
                        companyId: String(row.company_id),
                        previousStatus: currentStatus,
                        newStatus: targetStatus,
                    });
                }
            }
        });
        for (const t of transitions) {
            tenantRepository.invalidateEntitlementCache(t.companyId);
        }
        return {
            evaluatedCount,
            transitionedCount: transitions.length,
            transitions,
            skippedGrandfatheredCount,
        };
    }
    async suspendOrReactivateCompany(companyId, action, actor) {
        const cleanCompanyId = String(companyId || '').trim();
        await withTransaction(async (client) => {
            const res = await client.query(`SELECT c.id, c.is_grandfathered, cs.id AS subscription_id, cs.status AS sub_status
         FROM public.companies c
         LEFT JOIN public.company_subscriptions cs ON cs.company_id = c.id
         WHERE c.id = $1 FOR UPDATE OF c`, [cleanCompanyId]);
            const row = res.rows[0];
            if (!row) {
                throw Object.assign(new Error(`Company "${cleanCompanyId}" not found.`), { statusCode: 404, code: 'COMPANY_NOT_FOUND' });
            }
            if (action === 'SUSPEND' && (row.is_grandfathered || cleanCompanyId === 'company-a')) {
                throw Object.assign(new Error('Grandfathered VRM company cannot be suspended.'), {
                    statusCode: 403,
                    code: 'GRANDFATHERED_TENANT_PROTECTED',
                });
            }
            const nextStatus = action === 'SUSPEND' ? 'SUSPENDED' : 'ACTIVE';
            await client.query(`UPDATE public.companies SET status = $2, updated_at = NOW() WHERE id = $1`, [cleanCompanyId, nextStatus]);
            if (row.subscription_id) {
                await client.query(`UPDATE public.company_subscriptions
           SET status = $2,
               suspended_at = CASE WHEN $2 = 'SUSPENDED' THEN NOW() ELSE suspended_at END,
               last_reactivated_at = CASE WHEN $2 = 'ACTIVE' THEN NOW() ELSE last_reactivated_at END,
               updated_at = NOW()
           WHERE id = $1::uuid`, [String(row.subscription_id), nextStatus]);
            }
            await client.query(`INSERT INTO public.subscription_history (
           company_id, subscription_id, event_type, previous_status, new_status, actor_user_id, actor_email, reason
         )
         VALUES ($1, $2::uuid, $3, $4, $5, $6::uuid, $7, $8)`, [
                cleanCompanyId,
                row.subscription_id || null,
                action === 'SUSPEND' ? 'COMPANY_SUSPENDED' : 'COMPANY_REACTIVATED',
                row.sub_status || null,
                nextStatus,
                actor.userId || null,
                actor.email,
                actor.reason,
            ]);
            await client.query(`INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, $3, $4, 'companies', $4, $5::jsonb, $6::jsonb, $7, $8)`, [
                actor.userId || null,
                actor.email,
                action === 'SUSPEND' ? 'SUSPEND_COMPANY' : 'REACTIVATE_COMPANY',
                cleanCompanyId,
                JSON.stringify({ status: row.sub_status || 'ACTIVE' }),
                JSON.stringify({ status: nextStatus }),
                actor.reason,
                actor.ipAddress || null,
            ]);
        });
        tenantRepository.invalidateEntitlementCache(cleanCompanyId);
    }
    /**
     * Archives or restores a company without ever deleting any database records.
     * Permanent deletion is strictly forbidden in BUSINZ HRMS.
     * VRM Structures (company-a) cannot be archived.
     */
    async archiveOrRestoreCompany(companyId, action, actor) {
        const cleanCompanyId = String(companyId || '').trim();
        const cleanReason = String(actor.reason || '').trim();
        if (cleanReason.length < 3) {
            throw Object.assign(new Error('Please provide a reason (at least 3 characters) for the audit log.'), {
                statusCode: 400,
                code: 'REASON_REQUIRED',
            });
        }
        let finalStatus = 'ACTIVE';
        let finalArchivedAt = null;
        await withTransaction(async (client) => {
            const res = await client.query(`SELECT c.id, c.status AS company_status, c.is_grandfathered, c.archived_at,
                cs.id AS subscription_id, cs.status AS sub_status
         FROM public.companies c
         LEFT JOIN public.company_subscriptions cs ON cs.company_id = c.id
         WHERE c.id = $1 FOR UPDATE OF c`, [cleanCompanyId]);
            const row = res.rows[0];
            if (!row) {
                throw Object.assign(new Error(`Company "${cleanCompanyId}" not found.`), {
                    statusCode: 404,
                    code: 'COMPANY_NOT_FOUND',
                });
            }
            if (action === 'ARCHIVE' && (row.is_grandfathered || cleanCompanyId === 'company-a')) {
                throw Object.assign(new Error('VRM Structures (Legacy plan) cannot be archived.'), {
                    statusCode: 403,
                    code: 'GRANDFATHERED_TENANT_PROTECTED',
                });
            }
            if (action === 'ARCHIVE') {
                finalStatus = 'ARCHIVED';
                const upd = await client.query(`UPDATE public.companies
           SET status = 'ARCHIVED', archived_at = NOW(), updated_at = NOW()
           WHERE id = $1
           RETURNING archived_at`, [cleanCompanyId]);
                finalArchivedAt = upd.rows[0]?.archived_at ? new Date(upd.rows[0].archived_at).toISOString() : new Date().toISOString();
            }
            else {
                const subStatus = String(row.sub_status || 'ACTIVE').toUpperCase();
                finalStatus = ['TRIAL_ACTIVE', 'TRIAL_EXPIRING', 'TRIAL_PENDING', 'TRIAL_EXPIRED', 'GRACE_PERIOD', 'SUSPENDED'].includes(subStatus)
                    ? subStatus
                    : 'ACTIVE';
                await client.query(`UPDATE public.companies
           SET status = $2, archived_at = NULL, updated_at = NOW()
           WHERE id = $1`, [cleanCompanyId, finalStatus]);
                finalArchivedAt = null;
            }
            await client.query(`INSERT INTO public.subscription_history (
           company_id, subscription_id, event_type, previous_status, new_status, actor_user_id, actor_email, reason
         )
         VALUES ($1, $2::uuid, $3, $4, $5, $6::uuid, $7, $8)`, [
                cleanCompanyId,
                row.subscription_id || null,
                action === 'ARCHIVE' ? 'COMPANY_ARCHIVED' : 'COMPANY_RESTORED',
                row.company_status || null,
                finalStatus,
                actor.userId || null,
                actor.email,
                cleanReason,
            ]);
            await client.query(`INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, $3, $4, 'companies', $4, $5::jsonb, $6::jsonb, $7, $8)`, [
                actor.userId || null,
                actor.email,
                action === 'ARCHIVE' ? 'ARCHIVE_COMPANY' : 'RESTORE_COMPANY',
                cleanCompanyId,
                JSON.stringify({ status: row.company_status, archivedAt: row.archived_at }),
                JSON.stringify({ status: finalStatus, archivedAt: finalArchivedAt }),
                cleanReason,
                actor.ipAddress || null,
            ]);
        });
        tenantRepository.invalidateEntitlementCache(cleanCompanyId);
        return { companyId: cleanCompanyId, status: finalStatus, archivedAt: finalArchivedAt };
    }
}
export const subscriptionLifecycleService = new SubscriptionLifecycleService();
//# sourceMappingURL=subscriptionLifecycleService.js.map