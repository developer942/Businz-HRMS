/**
 * WhatsApp CRM Webhook Controller
 * Handles Meta Graph API Webhook Verification & Inbound Events
 * Portions adapted from wacrm (https://github.com/ArnasDon/wacrm)
 * Copyright (c) 2026 Arnas Donauskas - MIT License
 */
import { metaApiClient } from '../services/whatsapp/metaApiClient.js';
import { crmRepository } from '../repositories/crmRepository.js';
export class CrmWebhookController {
    /**
     * Meta Webhook Handshake Verification (GET)
     */
    async verifyWebhook(req, res) {
        const mode = req.query['hub.mode'];
        const token = req.query['hub.verify_token'];
        const challenge = req.query['hub.challenge'];
        const companyId = String(req.query['companyId'] || 'company-a');
        const config = await metaApiClient.getConfig(companyId);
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
                    // 1. Process Message Delivery Status Updates (sent, delivered, read, failed)
                    // Processed independently so any status error never blocks incoming customer messages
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
                    // Processed independently from statuses
                    const messages = value.messages || [];
                    const contactsMeta = value.contacts || [];
                    for (const msg of messages) {
                        try {
                            const senderPhone = msg.from;
                            const wamid = msg.id;
                            const contactMeta = contactsMeta.find((c) => c.wa_id === senderPhone);
                            const customerName = contactMeta?.profile?.name || `Customer ${senderPhone}`;
                            console.log(`[CrmWebhook] Inbound customer message from ${customerName} (${senderPhone}), wamid: ${wamid}`);
                            // Find or create contact using normalized matching across phone formats
                            let contact = await crmRepository.getContactById(senderPhone, 'company-a');
                            if (!contact) {
                                console.log(`[CrmWebhook] No existing contact found for ${senderPhone}. Upserting new contact...`);
                                contact = await crmRepository.upsertContact({
                                    companyId: 'company-a',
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
                            const conv = await crmRepository.getOrCreateConversation(contact.id, 'company-a');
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
                                companyId: 'company-a',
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