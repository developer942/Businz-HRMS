import { hasDatabaseColumn, query, withTransaction } from '../config/database.js';
import { tenantRepository } from '../repositories/tenantRepository.js';
export class SubscriptionPaymentService {
    /**
     * Records a manual payment submission in PAYMENT_PENDING status.
     * NEVER activates or extends a company's subscription on submit alone.
     * Protected against duplicate submissions & idempotency replays.
     */
    async submitManualPayment(companyId, input) {
        const cleanCompanyId = String(companyId || '').trim();
        const cleanPlanCode = String(input.planCode || '').trim().toUpperCase();
        const cleanRef = String(input.paymentReference || '').trim();
        const amount = Number(input.amount);
        if (!cleanCompanyId || !cleanPlanCode || !cleanRef || !Number.isFinite(amount) || amount <= 0) {
            throw Object.assign(new Error('Valid companyId, planCode, paymentReference, and positive amount are required.'), { statusCode: 400, code: 'INVALID_PAYMENT_SUBMISSION' });
        }
        const idemKey = input.idempotencyKey?.trim() || `${cleanCompanyId}:${cleanRef.toLowerCase()}`;
        let paymentRow = null;
        await withTransaction(async (client) => {
            const existingIdem = await client.query(`SELECT * FROM public.subscription_payments WHERE idempotency_key = $1 LIMIT 1`, [idemKey]);
            if (existingIdem.rows[0]) {
                paymentRow = existingIdem.rows[0];
                return;
            }
            const dupRef = await client.query(`SELECT id, status FROM public.subscription_payments
         WHERE company_id = $1 AND LOWER(TRIM(payment_reference)) = LOWER($2)
           AND status IN ('PAYMENT_PENDING', 'PAYMENT_VERIFIED', 'RENEWAL_APPROVED')
         LIMIT 1`, [cleanCompanyId, cleanRef]);
            if (dupRef.rows[0]) {
                throw Object.assign(new Error(`Payment reference "${cleanRef}" has already been submitted (${dupRef.rows[0].status}).`), { statusCode: 409, code: 'DUPLICATE_PAYMENT_REFERENCE' });
            }
            const subRes = await client.query(`SELECT id, status FROM public.company_subscriptions WHERE company_id = $1 FOR UPDATE`, [cleanCompanyId]);
            if (!subRes.rows[0]) {
                throw Object.assign(new Error(`Subscription not found for company "${cleanCompanyId}".`), {
                    statusCode: 404,
                    code: 'SUBSCRIPTION_NOT_FOUND',
                });
            }
            const subId = String(subRes.rows[0].id);
            const planRes = await client.query(`SELECT id, code FROM public.subscription_plans WHERE code = $1 LIMIT 1`, [cleanPlanCode]);
            if (!planRes.rows[0]) {
                throw Object.assign(new Error(`Plan "${cleanPlanCode}" not found.`), { statusCode: 404, code: 'PLAN_NOT_FOUND' });
            }
            const planId = String(planRes.rows[0].id);
            const hasProofCols = await hasDatabaseColumn('subscription_payments', 'proof_url').catch(() => false);
            const ins = await client.query(hasProofCols
                ? `INSERT INTO public.subscription_payments (
               company_id, subscription_id, plan_id, plan_code, billing_period, duration_days,
               amount, currency, payment_method, payment_reference, status, submitted_by, idempotency_key,
               proof_url, proof_filename, period_start, period_end
             )
             VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, 'PAYMENT_PENDING', $11, $12, $13, $14, $15::timestamptz, $16::timestamptz)
             RETURNING *`
                : `INSERT INTO public.subscription_payments (
               company_id, subscription_id, plan_id, plan_code, billing_period, duration_days,
               amount, currency, payment_method, payment_reference, status, submitted_by, idempotency_key
             )
             VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, 'PAYMENT_PENDING', $11, $12)
             RETURNING *`, hasProofCols
                ? [
                    cleanCompanyId,
                    subId,
                    planId,
                    cleanPlanCode,
                    input.billingPeriod,
                    input.durationDays || null,
                    amount,
                    String(input.currency || 'INR').trim().toUpperCase(),
                    String(input.paymentMethod || 'BANK_TRANSFER').trim().toUpperCase(),
                    cleanRef,
                    input.submittedBy,
                    idemKey,
                    input.proofUrl || null,
                    input.proofFilename || null,
                    input.periodStart || null,
                    input.periodEnd || null,
                ]
                : [
                    cleanCompanyId,
                    subId,
                    planId,
                    cleanPlanCode,
                    input.billingPeriod,
                    input.durationDays || null,
                    amount,
                    String(input.currency || 'INR').trim().toUpperCase(),
                    String(input.paymentMethod || 'BANK_TRANSFER').trim().toUpperCase(),
                    cleanRef,
                    input.submittedBy,
                    idemKey,
                ]);
            paymentRow = ins.rows[0];
            await client.query(`INSERT INTO public.subscription_history (
           company_id, subscription_id, event_type, previous_status, new_status,
           new_plan_code, actor_email, reason, metadata
         )
         VALUES ($1, $2::uuid, 'PAYMENT_SUBMITTED', $3, $3, $4, $5, 'Manual payment submitted for Super Admin verification', $6::jsonb)`, [
                cleanCompanyId,
                subId,
                String(subRes.rows[0].status),
                cleanPlanCode,
                input.submittedBy,
                JSON.stringify({ paymentId: paymentRow.id, amount, paymentReference: cleanRef }),
            ]);
        });
        return paymentRow;
    }
    /**
     * Authoritative Platform Super Admin payment verification & transactional reactivation.
     * Rejects duplicate verification/replay safely. Restores ACTIVE access, calculates renewed UTC
     * expiry, restores plan module entitlements, and preserves exact company_id & all historical records.
     */
    async verifyPaymentAndReactivate(paymentId, input) {
        const cleanPaymentId = String(paymentId || '').trim();
        if (!cleanPaymentId) {
            throw Object.assign(new Error('paymentId is required.'), { statusCode: 400, code: 'INVALID_PAYMENT_ID' });
        }
        let updatedPayment = null;
        let affectedCompanyId = '';
        await withTransaction(async (client) => {
            const payRes = await client.query(`SELECT sp.*, sub.status AS sub_status, sub.current_period_end, sub.is_grandfathered,
                p.code AS resolved_plan_code, p.default_grace_days
         FROM public.subscription_payments sp
         JOIN public.company_subscriptions sub ON sub.id = sp.subscription_id
         LEFT JOIN public.subscription_plans p ON p.id = sp.plan_id
         WHERE sp.id = $1::uuid
         FOR UPDATE OF sp, sub`, [cleanPaymentId]);
            const payment = payRes.rows[0];
            if (!payment) {
                throw Object.assign(new Error(`Payment "${cleanPaymentId}" not found.`), { statusCode: 404, code: 'PAYMENT_NOT_FOUND' });
            }
            affectedCompanyId = String(payment.company_id);
            if (payment.status !== 'PAYMENT_PENDING') {
                throw Object.assign(new Error(`Payment "${cleanPaymentId}" was already processed with status ${payment.status}.`), { statusCode: 409, code: 'PAYMENT_ALREADY_PROCESSED' });
            }
            if (input.action === 'REJECT') {
                const cleanRejectReason = String(input.reason || '').trim();
                if (cleanRejectReason.length < 3) {
                    throw Object.assign(new Error('A rejection reason is required (minimum 3 characters).'), {
                        statusCode: 400,
                        code: 'REASON_REQUIRED',
                    });
                }
                const rejRes = await client.query(`UPDATE public.subscription_payments
           SET status = 'PAYMENT_REJECTED',
               verified_by = $2,
               verified_at = NOW(),
               rejection_reason = $3,
               updated_at = NOW()
           WHERE id = $1::uuid
           RETURNING *`, [cleanPaymentId, input.verifiedBy, cleanRejectReason]);
                updatedPayment = rejRes.rows[0];
                await client.query(`INSERT INTO public.super_admin_audit_logs (
             actor_user_id, actor_email, action, target_company_id, target_entity_type,
             target_entity_id, old_values, new_values, reason, ip_address
           )
           VALUES ($1::uuid, $2, 'REJECT_SUBSCRIPTION_PAYMENT', $3, 'subscription_payments', $4, $5::jsonb, $6::jsonb, $7, $8)`, [
                    input.verifiedUserId || null,
                    input.verifiedBy,
                    affectedCompanyId,
                    cleanPaymentId,
                    JSON.stringify({ status: payment.status, amount: Number(payment.amount || 0), paymentReference: payment.payment_reference }),
                    JSON.stringify({ status: 'PAYMENT_REJECTED', rejectionReason: cleanRejectReason }),
                    cleanRejectReason,
                    input.ipAddress || null,
                ]);
                return;
            }
            // VERIFY & REACTIVATE atomically
            const periodDays = payment.duration_days ||
                (payment.billing_period === 'ANNUAL' ? 365 : 30);
            const now = new Date();
            // If renewing early while still active in future, extend from current_period_end; if expired/suspended, start from NOW UTC
            const existingEndMs = payment.current_period_end ? new Date(payment.current_period_end).getTime() : 0;
            const periodStart = existingEndMs > now.getTime() && !['SUSPENDED', 'TRIAL_EXPIRED', 'GRACE_PERIOD'].includes(payment.sub_status)
                ? new Date(existingEndMs)
                : now;
            const periodEnd = new Date(periodStart.getTime() + periodDays * 24 * 60 * 60 * 1000);
            const hasPeriodCols = await hasDatabaseColumn('subscription_payments', 'period_start').catch(() => false);
            const updPay = await client.query(hasPeriodCols
                ? `UPDATE public.subscription_payments
             SET status = 'RENEWAL_APPROVED',
                 verified_by = $2,
                 verified_at = NOW(),
                 period_start = COALESCE(period_start, $3::timestamptz),
                 period_end = COALESCE(period_end, $4::timestamptz),
                 updated_at = NOW()
             WHERE id = $1::uuid
             RETURNING *`
                : `UPDATE public.subscription_payments
             SET status = 'RENEWAL_APPROVED',
                 verified_by = $2,
                 verified_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1::uuid
             RETURNING *`, hasPeriodCols
                ? [cleanPaymentId, input.verifiedBy, periodStart.toISOString(), periodEnd.toISOString()]
                : [cleanPaymentId, input.verifiedBy]);
            updatedPayment = updPay.rows[0];
            await client.query(`UPDATE public.company_subscriptions
         SET plan_id = COALESCE($2::uuid, plan_id),
             status = 'ACTIVE',
             billing_cycle = $3,
             current_period_start = $4::timestamptz,
             current_period_end = $5::timestamptz,
             grace_end_at = NULL,
             last_reactivated_at = NOW(),
             updated_at = NOW()
         WHERE id = $1::uuid`, [
                String(payment.subscription_id),
                payment.plan_id || null,
                payment.billing_period || 'MONTHLY',
                periodStart.toISOString(),
                periodEnd.toISOString(),
            ]);
            await client.query(`UPDATE public.companies SET status = 'ACTIVE', updated_at = NOW() WHERE id = $1`, [affectedCompanyId]);
            // Restore plan default modules while preserving explicit OVERRIDE rows
            if (payment.plan_id) {
                await client.query(`INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
           SELECT $1, pmm.module_key, pmm.is_enabled, 'PLAN', $3, 'Restored on verified renewal'
           FROM public.plan_module_mappings pmm
           WHERE pmm.plan_id = $2::uuid
           ON CONFLICT (company_id, module_key) DO UPDATE SET
             is_enabled = CASE
               WHEN public.company_module_entitlements.source = 'OVERRIDE' THEN public.company_module_entitlements.is_enabled
               ELSE EXCLUDED.is_enabled
             END,
             updated_at = NOW()`, [affectedCompanyId, String(payment.plan_id), input.verifiedBy]);
            }
            await client.query(`INSERT INTO public.subscription_history (
           company_id, subscription_id, event_type, previous_status, new_status,
           new_plan_code, actor_user_id, actor_email, reason, metadata
         )
         VALUES ($1, $2::uuid, 'PAYMENT_VERIFIED_REACTIVATED', $3, 'ACTIVE', $4, $5::uuid, $6, $7, $8::jsonb)`, [
                affectedCompanyId,
                String(payment.subscription_id),
                String(payment.sub_status),
                payment.resolved_plan_code || payment.plan_code || null,
                input.verifiedUserId || null,
                input.verifiedBy,
                input.reason || `Verified payment ${payment.payment_reference} and reactivated company`,
                JSON.stringify({
                    paymentId: cleanPaymentId,
                    periodStart: periodStart.toISOString(),
                    periodEnd: periodEnd.toISOString(),
                }),
            ]);
            await client.query(`INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'VERIFY_PAYMENT_AND_REACTIVATE', $3, 'subscription_payments', $4, $5::jsonb, $6::jsonb, $7, $8)`, [
                input.verifiedUserId || null,
                input.verifiedBy,
                affectedCompanyId,
                cleanPaymentId,
                JSON.stringify({ status: payment.status, subStatus: payment.sub_status }),
                JSON.stringify({ status: 'RENEWAL_APPROVED', companyStatus: 'ACTIVE', amount: Number(payment.amount || 0), periodEnd: periodEnd.toISOString() }),
                input.reason || `Verified payment ${payment.payment_reference}`,
                input.ipAddress || null,
            ]);
        });
        if (affectedCompanyId) {
            tenantRepository.invalidateEntitlementCache(affectedCompanyId);
        }
        return updatedPayment;
    }
    async listPayments(companyId, tab) {
        const cleanTab = String(tab || '').trim().toUpperCase();
        if (cleanTab === 'OVERDUE') {
            const params = [];
            const companyClause = companyId ? (params.push(companyId), `AND c.id = $1`) : '';
            const res = await query(`SELECT
           c.id AS company_id,
           c.company_code,
           c.name AS company_name,
           cs.id AS subscription_id,
           cs.status AS subscription_status,
           cs.billing_cycle,
           cs.current_period_end,
           cs.trial_end_at,
           cs.grace_end_at,
           sp.code AS plan_code,
           sp.name AS plan_name,
           COALESCE(cs.custom_price, CASE WHEN cs.billing_cycle = 'ANNUAL' THEN sp.annual_price ELSE sp.monthly_price END, 0)::numeric(12,2) AS expected_amount,
           COALESCE(c.currency, 'INR') AS currency
         FROM public.companies c
         JOIN public.company_subscriptions cs ON cs.company_id = c.id
         LEFT JOIN public.subscription_plans sp ON sp.id = cs.plan_id
         WHERE c.is_grandfathered = FALSE
           AND cs.is_grandfathered = FALSE
           AND c.status <> 'ARCHIVED'
           AND (
             cs.status IN ('GRACE_PERIOD', 'SUSPENDED', 'TRIAL_EXPIRED', 'PAYMENT_PENDING')
             OR (cs.current_period_end IS NOT NULL AND cs.current_period_end < NOW())
           )
           ${companyClause}
         ORDER BY COALESCE(cs.current_period_end, cs.trial_end_at, c.created_at) ASC`, params);
            return res.rows.map((r) => ({
                id: `overdue-${r.company_id}`,
                company_id: String(r.company_id),
                company_name: String(r.company_name),
                company_code: String(r.company_code),
                plan_code: String(r.plan_code || 'STANDARD'),
                plan_name: String(r.plan_name || 'Standard Plan'),
                billing_period: String(r.billing_cycle || 'MONTHLY'),
                amount: Number(r.expected_amount || 0),
                currency: String(r.currency || 'INR'),
                status: 'OVERDUE',
                subscription_status: String(r.subscription_status),
                due_date: r.current_period_end || r.trial_end_at || null,
                grace_end_at: r.grace_end_at || null,
                payment_reference: 'Renewal overdue',
                isOverdueRow: true,
            }));
        }
        const params = [];
        const clauses = [];
        if (companyId) {
            params.push(companyId);
            clauses.push(`sp.company_id = $${params.length}`);
        }
        if (cleanTab === 'TO_VERIFY') {
            clauses.push(`sp.status = 'PAYMENT_PENDING'`);
        }
        else if (cleanTab === 'APPROVED') {
            clauses.push(`sp.status IN ('PAYMENT_VERIFIED', 'RENEWAL_APPROVED')`);
        }
        else if (cleanTab === 'REJECTED') {
            clauses.push(`sp.status = 'PAYMENT_REJECTED'`);
        }
        const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
        const res = await query(`SELECT sp.*,
              c.name AS company_name,
              c.company_code,
              COALESCE(sp.plan_code, p.code) AS plan_code,
              p.name AS plan_name
       FROM public.subscription_payments sp
       LEFT JOIN public.companies c ON c.id = sp.company_id
       LEFT JOIN public.subscription_plans p ON p.id = sp.plan_id
       ${where}
       ORDER BY sp.created_at DESC`, params);
        return res.rows;
    }
    async recordAdminPayment(companyId, input) {
        const submitted = await this.submitManualPayment(companyId, input);
        if (input.verifyImmediately) {
            return this.verifyPaymentAndReactivate(String(submitted.id), {
                action: 'VERIFY',
                verifiedBy: input.submittedBy,
                verifiedUserId: input.actorUserId || null,
                reason: input.reason || `Recorded and approved payment ${input.paymentReference}`,
                ipAddress: input.ipAddress || null,
            });
        }
        await query(`INSERT INTO public.super_admin_audit_logs (
         actor_user_id, actor_email, action, target_company_id, target_entity_type,
         target_entity_id, new_values, reason, ip_address
       )
       VALUES ($1::uuid, $2, 'RECORD_SUBSCRIPTION_PAYMENT', $3, 'subscription_payments', $4, $5::jsonb, $6, $7)`, [
            input.actorUserId || null,
            input.submittedBy,
            companyId,
            String(submitted.id),
            JSON.stringify({
                planCode: input.planCode,
                billingPeriod: input.billingPeriod,
                amount: input.amount,
                paymentReference: input.paymentReference,
                status: 'PAYMENT_PENDING',
            }),
            input.reason || `Recorded payment ${input.paymentReference} for verification`,
            input.ipAddress || null,
        ]).catch(() => { });
        return submitted;
    }
}
export const subscriptionPaymentService = new SubscriptionPaymentService();
//# sourceMappingURL=subscriptionPaymentService.js.map