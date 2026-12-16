import { hasDatabaseColumn, query, withTransaction } from '../config/database.js';
import { tenantRepository } from '../repositories/tenantRepository.js';
import { calculateBillingPeriodEnd } from '../utils/billingDates.js';

export interface SubmitManualPaymentInput {
  planCode: string;
  billingPeriod: 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
  amount: number;
  currency?: string;
  paymentMethod: string;
  paymentReference: string;
  paymentDate?: string | null;
  durationDays?: number;
  idempotencyKey?: string;
  submittedBy: string;
  proofUrl?: string | null;
  proofFilename?: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  ipAddress?: string | null;
}

export interface RenewalPreviewResult {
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

export interface RenewCompanyInput {
  planCode?: string;
  billingPeriod: 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
  durationDays?: number;
  amount: number;
  currency?: string;
  paymentDate?: string | null;
  paymentMethod: string;
  paymentReference: string;
  proofUrl?: string | null;
  proofFilename?: string | null;
  idempotencyKey?: string;
  reason?: string;
  actorUserId?: string | null;
  actorEmail: string;
  ipAddress?: string | null;
}

export interface VerifyPaymentInput {
  action: 'VERIFY' | 'REJECT';
  verifiedBy: string;
  verifiedUserId?: string | null;
  reason?: string;
  ipAddress?: string | null;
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

      const hasProofCols = await hasDatabaseColumn('subscription_payments', 'proof_url').catch(() => false);
      const effectivePaymentDate = input.paymentDate ? new Date(input.paymentDate).toISOString() : new Date().toISOString();
      const ins = await client.query(
        hasProofCols
          ? `INSERT INTO public.subscription_payments (
               company_id, subscription_id, plan_id, plan_code, billing_period, duration_days,
               amount, currency, payment_method, payment_reference, payment_date, status, submitted_by, idempotency_key,
               proof_url, proof_filename, period_start, period_end
             )
             VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $17::timestamptz, 'PAYMENT_PENDING', $11, $12, $13, $14, $15::timestamptz, $16::timestamptz)
             RETURNING *`
          : `INSERT INTO public.subscription_payments (
               company_id, subscription_id, plan_id, plan_code, billing_period, duration_days,
               amount, currency, payment_method, payment_reference, payment_date, status, submitted_by, idempotency_key
             )
             VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $13::timestamptz, 'PAYMENT_PENDING', $11, $12)
             RETURNING *`,
        hasProofCols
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
              effectivePaymentDate,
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
              effectivePaymentDate,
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
        `SELECT sp.*, sub.status AS sub_status, sub.current_period_start, sub.current_period_end,
                sub.is_grandfathered, p.code AS resolved_plan_code, p.default_grace_days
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
        const cleanRejectReason = String(input.reason || '').trim();
        if (cleanRejectReason.length < 3) {
          throw Object.assign(new Error('A rejection reason is required (minimum 3 characters).'), {
            statusCode: 400,
            code: 'REASON_REQUIRED',
          });
        }
        const rejRes = await client.query(
          `UPDATE public.subscription_payments
           SET status = 'PAYMENT_REJECTED',
               verified_by = $2,
               verified_at = NOW(),
               rejection_reason = $3,
               updated_at = NOW()
           WHERE id = $1::uuid
           RETURNING *`,
          [cleanPaymentId, input.verifiedBy, cleanRejectReason]
        );
        updatedPayment = rejRes.rows[0];

        await client.query(
          `INSERT INTO public.super_admin_audit_logs (
             actor_user_id, actor_email, action, target_company_id, target_entity_type,
             target_entity_id, old_values, new_values, reason, ip_address
           )
           VALUES ($1::uuid, $2, 'REJECT_SUBSCRIPTION_PAYMENT', $3, 'subscription_payments', $4, $5::jsonb, $6::jsonb, $7, $8)`,
          [
            input.verifiedUserId || null,
            input.verifiedBy,
            affectedCompanyId,
            cleanPaymentId,
            JSON.stringify({ status: payment.status, amount: Number(payment.amount || 0), paymentReference: payment.payment_reference }),
            JSON.stringify({ status: 'PAYMENT_REJECTED', rejectionReason: cleanRejectReason }),
            cleanRejectReason,
            input.ipAddress || null,
          ]
        );
        return;
      }

      // VERIFY & REACTIVATE atomically using exact calendar months/years
      const hasAnchorCol = await hasDatabaseColumn('company_subscriptions', 'billing_anchor_day').catch(() => false);
      let existingAnchorDay: number | null = null;
      if (hasAnchorCol) {
        const ancRes = await client.query<{ billing_anchor_day: number | null }>(
          `SELECT billing_anchor_day FROM public.company_subscriptions WHERE id = $1::uuid`,
          [String(payment.subscription_id)]
        );
        existingAnchorDay = ancRes.rows[0]?.billing_anchor_day ?? null;
      }

      const now = new Date();
      // If renewing early while still active in future, extend from current_period_end; if expired/suspended, start from NOW UTC
      const existingEndMs = payment.current_period_end ? new Date(payment.current_period_end).getTime() : 0;
      const isExtending = existingEndMs > now.getTime() && !['SUSPENDED', 'TRIAL_EXPIRED', 'GRACE_PERIOD'].includes(payment.sub_status);
      const periodStart = isExtending ? new Date(existingEndMs) : now;
      const billingPeriodVal: 'MONTHLY' | 'ANNUAL' | 'CUSTOM' =
        payment.billing_period === 'ANNUAL' ? 'ANNUAL' : payment.billing_period === 'CUSTOM' ? 'CUSTOM' : 'MONTHLY';
      const anchorDayToUse = isExtending
        ? (existingAnchorDay ?? (payment.current_period_start ? new Date(payment.current_period_start).getUTCDate() : periodStart.getUTCDate()))
        : periodStart.getUTCDate();
      const { endUtc: periodEnd, anchorDay: resolvedAnchorDay } = calculateBillingPeriodEnd(periodStart, billingPeriodVal, {
        anchorDay: anchorDayToUse,
        customDays: payment.duration_days ? Number(payment.duration_days) : null,
      });

      const hasPeriodCols = await hasDatabaseColumn('subscription_payments', 'period_start').catch(() => false);
      const updPay = await client.query(
        hasPeriodCols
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
             RETURNING *`,
        hasPeriodCols
          ? [cleanPaymentId, input.verifiedBy, periodStart.toISOString(), periodEnd.toISOString()]
          : [cleanPaymentId, input.verifiedBy]
      );
      updatedPayment = updPay.rows[0];

      await client.query(
        hasAnchorCol
          ? `UPDATE public.company_subscriptions
             SET plan_id = COALESCE($2::uuid, plan_id),
                 status = 'ACTIVE',
                 billing_cycle = $3,
                 current_period_start = $4::timestamptz,
                 current_period_end = $5::timestamptz,
                 billing_anchor_day = $6,
                 grace_end_at = NULL,
                 last_reactivated_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1::uuid`
          : `UPDATE public.company_subscriptions
             SET plan_id = COALESCE($2::uuid, plan_id),
                 status = 'ACTIVE',
                 billing_cycle = $3,
                 current_period_start = $4::timestamptz,
                 current_period_end = $5::timestamptz,
                 grace_end_at = NULL,
                 last_reactivated_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1::uuid`,
        hasAnchorCol
          ? [
              String(payment.subscription_id),
              payment.plan_id || null,
              payment.billing_period || 'MONTHLY',
              periodStart.toISOString(),
              periodEnd.toISOString(),
              resolvedAnchorDay,
            ]
          : [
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
           target_entity_id, old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'VERIFY_PAYMENT_AND_REACTIVATE', $3, 'subscription_payments', $4, $5::jsonb, $6::jsonb, $7, $8)`,
        [
          input.verifiedUserId || null,
          input.verifiedBy,
          affectedCompanyId,
          cleanPaymentId,
          JSON.stringify({ status: payment.status, subStatus: payment.sub_status }),
          JSON.stringify({ status: 'RENEWAL_APPROVED', companyStatus: 'ACTIVE', amount: Number(payment.amount || 0), periodEnd: periodEnd.toISOString() }),
          input.reason || `Verified payment ${payment.payment_reference}`,
          input.ipAddress || null,
        ]
      );
    });

    if (affectedCompanyId) {
      tenantRepository.invalidateEntitlementCache(affectedCompanyId);
    }
    return updatedPayment;
  }

  async listPayments(companyId?: string, tab?: string): Promise<any[]> {
    const cleanTab = String(tab || '').trim().toUpperCase();
    if (cleanTab === 'OVERDUE') {
      const params: unknown[] = [];
      const companyClause = companyId ? (params.push(companyId), `AND c.id = $1`) : '';
      const res = await query(
        `SELECT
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
         ORDER BY COALESCE(cs.current_period_end, cs.trial_end_at, c.created_at) ASC`,
        params
      );
      return res.rows.map((r: any) => ({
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

    const params: unknown[] = [];
    const clauses: string[] = [];
    if (companyId) {
      params.push(companyId);
      clauses.push(`sp.company_id = $${params.length}`);
    }
    if (cleanTab === 'TO_VERIFY') {
      clauses.push(`sp.status = 'PAYMENT_PENDING'`);
    } else if (cleanTab === 'APPROVED') {
      clauses.push(`sp.status IN ('PAYMENT_VERIFIED', 'RENEWAL_APPROVED')`);
    } else if (cleanTab === 'REJECTED') {
      clauses.push(`sp.status = 'PAYMENT_REJECTED'`);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await query(
      `SELECT sp.*,
              c.name AS company_name,
              c.company_code,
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

  async recordAdminPayment(
    companyId: string,
    input: SubmitManualPaymentInput & { verifyImmediately?: boolean; actorUserId?: string | null; reason?: string }
  ): Promise<any> {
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
    await query(
      `INSERT INTO public.super_admin_audit_logs (
         actor_user_id, actor_email, action, target_company_id, target_entity_type,
         target_entity_id, new_values, reason, ip_address
       )
       VALUES ($1::uuid, $2, 'RECORD_SUBSCRIPTION_PAYMENT', $3, 'subscription_payments', $4, $5::jsonb, $6, $7)`,
      [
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
      ]
    ).catch(() => {});
    return submitted;
  }

  /**
   * Computes exact renewal dates BEFORE Super Admin confirms renewal.
   * Extends from current_period_end if the subscription has not expired yet,
   * otherwise starts from current UTC time.
   */
  async previewRenewal(
    companyId: string,
    opts?: { billingPeriod?: 'MONTHLY' | 'ANNUAL' | 'CUSTOM'; durationDays?: number; planCode?: string }
  ): Promise<RenewalPreviewResult> {
    const cleanCompanyId = String(companyId || '').trim();
    const hasAnchorCol = await hasDatabaseColumn('company_subscriptions', 'billing_anchor_day').catch(() => false);
    const res = await query(
      `SELECT c.id, c.name, c.currency, c.is_grandfathered,
              cs.status AS sub_status, cs.billing_cycle, cs.current_period_start, cs.current_period_end, cs.trial_end_at,
              cs.custom_price, cs.custom_duration_days,
              ${hasAnchorCol ? 'cs.billing_anchor_day,' : 'NULL::smallint AS billing_anchor_day,'}
              sp.code AS plan_code, sp.name AS plan_name, sp.monthly_price, sp.annual_price
       FROM public.companies c
       JOIN public.company_subscriptions cs ON cs.company_id = c.id
       LEFT JOIN public.subscription_plans sp ON sp.id = cs.plan_id
       WHERE c.id = $1
       LIMIT 1`,
      [cleanCompanyId]
    );
    const row = res.rows[0];
    if (!row) {
      throw Object.assign(new Error(`Company "${cleanCompanyId}" not found.`), { statusCode: 404, code: 'COMPANY_NOT_FOUND' });
    }
    if (row.is_grandfathered || cleanCompanyId === 'company-a') {
      throw Object.assign(new Error('VRM Structures (Legacy plan) does not expire and does not need renewal.'), {
        statusCode: 403,
        code: 'GRANDFATHERED_TENANT_PROTECTED',
      });
    }

    let resolvedPlanCode = String(opts?.planCode || row.plan_code || 'STANDARD').trim().toUpperCase();
    let resolvedPlanName = String(row.plan_name || resolvedPlanCode);
    let monthlyPrice = Number(row.monthly_price || 0);
    let annualPrice = Number(row.annual_price || 0);

    if (opts?.planCode && resolvedPlanCode !== String(row.plan_code || '').toUpperCase()) {
      const pRes = await query(
        `SELECT code, name, monthly_price, annual_price FROM public.subscription_plans WHERE code = $1 LIMIT 1`,
        [resolvedPlanCode]
      );
      if (pRes.rows[0]) {
        resolvedPlanCode = String(pRes.rows[0].code);
        resolvedPlanName = String(pRes.rows[0].name);
        monthlyPrice = Number(pRes.rows[0].monthly_price || 0);
        annualPrice = Number(pRes.rows[0].annual_price || 0);
      }
    }

    const billingPeriod: 'MONTHLY' | 'ANNUAL' | 'CUSTOM' =
      opts?.billingPeriod && ['MONTHLY', 'ANNUAL', 'CUSTOM'].includes(opts.billingPeriod)
        ? opts.billingPeriod
        : (['MONTHLY', 'ANNUAL', 'CUSTOM'].includes(String(row.billing_cycle || '').toUpperCase())
            ? (String(row.billing_cycle).toUpperCase() as 'MONTHLY' | 'ANNUAL' | 'CUSTOM')
            : 'MONTHLY');

    const now = new Date();
    const currentEndRaw = row.current_period_end || row.trial_end_at || null;
    const currentEndMs = currentEndRaw ? new Date(currentEndRaw).getTime() : 0;
    const isActiveUnexpired =
      currentEndMs > now.getTime() &&
      !['SUSPENDED', 'TRIAL_EXPIRED', 'GRACE_PERIOD', 'CANCELLED'].includes(String(row.sub_status || '').toUpperCase());

    const newPeriodStart = isActiveUnexpired ? new Date(currentEndMs) : now;
    const anchorDayToUse = isActiveUnexpired
      ? (row.billing_anchor_day ? Number(row.billing_anchor_day) : (row.current_period_start ? new Date(row.current_period_start).getUTCDate() : newPeriodStart.getUTCDate()))
      : newPeriodStart.getUTCDate();
    const customDays =
      opts?.durationDays && Number(opts.durationDays) > 0
        ? Math.floor(Number(opts.durationDays))
        : billingPeriod === 'CUSTOM' && Number(row.custom_duration_days) > 0
          ? Math.floor(Number(row.custom_duration_days))
          : null;
    const { endUtc: newPeriodEnd, durationDays } = calculateBillingPeriodEnd(newPeriodStart, billingPeriod, {
      anchorDay: anchorDayToUse,
      customDays,
    });

    const expectedAmount =
      row.custom_price !== null && row.custom_price !== undefined && resolvedPlanCode === 'CUSTOM'
        ? Number(row.custom_price)
        : billingPeriod === 'ANNUAL'
          ? annualPrice
          : monthlyPrice;

    return {
      companyId: cleanCompanyId,
      companyName: String(row.name),
      planCode: resolvedPlanCode,
      planName: resolvedPlanName,
      billingPeriod,
      durationDays,
      currentPeriodEnd: currentEndRaw ? new Date(currentEndRaw).toISOString() : null,
      newPeriodStart: newPeriodStart.toISOString(),
      newPeriodEnd: newPeriodEnd.toISOString(),
      isExtendingFromCurrentEnd: isActiveUnexpired,
      expectedAmount,
      currency: String(row.currency || 'INR'),
    };
  }

  /**
   * Atomically renews a company's subscription with strict idempotency & duplicate-payment protection.
   * Guarantees the exact same payment reference or idempotency key can NEVER extend a subscription twice.
   */
  async renewCompanySubscription(companyId: string, input: RenewCompanyInput): Promise<{ payment: any; preview: RenewalPreviewResult }> {
    const cleanCompanyId = String(companyId || '').trim();
    const cleanRef = String(input.paymentReference || '').trim();
    const amount = Number(input.amount);
    if (!cleanCompanyId || !cleanRef || !Number.isFinite(amount) || amount <= 0) {
      throw Object.assign(
        new Error('Valid company, positive renewal amount, and unique payment reference are required.'),
        { statusCode: 400, code: 'INVALID_RENEWAL_INPUT' }
      );
    }

    const preview = await this.previewRenewal(cleanCompanyId, {
      billingPeriod: input.billingPeriod,
      durationDays: input.durationDays,
      planCode: input.planCode,
    });

    const idemKey = input.idempotencyKey?.trim() || `renew:${cleanCompanyId}:${cleanRef.toLowerCase()}`;
    let paymentRow: any = null;

    await withTransaction(async (client) => {
      // Lock subscription row first to prevent concurrent double-extension races
      const subRes = await client.query(
        `SELECT cs.*, c.is_grandfathered, c.name AS company_name
         FROM public.company_subscriptions cs
         JOIN public.companies c ON c.id = cs.company_id
         WHERE cs.company_id = $1
         FOR UPDATE OF cs`,
        [cleanCompanyId]
      );
      const sub = subRes.rows[0];
      if (!sub) {
        throw Object.assign(new Error(`Subscription not found for company "${cleanCompanyId}".`), {
          statusCode: 404,
          code: 'SUBSCRIPTION_NOT_FOUND',
        });
      }
      if (sub.is_grandfathered || cleanCompanyId === 'company-a') {
        throw Object.assign(new Error('VRM Structures (Legacy plan) cannot be renewed via commercial billing.'), {
          statusCode: 403,
          code: 'GRANDFATHERED_TENANT_PROTECTED',
        });
      }

      // Hard guard: same idempotency_key OR same payment_reference must NEVER extend twice!
      const dupCheck = await client.query(
        `SELECT id, status, payment_reference
         FROM public.subscription_payments
         WHERE idempotency_key = $1
            OR (company_id = $2 AND LOWER(TRIM(payment_reference)) = LOWER($3)
                AND status IN ('PAYMENT_PENDING', 'PAYMENT_VERIFIED', 'RENEWAL_APPROVED'))
         LIMIT 1`,
        [idemKey, cleanCompanyId, cleanRef]
      );
      if (dupCheck.rows[0]) {
        throw Object.assign(
          new Error(`Payment reference "${cleanRef}" was already used for renewal (${dupCheck.rows[0].status}). The same payment cannot extend a subscription twice.`),
          { statusCode: 409, code: 'DUPLICATE_PAYMENT_REFERENCE' }
        );
      }

      const planRes = await client.query(
        `SELECT id, code FROM public.subscription_plans WHERE code = $1 LIMIT 1`,
        [preview.planCode]
      );
      if (!planRes.rows[0]) {
        throw Object.assign(new Error(`Plan "${preview.planCode}" not found.`), { statusCode: 404, code: 'PLAN_NOT_FOUND' });
      }
      const planId = String(planRes.rows[0].id);

      // Recompute authoritative calendar-month/year period inside transaction lock
      const hasAnchorColTx = await hasDatabaseColumn('company_subscriptions', 'billing_anchor_day').catch(() => false);
      const now = new Date();
      const existingEndMs = sub.current_period_end ? new Date(sub.current_period_end).getTime() : 0;
      const isExtending =
        existingEndMs > now.getTime() &&
        !['SUSPENDED', 'TRIAL_EXPIRED', 'GRACE_PERIOD', 'CANCELLED'].includes(String(sub.status || '').toUpperCase());
      const periodStart = isExtending ? new Date(existingEndMs) : now;
      const anchorDayToUse = isExtending
        ? (sub.billing_anchor_day ? Number(sub.billing_anchor_day) : (sub.current_period_start ? new Date(sub.current_period_start).getUTCDate() : periodStart.getUTCDate()))
        : periodStart.getUTCDate();
      const { endUtc: periodEnd, durationDays: calcDurationDays, anchorDay: resolvedAnchorDay } = calculateBillingPeriodEnd(
        periodStart,
        preview.billingPeriod,
        {
          anchorDay: anchorDayToUse,
          customDays: input.durationDays || (preview.billingPeriod === 'CUSTOM' ? preview.durationDays : null),
        }
      );
      preview.durationDays = calcDurationDays;
      preview.newPeriodStart = periodStart.toISOString();
      preview.newPeriodEnd = periodEnd.toISOString();
      preview.isExtendingFromCurrentEnd = isExtending;

      const payDateIso = input.paymentDate ? new Date(input.paymentDate).toISOString() : now.toISOString();
      const ins = await client.query(
        `INSERT INTO public.subscription_payments (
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
         )
         RETURNING *`,
        [
          cleanCompanyId,
          String(sub.id),
          planId,
          preview.planCode,
          preview.billingPeriod,
          preview.durationDays,
          amount,
          String(input.currency || preview.currency || 'INR').trim().toUpperCase(),
          String(input.paymentMethod || 'BANK_TRANSFER').trim().toUpperCase(),
          cleanRef,
          payDateIso,
          input.actorEmail,
          idemKey,
          input.proofUrl || null,
          input.proofFilename || null,
          periodStart.toISOString(),
          periodEnd.toISOString(),
        ]
      );
      paymentRow = ins.rows[0];

      await client.query(
        hasAnchorColTx
          ? `UPDATE public.company_subscriptions
             SET plan_id = $2::uuid,
                 status = 'ACTIVE',
                 billing_cycle = $3,
                 current_period_start = $4::timestamptz,
                 current_period_end = $5::timestamptz,
                 billing_anchor_day = $6,
                 grace_end_at = NULL,
                 last_reactivated_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1::uuid`
          : `UPDATE public.company_subscriptions
             SET plan_id = $2::uuid,
                 status = 'ACTIVE',
                 billing_cycle = $3,
                 current_period_start = $4::timestamptz,
                 current_period_end = $5::timestamptz,
                 grace_end_at = NULL,
                 last_reactivated_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1::uuid`,
        hasAnchorColTx
          ? [String(sub.id), planId, preview.billingPeriod, periodStart.toISOString(), periodEnd.toISOString(), resolvedAnchorDay]
          : [String(sub.id), planId, preview.billingPeriod, periodStart.toISOString(), periodEnd.toISOString()]
      );

      await client.query(
        `UPDATE public.companies SET status = 'ACTIVE', archived_at = NULL, updated_at = NOW() WHERE id = $1`,
        [cleanCompanyId]
      );

      await client.query(
        `INSERT INTO public.subscription_history (
           company_id, subscription_id, event_type, previous_status, new_status,
           new_plan_code, actor_user_id, actor_email, reason, metadata
         )
         VALUES ($1, $2::uuid, 'SUBSCRIPTION_RENEWED', $3, 'ACTIVE', $4, $5::uuid, $6, $7, $8::jsonb)`,
        [
          cleanCompanyId,
          String(sub.id),
          String(sub.status),
          preview.planCode,
          input.actorUserId || null,
          input.actorEmail,
          input.reason || `Renewed ${preview.planCode} (${preview.billingPeriod}) via ref ${cleanRef}`,
          JSON.stringify({
            paymentId: paymentRow.id,
            amount,
            paymentReference: cleanRef,
            periodStart: periodStart.toISOString(),
            periodEnd: periodEnd.toISOString(),
            isExtendingFromCurrentEnd: isExtending,
          }),
        ]
      );

      await client.query(
        `INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'RENEW_SUBSCRIPTION', $3, 'company_subscriptions', $4, $5::jsonb, $6::jsonb, $7, $8)`,
        [
          input.actorUserId || null,
          input.actorEmail,
          cleanCompanyId,
          String(sub.id),
          JSON.stringify({ status: sub.status, currentPeriodEnd: sub.current_period_end }),
          JSON.stringify({ status: 'ACTIVE', planCode: preview.planCode, billingPeriod: preview.billingPeriod, amount, paymentReference: cleanRef, periodEnd: periodEnd.toISOString() }),
          input.reason || `Renewed subscription via payment ${cleanRef}`,
          input.ipAddress || null,
        ]
      );
    });

    tenantRepository.invalidateEntitlementCache(cleanCompanyId);
    return { payment: paymentRow, preview };
  }
}

export const subscriptionPaymentService = new SubscriptionPaymentService();
