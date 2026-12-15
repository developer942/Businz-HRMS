import { query, withTransaction } from '../config/database.js';
import { tenantRepository } from '../repositories/tenantRepository.js';

export interface SubmitManualPaymentInput {
  planCode: string;
  billingPeriod: 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
  amount: number;
  currency?: string;
  paymentMethod: string;
  paymentReference: string;
  durationDays?: number;
  idempotencyKey?: string;
  submittedBy: string;
}

export interface VerifyPaymentInput {
  action: 'VERIFY' | 'REJECT';
  verifiedBy: string;
  verifiedUserId?: string | null;
  reason?: string;
}

export class SubscriptionPaymentService {
  /**
   * Records a manual payment submission in PAYMENT_PENDING status.
   * NEVER activates or extends a company's subscription on submit alone.
   * Protected against duplicate submissions & idempotency replays.
   */
  async submitManualPayment(companyId: string, input: SubmitManualPaymentInput): Promise<any> {
    const cleanCompanyId = String(companyId || '').trim();
    const cleanPlanCode = String(input.planCode || '').trim().toUpperCase();
    const cleanRef = String(input.paymentReference || '').trim();
    const amount = Number(input.amount);

    if (!cleanCompanyId || !cleanPlanCode || !cleanRef || !Number.isFinite(amount) || amount <= 0) {
      throw Object.assign(
        new Error('Valid companyId, planCode, paymentReference, and positive amount are required.'),
        { statusCode: 400, code: 'INVALID_PAYMENT_SUBMISSION' }
      );
    }

    const idemKey = input.idempotencyKey?.trim() || `${cleanCompanyId}:${cleanRef.toLowerCase()}`;
    let paymentRow: any = null;

    await withTransaction(async (client) => {
      const existingIdem = await client.query(
        `SELECT * FROM public.subscription_payments WHERE idempotency_key = $1 LIMIT 1`,
        [idemKey]
      );
      if (existingIdem.rows[0]) {
        paymentRow = existingIdem.rows[0];
        return;
      }

      const dupRef = await client.query(
        `SELECT id, status FROM public.subscription_payments
         WHERE company_id = $1 AND LOWER(TRIM(payment_reference)) = LOWER($2)
           AND status IN ('PAYMENT_PENDING', 'PAYMENT_VERIFIED', 'RENEWAL_APPROVED')
         LIMIT 1`,
        [cleanCompanyId, cleanRef]
      );
      if (dupRef.rows[0]) {
        throw Object.assign(
          new Error(`Payment reference "${cleanRef}" has already been submitted (${dupRef.rows[0].status}).`),
          { statusCode: 409, code: 'DUPLICATE_PAYMENT_REFERENCE' }
        );
      }

      const subRes = await client.query(
        `SELECT id, status FROM public.company_subscriptions WHERE company_id = $1 FOR UPDATE`,
        [cleanCompanyId]
      );
      if (!subRes.rows[0]) {
        throw Object.assign(new Error(`Subscription not found for company "${cleanCompanyId}".`), {
          statusCode: 404,
          code: 'SUBSCRIPTION_NOT_FOUND',
        });
      }
      const subId = String(subRes.rows[0].id);

      const planRes = await client.query(
        `SELECT id, code FROM public.subscription_plans WHERE code = $1 LIMIT 1`,
        [cleanPlanCode]
      );
      if (!planRes.rows[0]) {
        throw Object.assign(new Error(`Plan "${cleanPlanCode}" not found.`), { statusCode: 404, code: 'PLAN_NOT_FOUND' });
      }
      const planId = String(planRes.rows[0].id);

      const ins = await client.query(
        `INSERT INTO public.subscription_payments (
           company_id, subscription_id, plan_id, plan_code, billing_period, duration_days,
           amount, currency, payment_method, payment_reference, status, submitted_by, idempotency_key
         )
         VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, 'PAYMENT_PENDING', $11, $12)
         RETURNING *`,
        [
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
        ]
      );
      paymentRow = ins.rows[0];

      await client.query(
        `INSERT INTO public.subscription_history (
           company_id, subscription_id, event_type, previous_status, new_status,
           new_plan_code, actor_email, reason, metadata
         )
         VALUES ($1, $2::uuid, 'PAYMENT_SUBMITTED', $3, $3, $4, $5, 'Manual payment submitted for Super Admin verification', $6::jsonb)`,
        [
          cleanCompanyId,
          subId,
          String(subRes.rows[0].status),
          cleanPlanCode,
          input.submittedBy,
          JSON.stringify({ paymentId: paymentRow.id, amount, paymentReference: cleanRef }),
        ]
      );
    });

    return paymentRow;
  }

  /**
   * Authoritative Platform Super Admin payment verification & transactional reactivation.
   * Rejects duplicate verification/replay safely. Restores ACTIVE access, calculates renewed UTC
   * expiry, restores plan module entitlements, and preserves exact company_id & all historical records.
   */
  async verifyPaymentAndReactivate(paymentId: string, input: VerifyPaymentInput): Promise<any> {
    const cleanPaymentId = String(paymentId || '').trim();
    if (!cleanPaymentId) {
      throw Object.assign(new Error('paymentId is required.'), { statusCode: 400, code: 'INVALID_PAYMENT_ID' });
    }

    let updatedPayment: any = null;
    let affectedCompanyId = '';

    await withTransaction(async (client) => {
      const payRes = await client.query(
        `SELECT sp.*, sub.status AS sub_status, sub.current_period_end, sub.is_grandfathered,
                p.code AS resolved_plan_code, p.default_grace_days
         FROM public.subscription_payments sp
         JOIN public.company_subscriptions sub ON sub.id = sp.subscription_id
         LEFT JOIN public.subscription_plans p ON p.id = sp.plan_id
         WHERE sp.id = $1::uuid
         FOR UPDATE OF sp, sub`,
        [cleanPaymentId]
      );
      const payment = payRes.rows[0];
      if (!payment) {
        throw Object.assign(new Error(`Payment "${cleanPaymentId}" not found.`), { statusCode: 404, code: 'PAYMENT_NOT_FOUND' });
      }

      affectedCompanyId = String(payment.company_id);

      if (payment.status !== 'PAYMENT_PENDING') {
        throw Object.assign(
          new Error(`Payment "${cleanPaymentId}" was already processed with status ${payment.status}.`),
          { statusCode: 409, code: 'PAYMENT_ALREADY_PROCESSED' }
        );
      }

      if (input.action === 'REJECT') {
        const rejRes = await client.query(
          `UPDATE public.subscription_payments
           SET status = 'PAYMENT_REJECTED',
               verified_by = $2,
               verified_at = NOW(),
               rejection_reason = $3,
               updated_at = NOW()
           WHERE id = $1::uuid
           RETURNING *`,
          [cleanPaymentId, input.verifiedBy, input.reason || 'Payment could not be verified']
        );
        updatedPayment = rejRes.rows[0];

        await client.query(
          `INSERT INTO public.super_admin_audit_logs (
             actor_user_id, actor_email, action, target_company_id, target_entity_type,
             target_entity_id, new_values, reason
           )
           VALUES ($1::uuid, $2, 'REJECT_SUBSCRIPTION_PAYMENT', $3, 'subscription_payments', $4, $5::jsonb, $6)`,
          [
            input.verifiedUserId || null,
            input.verifiedBy,
            affectedCompanyId,
            cleanPaymentId,
            JSON.stringify({ status: 'PAYMENT_REJECTED' }),
            input.reason || 'Payment rejected',
          ]
        );
        return;
      }

      // VERIFY & REACTIVATE atomically
      const periodDays =
        payment.duration_days ||
        (payment.billing_period === 'ANNUAL' ? 365 : 30);

      const now = new Date();
      // If renewing early while still active in future, extend from current_period_end; if expired/suspended, start from NOW UTC
      const existingEndMs = payment.current_period_end ? new Date(payment.current_period_end).getTime() : 0;
      const periodStart = existingEndMs > now.getTime() && !['SUSPENDED', 'TRIAL_EXPIRED', 'GRACE_PERIOD'].includes(payment.sub_status)
        ? new Date(existingEndMs)
        : now;
      const periodEnd = new Date(periodStart.getTime() + periodDays * 24 * 60 * 60 * 1000);

      const updPay = await client.query(
        `UPDATE public.subscription_payments
         SET status = 'RENEWAL_APPROVED',
             verified_by = $2,
             verified_at = NOW(),
             updated_at = NOW()
         WHERE id = $1::uuid
         RETURNING *`,
        [cleanPaymentId, input.verifiedBy]
      );
      updatedPayment = updPay.rows[0];

      await client.query(
        `UPDATE public.company_subscriptions
         SET plan_id = COALESCE($2::uuid, plan_id),
             status = 'ACTIVE',
             billing_cycle = $3,
             current_period_start = $4::timestamptz,
             current_period_end = $5::timestamptz,
             grace_end_at = NULL,
             last_reactivated_at = NOW(),
             updated_at = NOW()
         WHERE id = $1::uuid`,
        [
          String(payment.subscription_id),
          payment.plan_id || null,
          payment.billing_period || 'MONTHLY',
          periodStart.toISOString(),
          periodEnd.toISOString(),
        ]
      );

      await client.query(
        `UPDATE public.companies SET status = 'ACTIVE', updated_at = NOW() WHERE id = $1`,
        [affectedCompanyId]
      );

      // Restore plan default modules while preserving explicit OVERRIDE rows
      if (payment.plan_id) {
        await client.query(
          `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
           SELECT $1, pmm.module_key, pmm.is_enabled, 'PLAN', $3, 'Restored on verified renewal'
           FROM public.plan_module_mappings pmm
           WHERE pmm.plan_id = $2::uuid
           ON CONFLICT (company_id, module_key) DO UPDATE SET
             is_enabled = CASE
               WHEN public.company_module_entitlements.source = 'OVERRIDE' THEN public.company_module_entitlements.is_enabled
               ELSE EXCLUDED.is_enabled
             END,
             updated_at = NOW()`,
          [affectedCompanyId, String(payment.plan_id), input.verifiedBy]
        );
      }

      await client.query(
        `INSERT INTO public.subscription_history (
           company_id, subscription_id, event_type, previous_status, new_status,
           new_plan_code, actor_user_id, actor_email, reason, metadata
         )
         VALUES ($1, $2::uuid, 'PAYMENT_VERIFIED_REACTIVATED', $3, 'ACTIVE', $4, $5::uuid, $6, $7, $8::jsonb)`,
        [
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
        ]
      );

      await client.query(
        `INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, new_values, reason
         )
         VALUES ($1::uuid, $2, 'VERIFY_PAYMENT_AND_REACTIVATE', $3, 'subscription_payments', $4, $5::jsonb, $6)`,
        [
          input.verifiedUserId || null,
          input.verifiedBy,
          affectedCompanyId,
          cleanPaymentId,
          JSON.stringify({ status: 'RENEWAL_APPROVED', companyStatus: 'ACTIVE', periodEnd: periodEnd.toISOString() }),
          input.reason || `Verified payment ${payment.payment_reference}`,
        ]
      );
    });

    if (affectedCompanyId) {
      tenantRepository.invalidateEntitlementCache(affectedCompanyId);
    }
    return updatedPayment;
  }

  async listPayments(companyId?: string): Promise<any[]> {
    const params: unknown[] = [];
    const where = companyId ? (params.push(companyId), `WHERE sp.company_id = $1`) : '';
    const res = await query(
      `SELECT sp.*,
              c.name AS company_name,
              COALESCE(sp.plan_code, p.code) AS plan_code,
              p.name AS plan_name
       FROM public.subscription_payments sp
       LEFT JOIN public.companies c ON c.id = sp.company_id
       LEFT JOIN public.subscription_plans p ON p.id = sp.plan_id
       ${where}
       ORDER BY sp.created_at DESC`,
      params
    );
    return res.rows;
  }
}

export const subscriptionPaymentService = new SubscriptionPaymentService();
