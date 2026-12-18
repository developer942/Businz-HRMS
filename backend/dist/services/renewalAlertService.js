import { query, withTransaction } from '../config/database.js';
import { getCompanySmtpTransporter } from './emailService.js';
export class RenewalAlertService {
    async listAlertRules() {
        const res = await query(`SELECT milestone_days, is_active, channels
       FROM public.subscription_alert_rules
       ORDER BY milestone_days DESC`);
        return res.rows.map((r) => ({
            milestoneDays: Number(r.milestone_days),
            isActive: Boolean(r.is_active),
            channels: Array.isArray(r.channels) ? r.channels.map(String) : ['IN_APP'],
        }));
    }
    async updateAlertRules(rules, actor) {
        await withTransaction(async (client) => {
            for (const r of rules) {
                const days = Number(r.milestoneDays);
                if (!Number.isInteger(days) || days < 0 || days > 365) {
                    throw Object.assign(new Error(`Invalid milestoneDays: ${r.milestoneDays}`), { statusCode: 400, code: 'INVALID_ALERT_RULE' });
                }
                const channels = Array.isArray(r.channels) && r.channels.length > 0
                    ? Array.from(new Set(r.channels.map((c) => String(c).trim().toUpperCase())))
                    : ['IN_APP'];
                await client.query(`INSERT INTO public.subscription_alert_rules (milestone_days, is_active, channels, updated_by, updated_at)
           VALUES ($1, $2, $3::text[], $4, NOW())
           ON CONFLICT (milestone_days) DO UPDATE SET
             is_active = EXCLUDED.is_active,
             channels = EXCLUDED.channels,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()`, [days, Boolean(r.isActive), channels, actor.email]);
            }
            await client.query(`INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_entity_type, new_values, reason
         )
         VALUES ($1::uuid, $2, 'UPDATE_RENEWAL_ALERT_RULES', 'subscription_alert_rules', $3::jsonb, $4)`, [actor.userId || null, actor.email, JSON.stringify(rules), actor.reason || 'Updated renewal alert milestones']);
        });
        return this.listAlertRules();
    }
    /**
     * Evaluates due renewal reminders against active alert rules (default 30, 15, 7, 3, 1, 0 days).
     * Enforces database-level deduplication via uq_renewal_notif_dedup and NEVER fabricates
     * delivery status when SMTP/Push channels are not configured.
     */
    async processDueRenewalAlerts(nowUtc = new Date()) {
        const rules = (await this.listAlertRules()).filter((r) => r.isActive);
        const scheduledDate = nowUtc.toISOString().slice(0, 10);
        const nowMs = nowUtc.getTime();
        let checkedSubscriptions = 0;
        let notificationsScheduled = 0;
        let sentCount = 0;
        let skippedCount = 0;
        let failedCount = 0;
        let deduplicatedCount = 0;
        if (rules.length === 0) {
            return { checkedSubscriptions, notificationsScheduled, sentCount, skippedCount, failedCount, deduplicatedCount };
        }
        const subsRes = await query(`SELECT cs.id AS subscription_id, cs.company_id, cs.status, cs.trial_end_at, cs.current_period_end,
              c.name AS company_name, c.is_grandfathered
       FROM public.company_subscriptions cs
       JOIN public.companies c ON c.id = cs.company_id
       WHERE cs.is_grandfathered = FALSE
         AND cs.auto_suspend_exempt = FALSE
         AND c.is_grandfathered = FALSE
         AND cs.company_id <> 'company-a'
         AND cs.status NOT IN ('CANCELLED', 'SUSPENDED')`);
        for (const sub of subsRes.rows) {
            checkedSubscriptions++;
            const targetIso = sub.status.startsWith('TRIAL_')
                ? (sub.trial_end_at || sub.current_period_end)
                : sub.current_period_end;
            if (!targetIso)
                continue;
            const expiryMs = new Date(targetIso).getTime();
            const daysRemaining = Math.max(0, Math.ceil((expiryMs - nowMs) / (24 * 60 * 60 * 1000)));
            const matchingRule = rules.find((r) => r.milestoneDays === daysRemaining);
            if (!matchingRule)
                continue;
            // Authorized billing admins first, fallback to active CEOs of that company
            const recipientsRes = await query(`SELECT u.id AS user_id, u.email, cm.employee_record_id, cm.is_billing_admin, cm.role_key
         FROM public.company_memberships cm
         JOIN public.users u ON u.id = cm.user_id
         WHERE cm.company_id = $1
           AND cm.status = 'ACTIVE'
           AND (cm.is_billing_admin = TRUE OR cm.role_key = 'ceo')
         ORDER BY cm.is_billing_admin DESC`, [String(sub.company_id)]);
            for (const rec of recipientsRes.rows) {
                for (const channel of matchingRule.channels) {
                    const notifType = matchingRule.milestoneDays === 0 ? 'SUBSCRIPTION_EXPIRY_DAY' : `RENEWAL_REMINDER_${matchingRule.milestoneDays}D`;
                    const ins = await query(`INSERT INTO public.subscription_renewal_notifications (
               company_id, subscription_id, notification_type, milestone_days,
               recipient_user_id, recipient_email, channel, scheduled_date, delivery_status
             )
             VALUES ($1, $2::uuid, $3, $4, $5::uuid, $6, $7, $8::date, 'PENDING')
             ON CONFLICT ON CONSTRAINT uq_renewal_notif_dedup DO NOTHING
             RETURNING id`, [
                        String(sub.company_id),
                        String(sub.subscription_id),
                        notifType,
                        matchingRule.milestoneDays,
                        String(rec.user_id),
                        String(rec.email),
                        channel,
                        scheduledDate,
                    ]);
                    if (!ins.rows[0]) {
                        deduplicatedCount++;
                        continue;
                    }
                    notificationsScheduled++;
                    const notifId = String(ins.rows[0].id);
                    if (channel === 'IN_APP') {
                        try {
                            const title = matchingRule.milestoneDays === 0
                                ? `${sub.company_name}: Subscription expires today`
                                : `${sub.company_name}: Subscription expires in ${matchingRule.milestoneDays} day(s)`;
                            const message = `Please submit renewal payment to avoid workspace interruption.`;
                            const notifInsert = await query(`INSERT INTO public.notifications (company_id, title, message, priority, category, created_at)
                 VALUES ($1, $2, $3, 'High', 'Subscription', NOW())
                 RETURNING id`, [String(sub.company_id), title, message]);
                            const createdNotifId = notifInsert.rows[0]?.id;
                            if (createdNotifId && rec.employee_record_id) {
                                await query(`INSERT INTO public.notification_recipients (company_id, notification_id, employee_id, is_read)
                   VALUES ($1, $2::uuid, $3::uuid, FALSE)`, [String(sub.company_id), String(createdNotifId), String(rec.employee_record_id)]);
                            }
                            await query(`UPDATE public.subscription_renewal_notifications
                 SET delivery_status = 'SENT', sent_at = NOW()
                 WHERE id = $1::uuid`, [notifId]);
                            sentCount++;
                        }
                        catch (err) {
                            await query(`UPDATE public.subscription_renewal_notifications
                 SET delivery_status = 'FAILED', retry_count = retry_count + 1, last_error = $2
                 WHERE id = $1::uuid`, [notifId, String(err?.message || err)]);
                            failedCount++;
                        }
                    }
                    else if (channel === 'EMAIL') {
                        const smtpDetails = await getCompanySmtpTransporter(String(sub.company_id));
                        if (!smtpDetails?.transporter) {
                            await query(`UPDATE public.subscription_renewal_notifications
                 SET delivery_status = 'SKIPPED', last_error = 'SMTP transporter not configured'
                 WHERE id = $1::uuid`, [notifId]);
                            skippedCount++;
                        }
                        else {
                            try {
                                const mailFrom = smtpDetails.source === 'company'
                                    ? `"${smtpDetails.senderName || 'Businz HRMS'}" <${smtpDetails.senderEmail}>`
                                    : process.env.SMTP_FROM || `"${smtpDetails.senderName || 'Businz HRMS'}" <${smtpDetails.senderEmail}>`;
                                await smtpDetails.transporter.sendMail({
                                    from: mailFrom,
                                    to: String(rec.email),
                                    subject: `BUSINZ HRMS Renewal Reminder — ${sub.company_name}`,
                                    text: `Your subscription expires in ${matchingRule.milestoneDays} day(s) (${targetIso}). Please submit renewal verification in Billing.`,
                                });
                                await query(`UPDATE public.subscription_renewal_notifications
                   SET delivery_status = 'SENT', sent_at = NOW()
                   WHERE id = $1::uuid`, [notifId]);
                                sentCount++;
                            }
                            catch (err) {
                                await query(`UPDATE public.subscription_renewal_notifications
                   SET delivery_status = 'FAILED', retry_count = retry_count + 1, last_error = $2
                   WHERE id = $1::uuid`, [notifId, String(err?.message || err)]);
                                failedCount++;
                            }
                        }
                    }
                    else {
                        // PUSH or other channel not configured in backend worker yet — record SKIPPED honestly
                        await query(`UPDATE public.subscription_renewal_notifications
               SET delivery_status = 'SKIPPED', last_error = $2
               WHERE id = $1::uuid`, [notifId, `Channel ${channel} delivery not configured`]);
                        skippedCount++;
                    }
                }
            }
        }
        return {
            checkedSubscriptions,
            notificationsScheduled,
            sentCount,
            skippedCount,
            failedCount,
            deduplicatedCount,
        };
    }
}
export const renewalAlertService = new RenewalAlertService();
//# sourceMappingURL=renewalAlertService.js.map