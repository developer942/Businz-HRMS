/**
 * Meta WhatsApp Cloud API Client
 * Adapted from wacrm (https://github.com/ArnasDon/wacrm/src/lib/whatsapp/meta-api.ts)
 * Copyright (c) 2026 Arnas Donauskas - MIT License
 *
 * Reuses existing BUSINZ HRMS Meta Cloud API credentials from company_settings
 */
import { query } from '../../config/database.js';
import { env } from '../../config/env.js';
import { decryptCredential } from '../../utils/crypto.js';
import { crmRepository } from '../../repositories/crmRepository.js';
const PUBLIC_MEDIA_ASSET_REGEX = /\/api(?:\/v1)?\/crm\/public-media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
export function extractPublicMediaAssetId(url) {
    const clean = String(url || '').trim();
    if (!clean)
        return null;
    const match = clean.match(PUBLIC_MEDIA_ASSET_REGEX);
    return match?.[1] || null;
}
const META_MEDIA_ID_REGEX = /^[A-Za-z0-9._-]{4,128}$/;
const ALLOWED_META_MEDIA_HOST_SUFFIXES = [
    '.fbsbx.com',
    '.fbcdn.net',
    '.facebook.com',
    '.whatsapp.net',
    '.whatsapp.com',
];
const MAX_MEDIA_DOWNLOAD_BYTES = 25 * 1024 * 1024; // 25 MB safety cap
const MEDIA_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MEDIA_CACHE_MAX_ITEMS = 60;
const MEDIA_CACHE_MAX_BYTES = 40 * 1024 * 1024; // 40 MB bounded in-memory LRU
export class MetaApiClient {
    baseUrl = 'https://graph.facebook.com/v21.0';
    mediaCache = new Map();
    mediaCacheBytes = 0;
    /**
     * Fetches credentials from company_settings or environment variables
     */
    async getConfig(companyId = 'company-a') {
        if (env.DISABLE_OUTBOUND_MESSAGES || process.env.DISABLE_OUTBOUND_MESSAGES === 'true') {
            return null;
        }
        try {
            const res = await query(`SELECT setting_val FROM public.company_settings 
         WHERE setting_key = $1 LIMIT 1`, [`whatsapp_integration_${companyId}`]);
            if (res.rows.length > 0 && res.rows[0].setting_val) {
                let val = res.rows[0].setting_val;
                if (typeof val === 'string') {
                    try {
                        val = JSON.parse(val);
                    }
                    catch { }
                }
                if (val.phoneNumberId && val.accessToken) {
                    return {
                        phoneNumberId: String(val.phoneNumberId).trim(),
                        wabaId: String(val.wabaId || '').trim(),
                        accessToken: decryptCredential(String(val.accessToken).trim()),
                        webhookSecret: decryptCredential(String(val.webhookSecret || '').trim())
                    };
                }
            }
        }
        catch (err) {
            console.warn('[MetaApiClient] Error fetching config from DB:', err);
        }
        // Fallback to environment variables
        if (process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_ACCESS_TOKEN) {
            return {
                phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID.trim(),
                wabaId: (process.env.WHATSAPP_WABA_ID || '').trim(),
                accessToken: process.env.WHATSAPP_ACCESS_TOKEN.trim(),
                webhookSecret: (process.env.WHATSAPP_WEBHOOK_SECRET || '').trim()
            };
        }
        return null;
    }
    /**
     * Normalizes phone number to E.164 digits (e.g., 10-digit Indian number 9087153885 -> 919087153885)
     */
    normalizeRecipientPhone(to) {
        let digits = String(to || '').replace(/\D/g, '');
        if (digits.length === 11 && digits.startsWith('0')) {
            digits = digits.slice(1);
        }
        if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
            digits = `91${digits}`;
        }
        return digits;
    }
    /**
     * Sends an outbound text message
     */
    async sendTextMessage(to, text, companyId = 'company-a') {
        const config = await this.getConfig(companyId);
        if (!config) {
            return { success: false, error: 'WhatsApp Meta credentials not configured' };
        }
        const cleanTo = this.normalizeRecipientPhone(to);
        const url = `${this.baseUrl}/${config.phoneNumberId}/messages`;
        const targetWabaId = config.wabaId || undefined;
        try {
            const res = await fetch(url, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${config.accessToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    messaging_product: 'whatsapp',
                    ...(targetWabaId ? { messaging_account_id: targetWabaId } : {}),
                    recipient_type: 'individual',
                    to: cleanTo,
                    type: 'text',
                    text: { body: text }
                })
            });
            const data = await res.json();
            if (!res.ok) {
                const errCode = data?.error?.code;
                const errMsg = data?.error?.error_data?.details ||
                    data?.error?.error_user_msg ||
                    data?.error?.message ||
                    `Meta API Error (${res.status})`;
                return {
                    success: false,
                    error: errCode ? `[Meta #${errCode}] ${errMsg}` : errMsg,
                    errorCode: errCode
                };
            }
            const wamid = data?.messages?.[0]?.id;
            return { success: true, wamid };
        }
        catch (err) {
            return {
                success: false,
                error: err instanceof Error ? err.message : 'Network failure calling Meta API'
            };
        }
    }
    /**
     * Sends an outbound template message
     */
    async sendTemplateMessage(to, templateName, language = 'en', components = [], companyId = 'company-a', messagingAccountId) {
        const config = await this.getConfig(companyId);
        if (!config) {
            return { success: false, error: 'WhatsApp Meta credentials not configured' };
        }
        const cleanTo = this.normalizeRecipientPhone(to);
        const url = `${this.baseUrl}/${config.phoneNumberId}/messages`;
        const targetWabaId = messagingAccountId || config.wabaId || undefined;
        try {
            const res = await fetch(url, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${config.accessToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    messaging_product: 'whatsapp',
                    ...(targetWabaId ? { messaging_account_id: targetWabaId } : {}),
                    recipient_type: 'individual',
                    to: cleanTo,
                    type: 'template',
                    template: {
                        name: templateName,
                        language: { code: language },
                        ...(components && components.length > 0 ? { components } : {})
                    }
                })
            });
            const data = await res.json();
            if (!res.ok) {
                const errCode = data?.error?.code;
                const errMsg = data?.error?.error_data?.details ||
                    data?.error?.error_user_msg ||
                    data?.error?.message ||
                    `Meta API Template Error (${res.status})`;
                return {
                    success: false,
                    error: errCode ? `[Meta #${errCode}] ${errMsg}` : errMsg
                };
            }
            const wamid = data?.messages?.[0]?.id;
            return { success: true, wamid };
        }
        catch (err) {
            return {
                success: false,
                error: err instanceof Error ? err.message : 'Network failure calling Meta API'
            };
        }
    }
    /**
     * Uploads a media file (Image, Video, Document) to Meta's Resumable Upload API
     * to obtain a valid `header_handle` (h) for message template creation.
     *
     * Official Meta Resumable Upload Protocol:
     * 1. POST /app/uploads?file_length={len}&file_type={mime} -> { id: "upload:..." }
     * 2. POST /{upload_session_id} with binary buffer -> { h: "4::..." }
     */
    async uploadMediaHandle(mediaSource, mimeType = 'image/png', companyId = 'company-a') {
        const config = await this.getConfig(companyId);
        if (!config || !config.accessToken) {
            return { success: false, error: 'Meta WhatsApp Access Token not configured.' };
        }
        try {
            let fileBuffer;
            let detectedMime = mimeType;
            if (Buffer.isBuffer(mediaSource)) {
                fileBuffer = mediaSource;
            }
            else if (typeof mediaSource === 'string') {
                const trimmed = mediaSource.trim();
                // If it's already a valid Meta handle format (e.g. "4::..."), reuse directly
                if (trimmed.startsWith('4::') || (trimmed.startsWith('upload:') && !trimmed.startsWith('data:'))) {
                    return { success: true, handle: trimmed };
                }
                // If it points to a locally persisted CRM public-media asset, load bytes straight from PostgreSQL
                const localAssetId = extractPublicMediaAssetId(trimmed);
                if (localAssetId) {
                    const asset = await crmRepository.getMediaAssetById(localAssetId);
                    if (!asset || !asset.buffer || asset.buffer.length === 0) {
                        return { success: false, error: 'Uploaded header media file could not be found in storage.' };
                    }
                    detectedMime = asset.mimeType || mimeType;
                    fileBuffer = asset.buffer;
                }
                else if (trimmed.startsWith('data:')) {
                    // Data URL format: data:<mime>;base64,<data>
                    const match = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
                    if (!match) {
                        return { success: false, error: 'Invalid data URL format for header media.' };
                    }
                    detectedMime = match[1];
                    fileBuffer = Buffer.from(match[2], 'base64');
                }
                else if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
                    // Public URL: fetch binary content
                    const fetchRes = await fetch(trimmed);
                    if (!fetchRes.ok) {
                        return { success: false, error: `Failed to fetch media from URL (${fetchRes.status}): ${trimmed}` };
                    }
                    detectedMime = fetchRes.headers.get('content-type') || mimeType;
                    const arrayBuf = await fetchRes.arrayBuffer();
                    fileBuffer = Buffer.from(arrayBuf);
                }
                else {
                    // Assume raw base64 string
                    fileBuffer = Buffer.from(trimmed, 'base64');
                }
            }
            else {
                return { success: false, error: 'Unsupported media source format.' };
            }
            if (!fileBuffer || fileBuffer.length === 0) {
                return { success: false, error: 'Media file is empty (0 bytes).' };
            }
            // Step 1: Initiate upload session
            const initUrl = `${this.baseUrl}/app/uploads?file_length=${fileBuffer.length}&file_type=${encodeURIComponent(detectedMime)}`;
            const initRes = await fetch(initUrl, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${config.accessToken}`
                }
            });
            const initData = await initRes.json();
            if (!initRes.ok || !initData?.id) {
                const errMsg = initData?.error?.error_user_msg || initData?.error?.message || `Initiate upload session failed (HTTP ${initRes.status})`;
                return { success: false, error: `Meta Media Upload Error: ${errMsg}` };
            }
            const uploadSessionId = initData.id;
            // Step 2: Upload binary data chunk
            const uploadUrl = `${this.baseUrl}/${uploadSessionId}`;
            const uploadRes = await fetch(uploadUrl, {
                method: 'POST',
                headers: {
                    'Authorization': `OAuth ${config.accessToken}`,
                    'file_offset': '0',
                    'Content-Type': 'application/octet-stream'
                },
                body: new Uint8Array(fileBuffer)
            });
            const uploadData = await uploadRes.json();
            if (!uploadRes.ok || !uploadData?.h) {
                const errMsg = uploadData?.error?.error_user_msg || uploadData?.error?.message || `Upload binary chunk failed (HTTP ${uploadRes.status})`;
                return { success: false, error: `Meta Media Handle Error: ${errMsg}` };
            }
            return { success: true, handle: String(uploadData.h) };
        }
        catch (err) {
            return {
                success: false,
                error: `Meta Media Upload Exception: ${err.message || 'Unknown network error'}`
            };
        }
    }
    /**
     * Uploads a media binary directly to Meta Cloud API Media endpoint (`POST /{phoneNumberId}/media`)
     * and returns a Meta Media ID suitable for template message header `image: { id }` delivery.
     */
    async uploadMediaBuffer(buffer, mimeType = 'image/png', filename = 'header-image.png', companyId = 'company-a') {
        const config = await this.getConfig(companyId);
        if (!config || !config.phoneNumberId || !config.accessToken) {
            return { success: false, error: 'WhatsApp Meta credentials not configured.' };
        }
        if (!buffer || buffer.length === 0) {
            return { success: false, error: 'Media binary is empty.' };
        }
        try {
            const cleanMime = String(mimeType || 'image/png').split(';')[0].trim().toLowerCase();
            const normalizedMime = cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime;
            const form = new FormData();
            form.append('messaging_product', 'whatsapp');
            form.append('type', normalizedMime);
            form.append('file', new Blob([new Uint8Array(buffer)], { type: normalizedMime }), filename || 'header-image.png');
            const url = `${this.baseUrl}/${config.phoneNumberId}/media`;
            const res = await fetch(url, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${config.accessToken}`,
                },
                body: form,
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data?.id) {
                const errMsg = data?.error?.error_user_msg ||
                    data?.error?.message ||
                    `Meta Media Upload failed (HTTP ${res.status})`;
                return { success: false, error: errMsg };
            }
            return { success: true, mediaId: String(data.id) };
        }
        catch (err) {
            return {
                success: false,
                error: err instanceof Error ? err.message : 'Network error uploading media to Meta',
            };
        }
    }
    /**
     * Builds official Meta components array from structured template fields
     */
    async buildMetaComponents(template, companyId = 'company-a') {
        const components = [];
        // 1. Header
        if (template.headerType && template.headerType !== 'NONE') {
            if (template.headerType === 'TEXT') {
                const headerComp = {
                    type: 'HEADER',
                    format: 'TEXT',
                    text: template.headerContent || ''
                };
                if (template.headerExample && template.headerExample.length > 0) {
                    headerComp.example = { header_text: template.headerExample };
                }
                components.push(headerComp);
            }
            else {
                const format = template.headerType;
                const headerComp = {
                    type: 'HEADER',
                    format
                };
                if (template.headerExample && template.headerExample.length > 0) {
                    const rawItem = template.headerExample[0];
                    if (rawItem) {
                        let defaultMime = 'image/png';
                        if (format === 'VIDEO')
                            defaultMime = 'video/mp4';
                        if (format === 'DOCUMENT')
                            defaultMime = 'application/pdf';
                        const uploadRes = await this.uploadMediaHandle(rawItem, defaultMime, companyId);
                        if (!uploadRes.success || !uploadRes.handle) {
                            throw new Error(uploadRes.error || `Failed to generate official Meta header handle for ${format.toLowerCase()}.`);
                        }
                        headerComp.example = { header_handle: [uploadRes.handle] };
                    }
                }
                components.push(headerComp);
            }
        }
        // 2. Body
        const cleanBody = (template.bodyText || '').trim();
        const bodyComp = {
            type: 'BODY',
            text: cleanBody
        };
        if (template.bodyExampleValues && template.bodyExampleValues.length > 0) {
            bodyComp.example = { body_text: [template.bodyExampleValues] };
        }
        components.push(bodyComp);
        // 3. Footer
        if (template.footerText && template.footerText.trim()) {
            components.push({
                type: 'FOOTER',
                text: template.footerText.trim().slice(0, 60)
            });
        }
        // 4. Buttons
        if (template.buttons && template.buttons.length > 0) {
            const btns = template.buttons.slice(0, 3).map((b) => {
                if (b.type === 'QUICK_REPLY') {
                    return { type: 'QUICK_REPLY', text: (b.text || 'Quick Reply').slice(0, 25) };
                }
                else if (b.type === 'URL') {
                    const btn = {
                        type: 'URL',
                        text: (b.text || 'Visit Website').slice(0, 25),
                        url: (b.url || '').trim()
                    };
                    if (b.example)
                        btn.example = [b.example];
                    return btn;
                }
                else if (b.type === 'PHONE_NUMBER') {
                    const rawPhone = b.phoneNumber || b.phone_number || '';
                    const digits = rawPhone.replace(/\D/g, '');
                    const e164 = digits.startsWith('91') && digits.length === 12
                        ? `+${digits}`
                        : digits.length === 10
                            ? `+91${digits}`
                            : digits.startsWith('+') ? digits : `+${digits}`;
                    return {
                        type: 'PHONE_NUMBER',
                        text: (b.text || 'Call Support').slice(0, 25),
                        phone_number: e164
                    };
                }
                return b;
            });
            components.push({
                type: 'BUTTONS',
                buttons: btns
            });
        }
        return components;
    }
    /**
     * Submits a new message template to Meta Graph API
     * POST /{WABA_ID}/message_templates
     */
    async createTemplate(template, companyId = 'company-a') {
        const config = await this.getConfig(companyId);
        if (!config || !config.wabaId) {
            return { success: false, error: 'WhatsApp WABA ID not configured. Configure in Settings -> WhatsApp.' };
        }
        if (!config.accessToken) {
            return { success: false, error: 'Meta WhatsApp Access Token not configured.' };
        }
        try {
            const components = template.components && template.components.length > 0
                ? template.components
                : await this.buildMetaComponents(template, companyId);
            const payload = {
                name: template.name.toLowerCase().trim(),
                category: template.category.toUpperCase(),
                language: template.language,
                components
            };
            const url = `${this.baseUrl}/${config.wabaId}/message_templates`;
            const res = await fetch(url, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${config.accessToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (!res.ok) {
                const errObj = data?.error || {};
                const errCode = errObj.code;
                const errSubcode = errObj.error_subcode;
                const errUserTitle = errObj.error_user_title;
                const errUserMsg = errObj.error_user_msg;
                const errMsg = errObj.message || `Meta API Error (${res.status})`;
                const details = [
                    errUserTitle ? `${errUserTitle}: ` : '',
                    errUserMsg || errMsg,
                    errCode ? ` (Meta Error #${errCode}${errSubcode ? ` / Subcode #${errSubcode}` : ''})` : ''
                ].filter(Boolean).join('');
                return {
                    success: false,
                    error: details || `Meta API Error (${res.status})`
                };
            }
            return {
                success: true,
                id: String(data.id || ''),
                status: data.status || 'PENDING',
                category: data.category
            };
        }
        catch (err) {
            return {
                success: false,
                error: err instanceof Error ? err.message : 'Network error submitting template to Meta'
            };
        }
    }
    /**
     * Deletes a template on Meta Cloud API
     * DELETE /{WABA_ID}/message_templates?hsm_id={meta_template_id}&name={template_name}
     * Falls back to ?name={template_name} if hsm_id is absent or rejected by Meta.
     */
    async deleteTemplate(templateName, companyId = 'company-a', metaTemplateId) {
        const config = await this.getConfig(companyId);
        if (!config || !config.wabaId) {
            return { success: false, error: 'WhatsApp WABA ID not configured in Settings -> Integrations.' };
        }
        if (!config.accessToken) {
            return { success: false, error: 'Meta WhatsApp Access Token not configured in Settings -> Integrations.' };
        }
        const cleanName = String(templateName || '').trim();
        const cleanHsmId = metaTemplateId ? String(metaTemplateId).trim() : '';
        const executeDelete = async (includeHsmId) => {
            const qs = new URLSearchParams({ name: cleanName });
            if (includeHsmId && cleanHsmId) {
                qs.set('hsm_id', cleanHsmId);
            }
            const url = `${this.baseUrl}/${config.wabaId}/message_templates?${qs.toString()}`;
            const res = await fetch(url, {
                method: 'DELETE',
                headers: {
                    'Authorization': `Bearer ${config.accessToken}`
                }
            });
            let data = {};
            try {
                data = await res.json();
            }
            catch {
                data = {};
            }
            return { res, data };
        };
        try {
            let usedNameOnly = !cleanHsmId;
            let { res, data } = await executeDelete(Boolean(cleanHsmId));
            // If deleting with a stored hsm_id fails for any non-auth reason (stale hsm_id,
            // parameter error, or template ID mismatch), retry once by template name alone
            // so Meta actually deletes the template cleanly.
            const isAuthFailure = res.status === 401 || data?.error?.code === 190;
            if (!res.ok && cleanHsmId && !isAuthFailure) {
                usedNameOnly = true;
                ({ res, data } = await executeDelete(false));
            }
            if (!res.ok) {
                const errObj = data?.error || {};
                const errCode = typeof errObj.code === 'number' ? errObj.code : undefined;
                const errSubcode = typeof errObj.error_subcode === 'number' ? errObj.error_subcode : undefined;
                const errUserTitle = errObj.error_user_title;
                const errUserMsg = errObj.error_user_msg;
                const rawMsg = errObj.message || `Failed to delete template (${res.status})`;
                const notFoundOnMeta = res.status === 404 ||
                    errSubcode === 2593002 ||
                    /not found|does not exist|no message template/i.test(`${rawMsg} ${errUserMsg || ''}`);
                const details = [
                    errUserTitle ? `${errUserTitle}: ` : '',
                    errUserMsg || rawMsg,
                    errCode ? ` (Meta Error #${errCode}${errSubcode ? ` / Subcode #${errSubcode}` : ''})` : ''
                ].filter(Boolean).join('');
                return {
                    success: false,
                    notFoundOnMeta,
                    deletedByName: usedNameOnly,
                    error: details || `Failed to delete template (${res.status})`,
                    errorCode: errCode,
                    errorSubcode: errSubcode
                };
            }
            return { success: true, deletedByName: usedNameOnly };
        }
        catch (err) {
            return {
                success: false,
                error: err instanceof Error ? err.message : 'Network error deleting template from Meta'
            };
        }
    }
    /**
     * Fetches official message templates registered on Meta WABA
     * Paginates across pages and excludes DELETED / PENDING_DELETION templates.
     */
    async getTemplates(companyId = 'company-a') {
        const config = await this.getConfig(companyId);
        if (!config || !config.wabaId) {
            return { success: false, error: 'WhatsApp WABA ID not configured' };
        }
        let nextUrl = `${this.baseUrl}/${config.wabaId}/message_templates?fields=id,name,status,category,language,components,quality_score,rejected_reason&limit=100`;
        const collected = [];
        try {
            for (let page = 0; page < 10 && nextUrl; page++) {
                const res = await fetch(nextUrl, {
                    method: 'GET',
                    headers: {
                        'Authorization': `Bearer ${config.accessToken}`
                    }
                });
                const data = await res.json();
                if (!res.ok) {
                    return { success: false, error: data?.error?.message || 'Failed to fetch templates' };
                }
                const rows = Array.isArray(data?.data) ? data.data : [];
                for (const row of rows) {
                    const normStatus = String(row?.status || '').toUpperCase();
                    if (normStatus === 'DELETED' || normStatus === 'PENDING_DELETION') {
                        continue;
                    }
                    collected.push(row);
                }
                const candidateNext = typeof data?.paging?.next === 'string' ? data.paging.next : null;
                nextUrl = candidateNext && candidateNext.startsWith('https://graph.facebook.com/') ? candidateNext : null;
            }
            return { success: true, data: collected };
        }
        catch (err) {
            return { success: false, error: err instanceof Error ? err.message : 'Failed to fetch templates' };
        }
    }
    /**
     * Validates that a Meta-supplied media download URL is strictly HTTPS on an official Meta/WhatsApp host.
     */
    isAllowedMetaMediaUrl(rawUrl) {
        try {
            const parsed = new URL(rawUrl);
            if (parsed.protocol !== 'https:')
                return false;
            const host = parsed.hostname.toLowerCase();
            return ALLOWED_META_MEDIA_HOST_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix));
        }
        catch {
            return false;
        }
    }
    getCachedMedia(cacheKey) {
        const entry = this.mediaCache.get(cacheKey);
        if (!entry)
            return null;
        if (entry.expiresAt <= Date.now()) {
            this.mediaCache.delete(cacheKey);
            this.mediaCacheBytes = Math.max(0, this.mediaCacheBytes - entry.fileSize);
            return null;
        }
        // Refresh LRU order
        this.mediaCache.delete(cacheKey);
        this.mediaCache.set(cacheKey, entry);
        return entry;
    }
    setCachedMedia(cacheKey, entry) {
        if (entry.fileSize > MEDIA_CACHE_MAX_BYTES / 2)
            return;
        const existing = this.mediaCache.get(cacheKey);
        if (existing) {
            this.mediaCache.delete(cacheKey);
            this.mediaCacheBytes = Math.max(0, this.mediaCacheBytes - existing.fileSize);
        }
        while (this.mediaCache.size >= MEDIA_CACHE_MAX_ITEMS ||
            this.mediaCacheBytes + entry.fileSize > MEDIA_CACHE_MAX_BYTES) {
            const oldestKey = this.mediaCache.keys().next().value;
            if (!oldestKey)
                break;
            const oldest = this.mediaCache.get(oldestKey);
            this.mediaCache.delete(oldestKey);
            if (oldest) {
                this.mediaCacheBytes = Math.max(0, this.mediaCacheBytes - oldest.fileSize);
            }
        }
        this.mediaCache.set(cacheKey, entry);
        this.mediaCacheBytes += entry.fileSize;
    }
    clearMediaCache() {
        this.mediaCache.clear();
        this.mediaCacheBytes = 0;
    }
    /**
     * Resolves a WhatsApp Cloud API Media ID into its binary content via Meta Graph API.
     * Protocol:
     * 1. GET /{mediaId} with Bearer token -> { url, mime_type, sha256, file_size }
     * 2. GET {url} with Bearer token + User-Agent -> raw binary buffer
     */
    async downloadMediaById(mediaId, companyId = 'company-a') {
        const cleanId = String(mediaId || '').trim();
        if (!META_MEDIA_ID_REGEX.test(cleanId)) {
            return { success: false, statusCode: 400, error: 'Invalid WhatsApp media ID format.' };
        }
        const cacheKey = `${companyId}:${cleanId}`;
        const cached = this.getCachedMedia(cacheKey);
        if (cached) {
            return {
                success: true,
                buffer: cached.buffer,
                mimeType: cached.mimeType,
                fileSize: cached.fileSize,
                sha256: cached.sha256,
                statusCode: 200,
            };
        }
        const config = await this.getConfig(companyId);
        if (!config || !config.accessToken) {
            return {
                success: false,
                statusCode: 503,
                error: 'WhatsApp Meta credentials are not configured.',
            };
        }
        // Step 1: Resolve temporary download URL & metadata from Meta Graph API
        const metaController = new AbortController();
        const metaTimer = setTimeout(() => metaController.abort(), 15_000);
        let mediaInfo;
        try {
            const metaRes = await fetch(`${this.baseUrl}/${encodeURIComponent(cleanId)}`, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${config.accessToken}`,
                },
                signal: metaController.signal,
            });
            mediaInfo = await metaRes.json().catch(() => ({}));
            if (!metaRes.ok || !mediaInfo?.url) {
                const errMsg = mediaInfo?.error?.error_user_msg ||
                    mediaInfo?.error?.message ||
                    `Meta media lookup failed (HTTP ${metaRes.status})`;
                const isNotFound = metaRes.status === 404 ||
                    metaRes.status === 400 ||
                    /expired|not found|does not exist|unsupported get request/i.test(errMsg);
                return {
                    success: false,
                    statusCode: isNotFound ? 404 : 502,
                    error: isNotFound
                        ? 'This WhatsApp media file is no longer available or has expired on Meta servers.'
                        : errMsg,
                };
            }
        }
        catch (err) {
            return {
                success: false,
                statusCode: 504,
                error: err instanceof Error ? err.message : 'Timed out resolving WhatsApp media URL.',
            };
        }
        finally {
            clearTimeout(metaTimer);
        }
        const downloadUrl = String(mediaInfo.url).trim();
        if (!this.isAllowedMetaMediaUrl(downloadUrl)) {
            return {
                success: false,
                statusCode: 502,
                error: 'Blocked unexpected non-Meta media download host.',
            };
        }
        // Step 2: Download binary payload from Meta CDN using Bearer token + User-Agent
        const binController = new AbortController();
        const binTimer = setTimeout(() => binController.abort(), 30_000);
        try {
            const binRes = await fetch(downloadUrl, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${config.accessToken}`,
                    'User-Agent': 'Businz-HRMS-WhatsApp-CRM/1.0',
                },
                signal: binController.signal,
            });
            if (!binRes.ok) {
                return {
                    success: false,
                    statusCode: binRes.status === 404 ? 404 : 502,
                    error: `Failed to download WhatsApp media binary (HTTP ${binRes.status}).`,
                };
            }
            const contentLength = Number(binRes.headers.get('content-length') || '0');
            if (Number.isFinite(contentLength) && contentLength > MAX_MEDIA_DOWNLOAD_BYTES) {
                return {
                    success: false,
                    statusCode: 413,
                    error: 'WhatsApp media file exceeds the maximum supported size (25 MB).',
                };
            }
            const arrayBuf = await binRes.arrayBuffer();
            const buffer = Buffer.from(arrayBuf);
            if (buffer.length === 0) {
                return {
                    success: false,
                    statusCode: 502,
                    error: 'Meta returned an empty media payload.',
                };
            }
            if (buffer.length > MAX_MEDIA_DOWNLOAD_BYTES) {
                return {
                    success: false,
                    statusCode: 413,
                    error: 'WhatsApp media file exceeds the maximum supported size (25 MB).',
                };
            }
            const rawMime = String(mediaInfo.mime_type || binRes.headers.get('content-type') || 'application/octet-stream')
                .split(';')[0]
                .trim()
                .toLowerCase();
            const entry = {
                buffer,
                mimeType: rawMime || 'application/octet-stream',
                fileSize: buffer.length,
                sha256: mediaInfo.sha256 ? String(mediaInfo.sha256) : undefined,
                expiresAt: Date.now() + MEDIA_CACHE_TTL_MS,
            };
            this.setCachedMedia(cacheKey, entry);
            return {
                success: true,
                buffer: entry.buffer,
                mimeType: entry.mimeType,
                fileSize: entry.fileSize,
                sha256: entry.sha256,
                statusCode: 200,
            };
        }
        catch (err) {
            return {
                success: false,
                statusCode: 504,
                error: err instanceof Error ? err.message : 'Network error downloading WhatsApp media.',
            };
        }
        finally {
            clearTimeout(binTimer);
        }
    }
    /**
     * Health and connectivity check with Meta Graph API
     */
    async checkConnectionHealth(companyId = 'company-a') {
        const config = await this.getConfig(companyId);
        if (!config) {
            return { connected: false, error: 'No WhatsApp credentials found' };
        }
        const url = `${this.baseUrl}/${config.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,code_verification_status`;
        try {
            const res = await fetch(url, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${config.accessToken}`
                }
            });
            const data = await res.json();
            if (!res.ok) {
                return { connected: false, error: data?.error?.message || 'Meta API Handshake Failed' };
            }
            return {
                connected: true,
                displayPhoneNumber: data.display_phone_number,
                qualityRating: data.quality_rating,
                verifiedName: data.verified_name,
                messagingLimitTier: data.messaging_limit_tier,
                codeVerificationStatus: data.code_verification_status
            };
        }
        catch (err) {
            return { connected: false, error: err instanceof Error ? err.message : 'Network error' };
        }
    }
}
export const metaApiClient = new MetaApiClient();
//# sourceMappingURL=metaApiClient.js.map