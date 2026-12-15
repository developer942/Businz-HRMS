/**
 * WhatsApp CRM Controller for BUSINZ HRMS
 * Native REST handlers for CRM operations
 * Portions adapted from wacrm (https://github.com/ArnasDon/wacrm)
 * Copyright (c) 2026 Arnas Donauskas - MIT License
 */
import { crmRepository, isSuppressedMetaTemplate } from '../repositories/crmRepository.js';
import { crmMessageSender } from '../services/whatsapp/crmMessageSender.js';
import { metaApiClient } from '../services/whatsapp/metaApiClient.js';
const ALLOWED_HEADER_MEDIA_MIMES = {
    'image/png': { maxBytes: 5 * 1024 * 1024, defaultExt: 'png' },
    'image/jpeg': { maxBytes: 5 * 1024 * 1024, defaultExt: 'jpg' },
    'image/jpg': { maxBytes: 5 * 1024 * 1024, defaultExt: 'jpg' },
    'image/webp': { maxBytes: 5 * 1024 * 1024, defaultExt: 'webp' },
    'video/mp4': { maxBytes: 16 * 1024 * 1024, defaultExt: 'mp4' },
    'video/3gpp': { maxBytes: 16 * 1024 * 1024, defaultExt: '3gp' },
    'application/pdf': { maxBytes: 25 * 1024 * 1024, defaultExt: 'pdf' },
};
function buildPublicMediaUrls(req, assetId) {
    const relativeUrl = `/api/v1/crm/public-media/${assetId}`;
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
    const isLocalHost = !host || host.includes('localhost') || host.includes('127.0.0.1');
    const proto = forwardedProto || (isLocalHost ? req.protocol || 'http' : 'https');
    const publicUrl = host ? `${proto}://${host}${relativeUrl}` : `https://hrms.businz.com${relativeUrl}`;
    return { url: relativeUrl, publicUrl };
}
function decodeMediaDataUrl(dataUrl, fallbackMime) {
    const trimmed = String(dataUrl || '').trim();
    const match = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
    if (!match) {
        throw new Error('Invalid media data URL. Expected a base64-encoded image, video, or PDF.');
    }
    let mimeType = match[1].split(';')[0].trim().toLowerCase();
    if (mimeType === 'image/jpg')
        mimeType = 'image/jpeg';
    if (!ALLOWED_HEADER_MEDIA_MIMES[mimeType] && fallbackMime) {
        const cleanFallback = fallbackMime.split(';')[0].trim().toLowerCase();
        if (ALLOWED_HEADER_MEDIA_MIMES[cleanFallback]) {
            mimeType = cleanFallback === 'image/jpg' ? 'image/jpeg' : cleanFallback;
        }
    }
    const rule = ALLOWED_HEADER_MEDIA_MIMES[mimeType];
    if (!rule) {
        throw new Error(`Unsupported media type "${mimeType}". Allowed: PNG, JPG, WEBP, MP4, or PDF.`);
    }
    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer || buffer.length === 0) {
        throw new Error('Uploaded file is empty (0 bytes).');
    }
    if (buffer.length > rule.maxBytes) {
        const maxMb = Math.round(rule.maxBytes / (1024 * 1024));
        throw new Error(`File exceeds maximum allowed size of ${maxMb} MB.`);
    }
    return { mimeType, buffer };
}
function isValidHeaderMediaUrl(val) {
    const clean = String(val || '').trim();
    if (!clean)
        return false;
    return (/^https?:\/\//i.test(clean) ||
        clean.startsWith('/api/v1/crm/public-media/') ||
        clean.startsWith('/api/crm/public-media/'));
}
export class CrmController {
    // ============================================================
    // Contacts
    // ============================================================
    async getContacts(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const search = req.query.search;
            const category = req.query.category;
            const consentStatus = req.query.consentStatus;
            const tagId = req.query.tagId;
            const limit = parseInt(req.query.limit || '50', 10);
            const offset = parseInt(req.query.offset || '0', 10);
            const result = await crmRepository.getContacts({
                companyId,
                search,
                category,
                consentStatus,
                tagId,
                limit,
                offset
            });
            res.status(200).json({ success: true, data: result.contacts, total: result.total });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to fetch contacts' });
        }
    }
    async getContactById(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            const contact = await crmRepository.getContactById(id, companyId);
            if (!contact) {
                res.status(404).json({ success: false, error: 'Contact not found' });
                return;
            }
            res.status(200).json({ success: true, data: contact });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Error fetching contact' });
        }
    }
    async upsertContact(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const { phone, name, email, companyName, designation, category, consentStatus, notes, avatarUrl } = req.body;
            if (!phone || !name) {
                res.status(400).json({ success: false, error: 'Name and Phone number are required' });
                return;
            }
            const saved = await crmRepository.upsertContact({
                companyId,
                phone,
                name,
                email,
                companyName,
                designation,
                category: category || 'Customers',
                consentStatus: (!consentStatus || consentStatus === 'Unknown') ? 'Opted In' : consentStatus,
                notes,
                avatarUrl
            });
            res.status(200).json({ success: true, data: saved });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to save contact' });
        }
    }
    async updateContactAvatar(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            const { avatarUrl } = req.body;
            if (!avatarUrl) {
                res.status(400).json({ success: false, error: 'avatarUrl is required' });
                return;
            }
            const existing = await crmRepository.getContactById(id, companyId);
            if (!existing) {
                res.status(404).json({ success: false, error: 'Contact not found' });
                return;
            }
            const updated = await crmRepository.upsertContact({
                companyId,
                phone: existing.phone,
                name: existing.name,
                avatarUrl
            });
            res.status(200).json({ success: true, data: updated });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to update avatar' });
        }
    }
    async deleteContact(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            const success = await crmRepository.deleteContact(id, companyId);
            res.status(200).json({ success });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to delete contact' });
        }
    }
    async recordConsent(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            const { consentStatus, consentDate, source, notes } = req.body;
            if (!consentStatus || !['Opted In', 'Opted Out', 'Unknown'].includes(consentStatus)) {
                res.status(400).json({
                    success: false,
                    error: 'consentStatus must be Opted In, Opted Out, or Unknown'
                });
                return;
            }
            const updated = await crmRepository.recordConsent({
                companyId,
                contactId: id,
                consentStatus,
                consentDate: consentDate ? new Date(consentDate).toISOString() : new Date().toISOString(),
                source: source || 'Direct WhatsApp / Manual Entry',
                notes: notes || undefined,
                recordedById: req.user?.id,
                recordedByName: req.user?.name || req.user?.employeeId || 'Authorized User'
            });
            res.status(200).json({
                success: true,
                data: updated,
                message: 'WhatsApp consent recorded successfully'
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Failed to record consent'
            });
        }
    }
    // ============================================================
    // Tags
    // ============================================================
    async getTags(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const tags = await crmRepository.getTags(companyId);
            res.status(200).json({ success: true, data: tags });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to fetch tags' });
        }
    }
    async createTag(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const { name, color } = req.body;
            if (!name) {
                res.status(400).json({ success: false, error: 'Tag name is required' });
                return;
            }
            const tag = await crmRepository.createTag(companyId, name, color || '#0E7490');
            res.status(201).json({ success: true, data: tag });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to create tag' });
        }
    }
    async assignTag(req, res) {
        try {
            const id = String(req.params.id); // contactId
            const companyId = req.tenant?.companyId || req.user?.company_id || 'company-a';
            const { tagId } = req.body;
            if (!tagId) {
                res.status(400).json({ success: false, error: 'tagId is required' });
                return;
            }
            await crmRepository.assignTagToContact(id, String(tagId), companyId);
            res.status(200).json({ success: true });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to assign tag' });
        }
    }
    async removeTag(req, res) {
        try {
            const id = String(req.params.id);
            const tagId = String(req.params.tagId);
            const companyId = req.tenant?.companyId || req.user?.company_id || 'company-a';
            await crmRepository.removeTagFromContact(id, tagId, companyId);
            res.status(200).json({ success: true });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to remove tag' });
        }
    }
    // ============================================================
    // Conversations
    // ============================================================
    async getConversations(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const status = req.query.status;
            const assignedEmployeeId = req.query.assignedEmployeeId;
            const search = req.query.search;
            const parsedLimit = parseInt(req.query.limit || '500', 10);
            const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(1, parsedLimit), 2000) : 500;
            const parsedOffset = parseInt(req.query.offset || '0', 10);
            const offset = Number.isFinite(parsedOffset) ? Math.max(0, parsedOffset) : 0;
            const page = await crmRepository.getConversationsPage({
                companyId,
                status,
                assignedEmployeeId,
                search,
                limit,
                offset
            });
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json({
                success: true,
                data: page.conversations,
                total: page.total,
                counts: page.counts
            });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to fetch conversations' });
        }
    }
    async getConversationById(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            const conv = await crmRepository.getConversationById(id, companyId);
            if (!conv) {
                res.status(404).json({ success: false, error: 'Conversation not found' });
                return;
            }
            res.status(200).json({ success: true, data: conv });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Error fetching conversation' });
        }
    }
    async startOrGetConversation(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const { contactId, phone, name } = req.body;
            let targetContactId = contactId ? String(contactId).trim() : '';
            if (!targetContactId && phone) {
                let contact = await crmRepository.getContactById(String(phone), companyId);
                if (!contact) {
                    contact = await crmRepository.upsertContact({
                        companyId,
                        phone: String(phone),
                        name: name || String(phone),
                        sourceType: 'MANUAL',
                        consentStatus: 'Opted In'
                    });
                }
                targetContactId = contact.id;
            }
            if (!targetContactId) {
                res.status(400).json({ success: false, error: 'contactId or phone is required' });
                return;
            }
            const conv = await crmRepository.getOrCreateConversation(targetContactId, companyId);
            res.status(200).json({ success: true, data: conv });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to start conversation' });
        }
    }
    async assignConversation(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            const { employeeId, employeeName } = req.body;
            const success = await crmRepository.updateConversationAssignment(id, employeeId || null, employeeName || null, companyId);
            res.status(200).json({ success });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to assign conversation' });
        }
    }
    async updateConversationStatus(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id || '').trim();
            const status = String(req.body?.status || '').trim().toLowerCase();
            if (!['open', 'closed', 'snoozed'].includes(status)) {
                res.status(400).json({ success: false, error: 'Status must be open, closed, or snoozed' });
                return;
            }
            const updated = await crmRepository.updateConversationStatus(id, status, companyId);
            if (!updated) {
                res.status(404).json({ success: false, error: 'Conversation not found' });
                return;
            }
            const counts = await crmRepository.getConversationCounts(companyId);
            res.status(200).json({ success: true, data: updated, counts });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to update conversation status' });
        }
    }
    async markAsRead(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            await crmRepository.markConversationRead(id, companyId);
            const counts = await crmRepository.getConversationCounts(companyId);
            res.status(200).json({ success: true, counts });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to mark as read' });
        }
    }
    async markAsUnread(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            const updated = await crmRepository.markConversationUnread(id, companyId);
            if (!updated) {
                res.status(404).json({ success: false, error: 'Conversation not found' });
                return;
            }
            const counts = await crmRepository.getConversationCounts(companyId);
            res.status(200).json({ success: true, data: updated, counts });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to mark as unread' });
        }
    }
    // ============================================================
    // Messages
    // ============================================================
    async getMessages(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id); // conversationId
            const limit = parseInt(req.query.limit || '100', 10);
            const offset = parseInt(req.query.offset || '0', 10);
            const messages = await crmRepository.getMessages(id, companyId, limit, offset);
            res.status(200).json({ success: true, data: messages });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to fetch messages' });
        }
    }
    async sendMessage(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id); // conversationId
            const { text } = req.body;
            const agentEmployeeId = req.user?.employeeId || req.user?.id || 'AGENT-DEFAULT';
            if (!text || !text.trim()) {
                res.status(400).json({ success: false, error: 'Message text is required' });
                return;
            }
            const msg = await crmMessageSender.sendDirectMessage({
                conversationId: id,
                text: text.trim(),
                agentEmployeeId,
                companyId
            });
            res.status(201).json({ success: true, data: msg });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to send message' });
        }
    }
    async sendTemplateMessage(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const { contactId, recipientPhone, recipientName, templateName, language, components, category, bodyParameters, headerParameters, headerUrl, headerType, broadcastId, allowRestrictedOverride } = req.body;
            const agentEmployeeId = req.user?.employeeId || req.user?.id || 'AGENT-DEFAULT';
            let targetContactId = contactId;
            if (!targetContactId && recipientPhone) {
                let contact = await crmRepository.getContactById(recipientPhone, companyId);
                if (!contact) {
                    contact = await crmRepository.upsertContact({
                        companyId,
                        phone: recipientPhone,
                        name: recipientName || recipientPhone,
                        sourceType: 'MANUAL',
                        consentStatus: 'Opted In'
                    });
                }
                targetContactId = contact.id;
            }
            if (!targetContactId || !templateName) {
                res.status(400).json({ success: false, error: 'contactId (or recipientPhone) and templateName are required' });
                return;
            }
            // If components provided directly, preserve them
            let initialComponents = Array.isArray(components) && components.length > 0 ? [...components] : [];
            // If headerParameters provided and no header component in initialComponents
            if (headerParameters && Array.isArray(headerParameters) && headerParameters.length > 0 && !initialComponents.some((c) => String(c?.type || '').toLowerCase() === 'header')) {
                initialComponents.unshift({
                    type: 'header',
                    parameters: headerParameters
                });
            }
            // If bodyParameters provided and no body component in initialComponents
            if (bodyParameters && Array.isArray(bodyParameters) && bodyParameters.length > 0 && !initialComponents.some((c) => String(c?.type || '').toLowerCase() === 'body')) {
                initialComponents.push({
                    type: 'body',
                    parameters: bodyParameters.map((p) => ({ type: 'text', text: String(p) }))
                });
            }
            const msg = await crmMessageSender.sendTemplateMessage({
                contactId: targetContactId,
                templateName,
                language: language || undefined,
                components: initialComponents,
                category: category || 'UTILITY',
                headerUrl,
                headerType,
                bodyParameters: Array.isArray(bodyParameters) ? bodyParameters : undefined,
                agentEmployeeId,
                companyId,
                broadcastId: broadcastId || undefined,
                allowRestrictedOverride: Boolean(allowRestrictedOverride)
            });
            res.status(201).json({ success: true, data: msg });
        }
        catch (err) {
            const errMsg = err instanceof Error ? err.message : 'Template send failed';
            const isRestricted = errMsg.includes('131049') || errMsg.includes('cooling-off period');
            res.status(isRestricted ? 429 : 400).json({
                success: false,
                error: errMsg,
                errorCode: isRestricted ? 131049 : undefined,
                isMarketingRestricted: isRestricted
            });
        }
    }
    async getMedia(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const mediaId = String(req.params.mediaId || '').trim();
            const forceDownload = req.query.download === '1' || req.query.download === 'true';
            const requestedFilename = typeof req.query.filename === 'string' ? req.query.filename.trim() : '';
            const result = await metaApiClient.downloadMediaById(mediaId, companyId);
            if (!result.success || !result.buffer) {
                res.status(result.statusCode || 502).json({
                    success: false,
                    error: result.error || 'Failed to load WhatsApp media'
                });
                return;
            }
            const rawMime = (result.mimeType || 'application/octet-stream').toLowerCase();
            const safeInlineMimes = new Set([
                'image/jpeg',
                'image/jpg',
                'image/png',
                'image/webp',
                'image/gif',
                'image/avif',
                'application/pdf',
                'video/mp4',
                'video/3gpp',
                'video/webm',
                'audio/ogg',
                'audio/mpeg',
                'audio/mp4',
                'audio/aac',
                'audio/amr',
                'audio/opus',
                'audio/webm',
                'text/plain',
            ]);
            const mimeExtMap = {
                'image/jpeg': 'jpg',
                'image/jpg': 'jpg',
                'image/png': 'png',
                'image/webp': 'webp',
                'image/gif': 'gif',
                'image/avif': 'avif',
                'application/pdf': 'pdf',
                'video/mp4': 'mp4',
                'video/3gpp': '3gp',
                'video/webm': 'webm',
                'audio/ogg': 'ogg',
                'audio/mpeg': 'mp3',
                'audio/mp4': 'm4a',
                'audio/aac': 'aac',
                'audio/amr': 'amr',
                'audio/opus': 'opus',
                'audio/webm': 'weba',
                'text/plain': 'txt',
                'application/msword': 'doc',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
                'application/vnd.ms-excel': 'xls',
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
            };
            const isSafeInline = safeInlineMimes.has(rawMime);
            const responseMime = isSafeInline ? rawMime : 'application/octet-stream';
            const ext = mimeExtMap[rawMime] || 'bin';
            const shortId = mediaId.replace(/[^A-Za-z0-9]/g, '').slice(-8) || 'media';
            const prefix = rawMime.startsWith('image/')
                ? 'whatsapp-image'
                : rawMime.startsWith('video/')
                    ? 'whatsapp-video'
                    : rawMime.startsWith('audio/')
                        ? 'whatsapp-audio'
                        : 'whatsapp-file';
            let safeName = requestedFilename
                .replace(/[/\\?%*:|"<>]/g, '_')
                .replace(/[^\x20-\x7E]/g, '')
                .trim()
                .slice(0, 120);
            if (!safeName) {
                safeName = `${prefix}-${shortId}.${ext}`;
            }
            else if (!/\.[A-Za-z0-9]{2,5}$/.test(safeName)) {
                safeName = `${safeName}.${ext}`;
            }
            const disposition = forceDownload || !isSafeInline ? 'attachment' : 'inline';
            res.setHeader('Content-Type', responseMime);
            res.setHeader('Content-Length', String(result.buffer.length));
            res.setHeader('Content-Disposition', `${disposition}; filename="${safeName}"`);
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Cache-Control', 'private, max-age=86400');
            res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
            res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Type');
            res.status(200).send(result.buffer);
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Failed to stream WhatsApp media'
            });
        }
    }
    async uploadHeaderMedia(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const { dataUrl, filename, mimeType } = req.body || {};
            if (!dataUrl || typeof dataUrl !== 'string') {
                res.status(400).json({ success: false, error: 'dataUrl (base64 file payload) is required' });
                return;
            }
            const decoded = decodeMediaDataUrl(dataUrl, typeof mimeType === 'string' ? mimeType : undefined);
            const ext = ALLOWED_HEADER_MEDIA_MIMES[decoded.mimeType]?.defaultExt || 'png';
            const safeFilename = (typeof filename === 'string' && filename.trim())
                ? filename.trim()
                : `template-header.${ext}`;
            const saved = await crmRepository.saveMediaAsset({
                companyId,
                filename: safeFilename,
                mimeType: decoded.mimeType,
                buffer: decoded.buffer,
            });
            const { url, publicUrl } = buildPublicMediaUrls(req, saved.id);
            res.status(201).json({
                success: true,
                data: {
                    id: saved.id,
                    url,
                    publicUrl,
                    filename: saved.filename,
                    mimeType: saved.mimeType,
                    byteSize: saved.byteSize,
                },
            });
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to upload header media';
            const isClientErr = /invalid|unsupported|exceeds|empty|required/i.test(msg);
            res.status(isClientErr ? 400 : 500).json({ success: false, error: msg });
        }
    }
    async getPublicMediaAsset(req, res) {
        try {
            const id = String(req.params.id || '').trim();
            const asset = await crmRepository.getMediaAssetById(id);
            if (!asset) {
                res.status(404).json({ success: false, error: 'Media asset not found' });
                return;
            }
            const safeMime = ALLOWED_HEADER_MEDIA_MIMES[asset.mimeType] ? asset.mimeType : 'application/octet-stream';
            const safeName = asset.filename.replace(/["\\\r\n]/g, '_');
            res.setHeader('Content-Type', safeMime);
            res.setHeader('Content-Length', String(asset.buffer.length));
            res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
            res.status(200).send(asset.buffer);
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Failed to serve media asset',
            });
        }
    }
    async createBroadcast(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const employeeId = req.user?.employeeId || req.user?.id || 'AGENT-DEFAULT';
            const { name, templateName, templateLanguage, templateVariables, audienceFilter, scheduledAt, status, totalRecipients } = req.body;
            const created = await crmRepository.createBroadcast({
                companyId,
                name: name || `Broadcast ${new Date().toLocaleDateString()}`,
                templateName,
                templateLanguage: templateLanguage || 'en',
                templateVariables,
                audienceFilter,
                scheduledAt,
                status: status || 'completed',
                totalRecipients: totalRecipients || 0,
                createdByEmployeeId: employeeId
            });
            res.status(201).json({ success: true, data: created });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to create broadcast' });
        }
    }
    async updateBroadcastStatus(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            const status = String(req.body?.status || '').trim();
            const allowed = ['draft', 'scheduled', 'sending', 'sent', 'completed', 'failed'];
            if (!allowed.includes(status)) {
                res.status(400).json({ success: false, error: 'Invalid broadcast status' });
                return;
            }
            const updated = await crmRepository.updateBroadcastStatus(id, status, companyId);
            if (!updated) {
                res.status(404).json({ success: false, error: 'Broadcast not found' });
                return;
            }
            res.status(200).json({ success: true, data: updated });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to update broadcast status' });
        }
    }
    // ============================================================
    // Broadcasts
    // ============================================================
    async getBroadcasts(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const broadcasts = await crmRepository.getBroadcasts(companyId);
            res.status(200).json({ success: true, data: broadcasts });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to fetch broadcasts' });
        }
    }
    async getBroadcastById(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            const result = await crmRepository.getBroadcastById(id, companyId);
            if (!result.broadcast) {
                res.status(404).json({ success: false, error: 'Broadcast not found' });
                return;
            }
            res.status(200).json({ success: true, data: result.broadcast, recipients: result.recipients });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Error fetching broadcast' });
        }
    }
    // ============================================================
    // Templates & Health
    // ============================================================
    async getTemplates(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const category = req.query.category;
            const status = req.query.status;
            const search = req.query.search;
            const skipAutoSync = String(req.query.skipAutoSync || '').toLowerCase() === 'true';
            let templates = await crmRepository.getTemplates(companyId, { category, status, search });
            // If database has 0 templates and no query filters, attempt an initial auto-sync with Meta
            // while respecting deleted template tombstones so intentionally deleted templates never resurrect
            if (!skipAutoSync && templates.length === 0 && !category && !status && !search) {
                try {
                    const [metaRes, deletedMap] = await Promise.all([
                        metaApiClient.getTemplates(companyId),
                        crmRepository.getDeletedTemplatesMap(companyId),
                    ]);
                    if (metaRes.success && Array.isArray(metaRes.data) && metaRes.data.length > 0) {
                        for (const mt of metaRes.data) {
                            if (isSuppressedMetaTemplate(mt, deletedMap))
                                continue;
                            await crmRepository.upsertMetaTemplate(mt, companyId);
                        }
                        templates = await crmRepository.getTemplates(companyId);
                    }
                }
                catch {
                    // Non-blocking auto-sync
                }
            }
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json({ success: true, data: templates });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to fetch templates' });
        }
    }
    async getTemplateById(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            const template = await crmRepository.getTemplateById(id, companyId);
            if (!template) {
                res.status(404).json({ success: false, error: 'Template not found' });
                return;
            }
            res.status(200).json({ success: true, data: template });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to fetch template' });
        }
    }
    async saveTemplateDraft(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const { id, name, category, language, headerType, headerContent, headerExample, bodyText, bodyExampleValues, footerText, buttons, rawComponents, status } = req.body;
            if (!name || !name.trim()) {
                res.status(400).json({ success: false, error: 'Template name is required' });
                return;
            }
            const cleanName = name.toLowerCase().trim();
            if (!/^[a-z0-9_]+$/.test(cleanName)) {
                res.status(400).json({
                    success: false,
                    error: 'Template name can only contain lowercase alphanumeric characters and underscores (e.g. order_update_v1)'
                });
                return;
            }
            if (!bodyText || !bodyText.trim()) {
                res.status(400).json({ success: false, error: 'Message body text is required' });
                return;
            }
            const validCategories = ['MARKETING', 'UTILITY', 'AUTHENTICATION'];
            const cat = (category || 'MARKETING').toUpperCase();
            if (!validCategories.includes(cat)) {
                res.status(400).json({ success: false, error: 'Category must be MARKETING, UTILITY, or AUTHENTICATION' });
                return;
            }
            const normHeaderType = String(headerType || 'NONE').toUpperCase();
            let resolvedHeaderContent = headerContent ? String(headerContent).trim() : null;
            let resolvedHeaderExample = Array.isArray(headerExample)
                ? headerExample.filter(Boolean).map((v) => String(v).trim())
                : [];
            // If a media header was provided as a base64 data URL, persist it into crm_media_assets
            // and store a clean permanent URL in both headerContent and headerExample
            if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(normHeaderType)) {
                const rawMediaSource = resolvedHeaderExample[0] || resolvedHeaderContent || '';
                if (rawMediaSource.startsWith('data:')) {
                    const decoded = decodeMediaDataUrl(rawMediaSource);
                    const ext = ALLOWED_HEADER_MEDIA_MIMES[decoded.mimeType]?.defaultExt || 'png';
                    const preferredName = resolvedHeaderContent && !resolvedHeaderContent.startsWith('data:') && !isValidHeaderMediaUrl(resolvedHeaderContent)
                        ? resolvedHeaderContent
                        : `${cleanName}-header.${ext}`;
                    const asset = await crmRepository.saveMediaAsset({
                        companyId,
                        filename: preferredName,
                        mimeType: decoded.mimeType,
                        buffer: decoded.buffer,
                    });
                    const { publicUrl } = buildPublicMediaUrls(req, asset.id);
                    resolvedHeaderContent = publicUrl;
                    resolvedHeaderExample = [publicUrl];
                }
                else if (isValidHeaderMediaUrl(rawMediaSource)) {
                    resolvedHeaderContent = rawMediaSource;
                    resolvedHeaderExample = [rawMediaSource];
                }
                else if (isValidHeaderMediaUrl(resolvedHeaderContent)) {
                    resolvedHeaderExample = [resolvedHeaderContent];
                }
            }
            const saved = await crmRepository.saveTemplateDraft({
                id: typeof id === 'string' && id.trim() ? id.trim() : undefined,
                name: cleanName,
                category: cat,
                language: language || 'en',
                headerType: normHeaderType,
                headerContent: resolvedHeaderContent,
                headerExample: resolvedHeaderExample,
                bodyText: bodyText.trim(),
                bodyExampleValues: bodyExampleValues || [],
                footerText: footerText ? footerText.trim() : null,
                buttons: buttons || [],
                rawComponents: rawComponents || [],
                status: status || 'DRAFT'
            }, companyId);
            // Creating/saving a fresh template with this name clears any prior delete suppression
            await crmRepository.clearDeletedTemplate(companyId, cleanName, language || 'en');
            res.status(200).json({ success: true, data: saved });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to save template draft' });
        }
    }
    async updateTemplateHeaderMedia(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id || '').trim();
            const { headerUrl, dataUrl, filename, mimeType } = req.body || {};
            if (!id) {
                res.status(400).json({ success: false, error: 'Template ID is required' });
                return;
            }
            const existing = await crmRepository.getTemplateById(id, companyId);
            if (!existing) {
                res.status(404).json({ success: false, error: 'Template not found' });
                return;
            }
            let finalUrl = typeof headerUrl === 'string' ? headerUrl.trim() : '';
            if (typeof dataUrl === 'string' && dataUrl.trim().startsWith('data:')) {
                const decoded = decodeMediaDataUrl(dataUrl, typeof mimeType === 'string' ? mimeType : undefined);
                const ext = ALLOWED_HEADER_MEDIA_MIMES[decoded.mimeType]?.defaultExt || 'png';
                const safeFilename = (typeof filename === 'string' && filename.trim())
                    ? filename.trim()
                    : `${existing.name}-header.${ext}`;
                const asset = await crmRepository.saveMediaAsset({
                    companyId,
                    filename: safeFilename,
                    mimeType: decoded.mimeType,
                    buffer: decoded.buffer,
                });
                finalUrl = buildPublicMediaUrls(req, asset.id).publicUrl;
            }
            if (!finalUrl || !isValidHeaderMediaUrl(finalUrl)) {
                res.status(400).json({
                    success: false,
                    error: 'A valid public image/media URL or uploaded image file is required.',
                });
                return;
            }
            const updated = await crmRepository.updateTemplateHeaderMedia(id, companyId, finalUrl);
            if (!updated) {
                res.status(404).json({ success: false, error: 'Template not found' });
                return;
            }
            res.status(200).json({
                success: true,
                message: 'Template header image updated successfully.',
                data: updated,
            });
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to update template header image';
            const isClientErr = /invalid|unsupported|exceeds|empty|required/i.test(msg);
            res.status(isClientErr ? 400 : 500).json({ success: false, error: msg });
        }
    }
    async submitTemplateToMeta(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            const template = await crmRepository.getTemplateById(id, companyId);
            if (!template) {
                res.status(404).json({ success: false, error: 'Template not found' });
                return;
            }
            // Pre-submission validation
            if (!/^[a-z0-9_]+$/.test(template.name)) {
                res.status(400).json({
                    success: false,
                    error: 'Template name must contain only lowercase letters, numbers, and underscores.'
                });
                return;
            }
            if (!template.bodyText.trim()) {
                res.status(400).json({ success: false, error: 'Template body cannot be empty.' });
                return;
            }
            // Check dynamic variables in body: {{1}}, {{2}}...
            const uniqueVars = Array.from(new Set(template.bodyText.match(/\{\{(\d+)\}\}/g) || []));
            const varCount = uniqueVars.length;
            if (varCount > 0) {
                const sampleValues = template.bodyExampleValues || [];
                if (sampleValues.length < varCount || sampleValues.some(v => !v || !String(v).trim())) {
                    res.status(400).json({
                        success: false,
                        error: `Body text has ${varCount} dynamic variable(s). Meta requires a non-empty sample value for each variable (e.g. {{1}} -> John).`
                    });
                    return;
                }
            }
            // Check media header sample requirement
            if (template.headerType && template.headerType !== 'NONE' && template.headerType !== 'TEXT') {
                const hasSample = Array.isArray(template.headerExample) && template.headerExample.length > 0 && Boolean(template.headerExample[0]);
                if (!hasSample) {
                    res.status(400).json({
                        success: false,
                        error: `Meta requires a sample ${template.headerType.toLowerCase()} file for review verification before submitting.`
                    });
                    return;
                }
            }
            // Footer max length check
            if (template.footerText && template.footerText.length > 60) {
                res.status(400).json({ success: false, error: 'Footer text exceeds Meta maximum limit of 60 characters.' });
                return;
            }
            // Check Meta API Credentials
            const config = await metaApiClient.getConfig(companyId);
            if (!config || !config.wabaId || !config.accessToken) {
                res.status(400).json({
                    success: false,
                    error: 'Meta WhatsApp Cloud API credentials missing or incomplete in Settings.'
                });
                return;
            }
            // Submit to Meta Graph API: POST /{WABA_ID}/message_templates
            const submitResult = await metaApiClient.createTemplate({
                name: template.name,
                category: template.category,
                language: template.language,
                headerType: template.headerType,
                headerContent: template.headerContent,
                headerExample: template.headerExample,
                bodyText: template.bodyText,
                bodyExampleValues: template.bodyExampleValues,
                footerText: template.footerText,
                buttons: template.buttons
            }, companyId);
            if (!submitResult.success) {
                // Meta rejected the request
                await crmRepository.updateTemplateStatus(id, {
                    status: 'REJECTED',
                    rejectionReason: submitResult.error || 'Meta rejected template request'
                }, companyId);
                res.status(400).json({
                    success: false,
                    error: submitResult.error || 'Meta template submission failed'
                });
                return;
            }
            // Update local database status with Meta's response
            const updated = await crmRepository.updateTemplateStatus(id, {
                status: submitResult.status || 'PENDING',
                metaTemplateId: submitResult.id,
                rejectionReason: null
            }, companyId);
            res.status(200).json({
                success: true,
                message: 'Template submitted to Meta successfully.',
                data: updated
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Error submitting template to Meta'
            });
        }
    }
    async syncMetaTemplates(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const [metaRes, deletedMap] = await Promise.all([
                metaApiClient.getTemplates(companyId),
                crmRepository.getDeletedTemplatesMap(companyId),
            ]);
            if (!metaRes.success) {
                res.status(400).json({ success: false, error: metaRes.error });
                return;
            }
            const rawMetaTemplates = metaRes.data || [];
            const activeMetaTemplates = [];
            let syncedCount = 0;
            for (const tmpl of rawMetaTemplates) {
                if (isSuppressedMetaTemplate(tmpl, deletedMap)) {
                    continue;
                }
                await crmRepository.upsertMetaTemplate(tmpl, companyId);
                activeMetaTemplates.push(tmpl);
                syncedCount++;
            }
            // Clean up non-localOnly tombstones once Meta itself stops returning those deleted templates
            await crmRepository.pruneObsoleteDeletedTemplates(companyId, rawMetaTemplates.map((tmpl) => ({
                id: tmpl.id,
                name: String(tmpl.name || '').toLowerCase().trim(),
                language: String(tmpl.language || 'en').trim()
            })));
            const prunedCount = await crmRepository.pruneMissingMetaTemplates(companyId, activeMetaTemplates.map((tmpl) => ({
                name: String(tmpl.name || '').toLowerCase().trim(),
                language: String(tmpl.language || 'en').trim()
            })));
            const allTemplates = await crmRepository.getTemplates(companyId);
            const removedNote = prunedCount > 0 ? ` Removed ${prunedCount} deleted template(s).` : '';
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json({
                success: true,
                message: `Successfully synchronized ${syncedCount} template(s) from Meta Cloud API.${removedNote}`,
                data: allTemplates
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Failed to sync templates with Meta'
            });
        }
    }
    async duplicateTemplate(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id);
            const source = await crmRepository.getTemplateById(id, companyId);
            if (!source) {
                res.status(404).json({ success: false, error: 'Source template not found' });
                return;
            }
            const copySuffix = Date.now().toString().slice(-4);
            const newName = `${source.name}_copy_${copySuffix}`.slice(0, 50);
            const duplicated = await crmRepository.saveTemplateDraft({
                name: newName,
                category: source.category,
                language: source.language,
                headerType: source.headerType,
                headerContent: source.headerContent,
                headerExample: source.headerExample,
                bodyText: source.bodyText,
                bodyExampleValues: source.bodyExampleValues,
                footerText: source.footerText,
                buttons: source.buttons,
                status: 'DRAFT'
            }, companyId);
            res.status(201).json({ success: true, data: duplicated });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Failed to duplicate template'
            });
        }
    }
    async deleteTemplate(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const id = String(req.params.id || '').trim();
            const localOnly = String(req.query.localOnly || '').toLowerCase() === 'true';
            if (!id) {
                res.status(400).json({ success: false, error: 'Template ID is required' });
                return;
            }
            const template = await crmRepository.getTemplateById(id, companyId);
            if (!template) {
                res.status(404).json({ success: false, error: 'Template not found' });
                return;
            }
            const isMetaTemplate = Boolean(template.metaTemplateId || (template.status && template.status !== 'DRAFT'));
            let metaDeleted = false;
            let metaAlreadyMissing = false;
            let deletedByName = false;
            // Delete on Meta Cloud API first for synced/submitted templates unless user explicitly chose local-only removal
            if (isMetaTemplate && !localOnly) {
                const metaRes = await metaApiClient.deleteTemplate(template.name, companyId, template.metaTemplateId);
                if (metaRes.success) {
                    metaDeleted = true;
                    deletedByName = Boolean(metaRes.deletedByName);
                }
                else if (metaRes.notFoundOnMeta) {
                    metaAlreadyMissing = true;
                    deletedByName = Boolean(metaRes.deletedByName);
                }
                else {
                    console.warn('[CrmController] Meta template deletion failed:', metaRes);
                    res.status(400).json({
                        success: false,
                        error: `Meta Cloud API could not delete "${template.name}": ${metaRes.error || 'Unknown Meta error'}`,
                        metaError: true,
                        canForceLocalDelete: true
                    });
                    return;
                }
            }
            const deleted = await crmRepository.deleteTemplate(id, companyId, {
                name: template.name,
                language: template.language,
                deleteAllLanguagesByName: deletedByName,
            });
            if (!deleted) {
                res.status(500).json({
                    success: false,
                    error: `Template "${template.name}" could not be removed from the HRMS database. Please refresh and try again.`
                });
                return;
            }
            // Persist tombstone so Meta eventual consistency or subsequent Sync Meta never resurrects deleted templates
            if (isMetaTemplate) {
                await crmRepository.recordDeletedTemplate({
                    companyId,
                    name: template.name,
                    language: template.language,
                    metaTemplateId: template.metaTemplateId,
                    localOnly,
                    allLanguages: deletedByName,
                });
            }
            const message = localOnly
                ? `Template "${template.name}" permanently removed from HRMS.`
                : metaDeleted
                    ? `Template "${template.name}" deleted from Meta Cloud API and HRMS database.`
                    : metaAlreadyMissing
                        ? `Template "${template.name}" was already absent on Meta and has been deleted from HRMS.`
                        : `Template draft "${template.name}" deleted successfully.`;
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).json({
                success: true,
                metaDeleted,
                localOnly,
                deletedByName,
                message
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Failed to delete template'
            });
        }
    }
    async getHealth(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const health = await metaApiClient.checkConnectionHealth(companyId);
            res.status(200).json({ success: true, data: health });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Error checking health' });
        }
    }
    async getAnalytics(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const summary = await crmRepository.getAnalyticsSummary(companyId);
            res.status(200).json({ success: true, data: summary });
        }
        catch (err) {
            res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Failed to fetch analytics' });
        }
    }
    async getContactMarketingRestriction(req, res) {
        try {
            const companyId = req.user?.company_id || 'company-a';
            const contactId = String(req.params.id);
            const restriction = await crmRepository.getRecentMarketingRestriction(contactId, companyId, 24);
            res.status(200).json({ success: true, data: restriction });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err instanceof Error ? err.message : 'Error checking marketing restriction'
            });
        }
    }
}
export const crmController = new CrmController();
//# sourceMappingURL=crmController.js.map