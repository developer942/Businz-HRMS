/**
 * WhatsApp CRM Webhook Controller
 * Handles Meta Graph API Webhook Verification & Inbound Events
 * Portions adapted from wacrm (https://github.com/ArnasDon/wacrm)
 * Copyright (c) 2026 Arnas Donauskas - MIT License
 */
import crypto from 'crypto';
import { query } from '../config/database.js';
import { runWithTenantContext } from '../config/tenantTxContext.js';
import { metaApiClient } from '../services/whatsapp/metaApiClient.js';
import { crmRepository } from '../repositories/crmRepository.js';
export class CrmWebhookController {
    async resolveCompanyIdForPhoneNumberId(phoneNumberId) {
        const cleanPhoneId = String(phoneNumberId || '').trim();
        if (!cleanPhoneId) {
            return 'company-a';
        }
        try {
            const res = await runWithTenantContext(null, true, () => query(`SELECT company_id, setting_key, setting_val
             FROM public.company_settings
            WHERE setting_key LIKE 'whatsapp_integration%'
               OR setting_key = 'whatsapp_config'`));
            const rows = res.rows || [];
            let configuredCount = 0;
            for (const row of rows) {
                let val = row.setting_val;
                if (typeof val === 'string') {
                    try {
                        val = JSON.parse(val);
                    }
                    catch {
                        val = {};
                    }
                }
                const rowPhoneId = String(val?.phoneNumberId || val?.phone_number_id || '').trim();
                if (rowPhoneId)
                    configuredCount += 1;
                if (rowPhoneId && rowPhoneId === cleanPhoneId) {
                    if (row.company_id && String(row.company_id).trim()) {
                        return String(row.company_id).trim();
                    }
                    if (row.setting_key.startsWith('whatsapp_integration_')) {
                        return row.setting_key.slice('whatsapp_integration_'.length) || 'company-a';
                    }
                    return 'company-a';
                }
            }
            if (process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_PHONE_NUMBER_ID.trim() === cleanPhoneId) {
                return 'company-a';
            }
            if (configuredCount > 0) {
                return null; // Unrecognized phone_number_id when tenants are explicitly configured
            }
        }
        catch {
            // Fallback for isolated tests without PostgreSQL
        }
        return 'company-a';
    }
    /**
     * Meta Webhook Handshake Verification (GET)
     */
    async verifyWebhook(req, res) {
        const mode = req.query['hub.mode'];
        const token = req.query['hub.verify_token'];
        const challenge = req.query['hub.challenge'];
        const companyId = String(req.query['companyId'] || 'company-a').trim() || 'company-a';
        const config = await runWithTenantContext(companyId, false, () => metaApiClient.getConfig(companyId));
        const expectedToken = config?.webhookSecret || process.env.WHATSAPP_WEBHOOK_SECRET || 'businz_hrms_webhook_secret';
        if (mode === 'subscribe' && token === expectedToken) {
            console.log('[WhatsApp Webhook] Handshake verified successfully for company:', companyId);
            res.status(200).send(challenge);
        }
        else {
            console.warn('[WhatsApp Webhook] Verification token mismatch. Got:', token);
            res.status(403).send('Forbidden: Token mismatch');
        }
    }
    /**
     * Inbound WhatsApp Webhook Processor (POST)
     */
    async handleWebhookPayload(req, res) {
        const appSecret = (process.env.META_APP_SECRET || process.env.WHATSAPP_APP_SECRET || '').trim();
        const signatureHeader = String(req.headers['x-hub-signature-256'] || '').trim();
        if (appSecret && signatureHeader) {
            const rawBody = typeof req.rawBody === 'string' || Buffer.isBuffer(req.rawBody)
                ? req.rawBody
                : JSON.stringify(req.body || {});
            const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
            const sigBuf = Buffer.from(signatureHeader);
            const expBuf = Buffer.from(expected);
            if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
                res.status(401).json({ success: false, error: 'Invalid webhook signature' });
                return;
            }
        }
        // Immediate 200 OK acknowledgment to Meta to prevent retry loops
        res.status(200).json({ success: true });
        try {
            await this.processWebhookEventBody(req.body);
        }
        catch (err) {
            console.error('[CrmWebhook] Top-level error in handleWebhookPayload:', err);
        }
    }
    async processWebhookEventBody(body) {
        try {
            if (!body)
                return;
            console.log('[CrmWebhook] Inbound webhook event received:', JSON.stringify(body));
            if (body.object !== 'whatsapp_business_account') {
                console.log('[CrmWebhook] Ignored non-WABA event:', body.object);
                return;
            }
            const entries = body.entry || [];
            for (const entry of entries) {
                const changes = entry.changes || [];
                for (const change of changes) {
                    if (change.field !== 'messages')
                        continue;
                    const value = change.value;
                    if (!value)
                        continue;
                    // Resolve target tenant companyId securely from Meta metadata.phone_number_id BEFORE any DB access
                    const resolvedCompanyId = await this.resolveCompanyIdForPhoneNumberId(value?.metadata?.phone_number_id);
                    if (!resolvedCompanyId) {
                        console.warn('[CrmWebhook] Dropping inbound webhook event for unmapped phone_number_id:', value?.metadata?.phone_number_id);
                        continue;
                    }
                    await runWithTenantContext(resolvedCompanyId, false, async () => {
                        // 1. Process Message Delivery Status Updates (sent, delivered, read, failed)
                        const statuses = value.statuses || [];
                        for (const st of statuses) {
                            try {
                                const wamid = st.id;
                                const status = st.status; // 'sent' | 'delivered' | 'read' | 'failed'
                                const failureReason = st.errors ? JSON.stringify(st.errors) : undefined;
                                if (wamid && status) {
                                    console.log(`[CrmWebhook] Status update: wamid=${wamid}, status=${status}`);
                                    await crmRepository.updateMessageStatusByWamid(wamid, status, failureReason);
                                    await crmRepository.updateBroadcastRecipientStatus(wamid, status, failureReason);
                                }
                            }
                            catch (err) {
                                console.warn('[CrmWebhook] Error updating message status:', err);
                            }
                        }
                        // 2. Process Inbound Messages from Customers
                        const messages = value.messages || [];
                        const contactsMeta = value.contacts || [];
                        for (const msg of messages) {
                            try {
                                const senderPhone = msg.from;
                                const wamid = msg.id;
                                const contactMeta = contactsMeta.find((c) => c.wa_id === senderPhone);
                                const customerName = contactMeta?.profile?.name || `Customer ${senderPhone}`;
                                console.log(`[CrmWebhook] Inbound customer message from ${customerName} (${senderPhone}), company=${resolvedCompanyId}, wamid: ${wamid}`);
                                // Find or create contact using normalized matching across phone formats within resolvedCompanyId
                                let contact = await crmRepository.getContactById(senderPhone, resolvedCompanyId);
                                if (!contact) {
                                    console.log(`[CrmWebhook] No existing contact found for ${senderPhone}. Upserting new contact...`);
                                    contact = await crmRepository.upsertContact({
                                        companyId: resolvedCompanyId,
                                        phone: senderPhone,
                                        name: customerName,
                                        category: 'Customers',
                                        sourceType: 'INBOUND_CHAT',
                                        consentStatus: 'Opted In', // Inbound customer initiation provides explicit communication consent
                                        consentSource: 'Inbound WhatsApp Message',
                                        consentTimestamp: new Date().toISOString()
                                    });
                                }
                                else {
                                    console.log(`[CrmWebhook] Matched existing contact: ${contact.id} (${contact.name}, ${contact.phone})`);
                                }
                                // Get or create conversation thread
                                const conv = await crmRepository.getOrCreateConversation(contact.id, resolvedCompanyId);
                                console.log(`[CrmWebhook] Conversation ID: ${conv.id} for contact: ${contact.id}`);
                                // Determine message content
                                let contentType = 'text';
                                let contentText = '';
                                let mediaUrl;
                                let interactivePayload;
                                if (msg.type === 'text') {
                                    contentType = 'text';
                                    contentText = msg.text?.body || '';
                                }
                                else if (msg.type === 'image') {
                                    contentType = 'image';
                                    contentText = msg.image?.caption || '';
                                    mediaUrl = msg.image?.id; // Meta Media ID
                                    interactivePayload = {
                                        mediaId: msg.image?.id,
                                        mimeType: msg.image?.mime_type || 'image/jpeg',
                                        sha256: msg.image?.sha256,
                                    };
                                }
                                else if (msg.type === 'sticker') {
                                    contentType = 'image';
                                    contentText = '';
                                    mediaUrl = msg.sticker?.id;
                                    interactivePayload = {
                                        mediaId: msg.sticker?.id,
                                        mimeType: msg.sticker?.mime_type || 'image/webp',
                                        isSticker: true,
                                    };
                                }
                                else if (msg.type === 'document') {
                                    contentType = 'document';
                                    contentText = msg.document?.caption || msg.document?.filename || 'Document';
                                    mediaUrl = msg.document?.id;
                                    interactivePayload = {
                                        mediaId: msg.document?.id,
                                        filename: msg.document?.filename,
                                        mimeType: msg.document?.mime_type || 'application/pdf',
                                        sha256: msg.document?.sha256,
                                    };
                                }
                                else if (msg.type === 'video') {
                                    contentType = 'video';
                                    contentText = msg.video?.caption || '';
                                    mediaUrl = msg.video?.id;
                                    interactivePayload = {
                                        mediaId: msg.video?.id,
                                        mimeType: msg.video?.mime_type || 'video/mp4',
                                        sha256: msg.video?.sha256,
                                    };
                                }
                                else if (msg.type === 'audio') {
                                    contentType = 'audio';
                                    mediaUrl = msg.audio?.id;
                                    interactivePayload = {
                                        mediaId: msg.audio?.id,
                                        mimeType: msg.audio?.mime_type || 'audio/ogg',
                                        voice: Boolean(msg.audio?.voice),
                                    };
                                }
                                else if (msg.type === 'button') {
                                    contentType = 'interactive';
                                    contentText = msg.button?.text || '';
                                }
                                else if (msg.type === 'interactive') {
                                    contentType = 'interactive';
                                    contentText = msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || 'Interactive Response';
                                }
                                // Save inbound message
                                const saved = await crmRepository.insertMessage({
                                    conversationId: conv.id,
                                    companyId: resolvedCompanyId,
                                    senderType: 'customer',
                                    contentType,
                                    contentText,
                                    mediaUrl,
                                    interactivePayload,
                                    wamid,
                                    status: 'delivered'
                                });
                                console.log(`[CrmWebhook] Recorded inbound message: id=${saved.id}, conversationId=${conv.id}, sender=${customerName}, text="${contentText}"`);
                            }
                            catch (msgErr) {
                                console.error('[CrmWebhook] Error processing individual inbound message:', msgErr);
                            }
                        }
                    });
                }
            }
        }
        catch (err) {
            console.error('[CrmWebhook] Error processing webhook payload:', err);
        }
    }
}
export const crmWebhookController = new CrmWebhookController();
//# sourceMappingURL=crmWebhookController.js.map