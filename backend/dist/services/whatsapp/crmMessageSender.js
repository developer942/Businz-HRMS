/**
 * CRM Message Sender Service
 * Enforces Consent, Persists Messages, and Dispatches via Meta Cloud API
 * Portions adapted from wacrm (https://github.com/ArnasDon/wacrm)
 * Copyright (c) 2026 Arnas Donauskas - MIT License
 */
import { crmRepository } from '../../repositories/crmRepository.js';
import { metaApiClient, extractPublicMediaAssetId } from './metaApiClient.js';
const DEFAULT_PUBLIC_BANNER_URL = 'https://hrms.businz.com/vrm-banner.png';
const DEFAULT_PUBLIC_DOCUMENT_URL = 'https://hrms.businz.com/VRM_Product_Catalogue.pdf';
/**
 * Meta WhatsApp CDN sample URLs (scontent.whatsapp.net / fbcdn.net / lookaside.fbsbx.com)
 * return HTTP 403 Forbidden when passed back to Meta Cloud API as a template media link
 * (Meta error 131053). Always reject them in favor of a stable public URL or uploaded media asset.
 */
export function isForbiddenMetaCdnUrl(url) {
    const clean = String(url || '').trim();
    if (!clean)
        return true;
    if (extractPublicMediaAssetId(clean))
        return false;
    if (/^data:(?:image|video|application\/pdf)/i.test(clean))
        return false;
    if (!/^https?:\/\//i.test(clean))
        return true;
    const lower = clean.toLowerCase();
    return (lower.includes('scontent.whatsapp.net') ||
        lower.includes('scontent.') ||
        lower.includes('fbcdn.net') ||
        lower.includes('lookaside.fbsbx.com') ||
        lower.includes('brand-logo.png'));
}
export function resolveSafeTemplateHeaderUrl(params) {
    const type = String(params.templateHeaderType || 'NONE').toUpperCase();
    const candidates = [
        params.requestedUrl,
        params.templateHeaderContent,
        Array.isArray(params.templateHeaderExample) ? params.templateHeaderExample[0] : null,
    ];
    for (const candidate of candidates) {
        if (candidate && !isForbiddenMetaCdnUrl(candidate)) {
            return String(candidate).trim();
        }
    }
    if (type === 'IMAGE')
        return DEFAULT_PUBLIC_BANNER_URL;
    if (type === 'DOCUMENT')
        return DEFAULT_PUBLIC_DOCUMENT_URL;
    return null;
}
export class CrmMessageSender {
    /**
     * Send a direct agent message in a conversation thread
     */
    async sendDirectMessage(params) {
        const { conversationId, text, agentEmployeeId, companyId = 'company-a' } = params;
        const conv = await crmRepository.getConversationById(conversationId, companyId);
        if (!conv) {
            throw new Error(`Conversation ${conversationId} not found`);
        }
        const contact = conv.contact || await crmRepository.getContactById(conv.contactId, companyId);
        if (!contact) {
            throw new Error(`Contact for conversation ${conversationId} not found`);
        }
        // Call Meta Graph API
        const metaRes = await metaApiClient.sendTextMessage(contact.phone, text, companyId);
        const status = metaRes.success ? 'sent' : 'failed';
        const failureReason = metaRes.error || null;
        const wamid = metaRes.wamid || null;
        // Log message to database
        return await crmRepository.insertMessage({
            conversationId,
            companyId,
            senderType: 'agent',
            senderId: agentEmployeeId || 'AGENT-DEFAULT',
            contentType: 'text',
            contentText: text,
            wamid: wamid || undefined,
            status,
            failureReason: failureReason || undefined
        });
    }
    /**
     * Send a WhatsApp template message with strict Consent Verification
     */
    async sendTemplateMessage(params) {
        const { contactId, templateName, language = 'en', components = [], category = 'UTILITY', headerUrl, headerType, bodyParameters, agentEmployeeId, companyId = 'company-a', broadcastId, allowRestrictedOverride = false } = params;
        const contact = await crmRepository.getContactById(contactId, companyId);
        if (!contact) {
            throw new Error(`Contact ${contactId} not found`);
        }
        // Ensure conversation exists
        const conv = await crmRepository.getOrCreateConversation(contact.id, companyId);
        // Resolve template metadata (exact language code e.g. en, header image, and buttons) from database
        let effectiveLanguage = language || 'en';
        let effectiveCategory = (category || 'UTILITY').toUpperCase();
        let renderedBodyText = `[Template: ${templateName}]`;
        let templateButtons = [];
        let templateHeaderType = headerType || 'NONE';
        let finalHeaderUrl = headerUrl || null;
        let finalComponents = Array.isArray(components) ? [...components] : [];
        try {
            const templates = await crmRepository.getTemplates(companyId, { search: templateName });
            const matchedTmpl = templates.find(t => t.name.toLowerCase() === templateName.toLowerCase().trim());
            if (matchedTmpl) {
                if (matchedTmpl.category) {
                    effectiveCategory = matchedTmpl.category.toUpperCase();
                }
                if (matchedTmpl.language) {
                    effectiveLanguage = matchedTmpl.language;
                }
                if (matchedTmpl.headerType) {
                    templateHeaderType = matchedTmpl.headerType;
                }
                if (Array.isArray(matchedTmpl.buttons) && matchedTmpl.buttons.length > 0) {
                    templateButtons = matchedTmpl.buttons;
                }
                // Determine safe public header URL (never forward Meta CDN scontent URLs -> 403 Forbidden)
                if (['IMAGE', 'DOCUMENT', 'VIDEO'].includes(templateHeaderType)) {
                    finalHeaderUrl = resolveSafeTemplateHeaderUrl({
                        requestedUrl: headerUrl,
                        templateHeaderType,
                        templateHeaderContent: matchedTmpl.headerContent,
                        templateHeaderExample: matchedTmpl.headerExample,
                    });
                }
                // If header is a locally uploaded asset (/api/v1/crm/public-media/<id>) or base64 data URL,
                // upload the binary directly to Meta Cloud API (POST /{phoneNumberId}/media) so Meta delivers
                // the exact custom image reliably without external crawler failures (Error 131053).
                let metaUploadedHeaderMediaId = null;
                let uploadedHeaderFilename = null;
                if (['IMAGE', 'DOCUMENT', 'VIDEO'].includes(templateHeaderType) && finalHeaderUrl) {
                    let assetBuffer = null;
                    let assetMime = templateHeaderType === 'VIDEO' ? 'video/mp4' : templateHeaderType === 'DOCUMENT' ? 'application/pdf' : 'image/png';
                    let assetFilename = templateHeaderType === 'DOCUMENT' ? 'Document.pdf' : templateHeaderType === 'VIDEO' ? 'header-video.mp4' : 'header-image.png';
                    const localAssetId = extractPublicMediaAssetId(finalHeaderUrl);
                    if (localAssetId) {
                        const asset = await crmRepository.getMediaAssetById(localAssetId);
                        if (asset) {
                            assetBuffer = asset.buffer;
                            assetMime = asset.mimeType || assetMime;
                            assetFilename = asset.filename || assetFilename;
                        }
                    }
                    else if (finalHeaderUrl.startsWith('data:')) {
                        const match = finalHeaderUrl.match(/^data:([^;]+);base64,(.+)$/s);
                        if (match) {
                            assetMime = match[1].split(';')[0].trim().toLowerCase();
                            assetBuffer = Buffer.from(match[2], 'base64');
                            const saved = await crmRepository.saveMediaAsset({
                                companyId,
                                filename: assetFilename,
                                mimeType: assetMime,
                                buffer: assetBuffer,
                            });
                            finalHeaderUrl = `/api/v1/crm/public-media/${saved.id}`;
                        }
                    }
                    if (assetBuffer && assetBuffer.length > 0) {
                        uploadedHeaderFilename = assetFilename;
                        const uploadRes = await metaApiClient.uploadMediaBuffer(assetBuffer, assetMime, assetFilename, companyId);
                        if (uploadRes.success && uploadRes.mediaId) {
                            metaUploadedHeaderMediaId = uploadRes.mediaId;
                        }
                        else {
                            console.warn('[CrmMessageSender] Meta media upload fallback to link:', uploadRes.error);
                        }
                    }
                }
                const buildMediaParamObject = (mediaKey) => {
                    if (metaUploadedHeaderMediaId) {
                        return mediaKey === 'document'
                            ? { id: metaUploadedHeaderMediaId, filename: uploadedHeaderFilename || 'Document.pdf' }
                            : { id: metaUploadedHeaderMediaId };
                    }
                    if (!finalHeaderUrl)
                        return null;
                    const absoluteLink = finalHeaderUrl.startsWith('/')
                        ? `https://hrms.businz.com${finalHeaderUrl}`
                        : finalHeaderUrl;
                    if (!/^https?:\/\//i.test(absoluteLink))
                        return null;
                    return mediaKey === 'document'
                        ? { link: absoluteLink, filename: uploadedHeaderFilename || 'Document.pdf' }
                        : { link: absoluteLink };
                };
                // Sanitize any caller-supplied header component that carries a forbidden Meta CDN URL
                // or replace it when an explicit headerUrl override / local uploaded asset is present
                finalComponents = finalComponents.map((comp) => {
                    if (String(comp?.type || '').toLowerCase() !== 'header' || !Array.isArray(comp?.parameters)) {
                        return comp;
                    }
                    const sanitizedParams = comp.parameters.map((param) => {
                        if (!param || typeof param !== 'object')
                            return param;
                        const mediaKey = param.image ? 'image' : param.video ? 'video' : param.document ? 'document' : null;
                        if (mediaKey) {
                            const incomingLink = String(param[mediaKey]?.link || '').trim();
                            const shouldReplace = Boolean(metaUploadedHeaderMediaId) ||
                                Boolean(headerUrl) ||
                                isForbiddenMetaCdnUrl(incomingLink);
                            if (shouldReplace) {
                                const nextMediaObj = buildMediaParamObject(mediaKey);
                                if (nextMediaObj) {
                                    return {
                                        ...param,
                                        [mediaKey]: nextMediaObj,
                                    };
                                }
                            }
                        }
                        return param;
                    });
                    return { ...comp, parameters: sanitizedParams };
                });
                // 1. Ensure Header Component is present if template requires an IMAGE, DOCUMENT, VIDEO or TEXT header
                const hasHeaderComp = finalComponents.some((c) => String(c?.type || '').toLowerCase() === 'header');
                if (!hasHeaderComp && templateHeaderType && templateHeaderType !== 'NONE') {
                    if (templateHeaderType === 'IMAGE') {
                        const imgObj = buildMediaParamObject('image');
                        if (imgObj) {
                            finalComponents.unshift({
                                type: 'header',
                                parameters: [{ type: 'image', image: imgObj }]
                            });
                        }
                    }
                    else if (templateHeaderType === 'DOCUMENT') {
                        const docObj = buildMediaParamObject('document');
                        if (docObj) {
                            finalComponents.unshift({
                                type: 'header',
                                parameters: [{ type: 'document', document: docObj }]
                            });
                        }
                    }
                    else if (templateHeaderType === 'VIDEO') {
                        const vidObj = buildMediaParamObject('video');
                        if (vidObj) {
                            finalComponents.unshift({
                                type: 'header',
                                parameters: [{ type: 'video', video: vidObj }]
                            });
                        }
                    }
                    else if (templateHeaderType === 'TEXT' && matchedTmpl.headerContent) {
                        finalComponents.unshift({
                            type: 'header',
                            parameters: [
                                {
                                    type: 'text',
                                    text: matchedTmpl.headerContent
                                }
                            ]
                        });
                    }
                }
                // 2. Ensure Body Component is present
                const hasBodyComp = finalComponents.some((c) => String(c?.type || '').toLowerCase() === 'body');
                if (!hasBodyComp) {
                    const bodyParams = (bodyParameters && Array.isArray(bodyParameters) && bodyParameters.length > 0)
                        ? bodyParameters
                        : (matchedTmpl.bodyExampleValues && matchedTmpl.bodyExampleValues.length > 0)
                            ? matchedTmpl.bodyExampleValues
                            : [contact.name || 'Valued Customer'];
                    finalComponents.push({
                        type: 'body',
                        parameters: bodyParams.map((p) => ({ type: 'text', text: String(p) }))
                    });
                }
                // 3. Render substituted body text for inbox snippet
                if (matchedTmpl.bodyText) {
                    let body = matchedTmpl.bodyText;
                    const bodyComp = finalComponents.find((c) => String(c?.type || '').toLowerCase() === 'body');
                    const paramsList = Array.isArray(bodyComp?.parameters) ? bodyComp.parameters : [];
                    paramsList.forEach((p, idx) => {
                        const val = p?.text ?? '';
                        body = body.replace(new RegExp(`\\{\\{${idx + 1}\\}\\}`, 'g'), String(val));
                    });
                    renderedBodyText = body;
                }
            }
            else if (templateName.toLowerCase().trim() === 'hello_world' && (!language || language === 'en')) {
                effectiveLanguage = 'en_US';
                renderedBodyText =
                    'Hello World\nWelcome and congratulations!! This message demonstrates your ability to send a WhatsApp message notification from the Cloud API, hosted by Meta. Thank you for taking the time to test with us.';
            }
        }
        catch (err) {
            console.warn('[CrmMessageSender] Template metadata resolution error:', err);
        }
        // Strict Anti-Spam / Consent Check for Marketing Templates
        if (effectiveCategory === 'MARKETING') {
            if (contact.consentStatus !== 'Opted In') {
                throw new Error(`Consent Policy Violation: Contact ${contact.name} (${contact.phone}) has consent status '${contact.consentStatus}'. Explicit opt-in consent is required before sending marketing templates.`);
            }
            // Check for Meta Error 131049 (Healthy Ecosystem Engagement Restriction)
            const restriction = await crmRepository.getRecentMarketingRestriction(contact.id, companyId, 24);
            if (restriction.isRestricted && !allowRestrictedOverride) {
                const untilStr = restriction.restrictedUntil ? restriction.restrictedUntil.toISOString() : '24h';
                throw new Error(`Marketing delivery restricted by Meta (Error 131049). This contact is in a mandatory 24-hour cooling-off period until ${untilStr} (~${restriction.remainingHours}h remaining). Immediate retries are blocked to comply with Meta ecosystem policies.`);
            }
        }
        // Call Meta Graph API
        const metaRes = await metaApiClient.sendTemplateMessage(contact.phone, templateName, effectiveLanguage, finalComponents, companyId);
        const status = metaRes.success ? 'sent' : 'failed';
        const failureReason = metaRes.error || null;
        const wamid = metaRes.wamid || null;
        // Log message to database - strictly preserving contentType: 'template', mediaUrl, and interactivePayload buttons
        const insertedMsg = await crmRepository.insertMessage({
            conversationId: conv.id,
            companyId,
            senderType: 'agent',
            senderId: agentEmployeeId || 'AGENT-DEFAULT',
            contentType: 'template',
            contentText: renderedBodyText,
            mediaUrl: finalHeaderUrl || undefined,
            templateName,
            templateVariables: {
                templateName,
                language: effectiveLanguage,
                components: finalComponents,
                headerType: templateHeaderType,
                headerUrl: finalHeaderUrl,
                buttons: templateButtons,
                broadcastId: broadcastId || undefined
            },
            interactivePayload: templateButtons.length > 0 ? { buttons: templateButtons } : undefined,
            wamid: wamid || undefined,
            status,
            failureReason: failureReason || undefined
        });
        // If message is part of a broadcast campaign, record the recipient
        if (broadcastId) {
            try {
                await crmRepository.recordBroadcastRecipient({
                    broadcastId,
                    contactId: contact.id,
                    phone: contact.phone,
                    wamid: wamid || null,
                    status: metaRes.success ? 'sent' : 'failed',
                    errorMessage: failureReason || null
                });
            }
            catch (broadcastErr) {
                console.warn('[CrmMessageSender] Failed to record broadcast recipient:', broadcastErr);
            }
        }
        return insertedMsg;
    }
}
export const crmMessageSender = new CrmMessageSender();
//# sourceMappingURL=crmMessageSender.js.map