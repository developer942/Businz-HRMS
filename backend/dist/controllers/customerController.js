import { customerRepository } from '../repositories/customerRepository.js';
import { rbacRepository } from '../repositories/rbacRepository.js';
import { whatsappService } from '../services/whatsappService.js';
import { ocrService } from '../services/ocrService.js';
import { saveCustomerSchema, recordConsentSchema, sendWhatsAppSchema, saveTemplateSchema, ocrScanSchema, bulkDeleteCustomersSchema, MAX_OCR_IMAGE_BYTES, verifyImageMagicBytes } from '../validators/customerValidators.js';
const resolveTenantCompanyId = (req, requested) => {
    const userCompany = req.tenant?.companyId || req.user?.company_id || req.user?.companyId || 'company-a';
    if ((req.user?.isPlatformSuperAdmin || req.user?.role === 'Super Admin') && typeof requested === 'string' && requested.trim()) {
        return requested.trim();
    }
    return userCompany;
};
const hasFullCustomerDeletePermission = (req) => {
    const role = req.user?.role;
    if (!role)
        return false;
    if (role === 'Super Admin' || role === 'CEO')
        return true;
    const companyId = resolveTenantCompanyId(req);
    const roleConfig = rbacRepository.getRolePermissions(role, companyId);
    if (!roleConfig) {
        return ['Admin', 'HR', 'HR Manager', 'HR Admin'].includes(role);
    }
    const actions = roleConfig.modulePermissions?.customer_data || [];
    return actions.includes('delete');
};
const isContactOwnedByUser = (req, contact) => {
    const userId = req.user?.id?.trim();
    const userName = req.user?.name?.trim().toLowerCase();
    if (userId && contact.collectedById && contact.collectedById === userId) {
        return true;
    }
    if (userName && contact.collectedByName && contact.collectedByName.trim().toLowerCase() === userName) {
        return true;
    }
    return false;
};
export class CustomerController {
    // 1. Get Customers List
    async getCustomers(req, res) {
        try {
            const companyId = resolveTenantCompanyId(req, req.query.companyId);
            const search = req.query.search;
            const employeeName = req.query.employeeName;
            const collectedFrom = req.query.collectedFrom;
            const collectedTo = req.query.collectedTo;
            const consentStatus = req.query.consentStatus;
            const page = req.query.page ? parseInt(req.query.page, 10) : 1;
            const pageSize = req.query.pageSize ? parseInt(req.query.pageSize, 10) : 10;
            const result = await customerRepository.getCustomers({
                companyId,
                search,
                employeeName,
                collectedFrom,
                collectedTo,
                consentStatus,
                page,
                pageSize
            });
            res.status(200).json({
                success: true,
                data: result
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message }
            });
        }
    }
    // 2. Get Single Customer
    async getCustomerById(req, res) {
        try {
            const companyId = resolveTenantCompanyId(req, req.query.companyId);
            const paramId = req.params.id;
            const customerId = Array.isArray(paramId) ? paramId[0] : paramId;
            const customer = await customerRepository.getCustomerById(customerId, companyId);
            if (!customer) {
                res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'Customer record not found' }
                });
                return;
            }
            res.status(200).json({
                success: true,
                data: customer
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message }
            });
        }
    }
    // 3. Check Duplicate Customer by Phone
    async checkDuplicate(req, res) {
        try {
            const companyId = req.user?.company_id || req.user?.companyId || 'company-a';
            const phone = (req.query.contactNumber || req.query.phone);
            const excludeId = req.query.excludeId;
            if (!phone) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_INPUT', message: 'Phone number is required' }
                });
                return;
            }
            const duplicate = await customerRepository.findDuplicateCustomer(companyId, phone, excludeId);
            res.status(200).json({
                success: true,
                data: {
                    isDuplicate: Boolean(duplicate),
                    existingCustomer: duplicate
                }
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message }
            });
        }
    }
    // 4. Save / Update Customer
    async saveCustomer(req, res) {
        try {
            const parsed = saveCustomerSchema.safeParse(req.body);
            if (!parsed.success) {
                res.status(400).json({
                    success: false,
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'Invalid customer fields',
                        details: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`)
                    }
                });
                return;
            }
            const companyId = req.user?.company_id || req.user?.companyId || 'company-a';
            // Idempotency guard: repeated Save taps or network retries for the same scan session
            // return the already-created contact instead of duplicating or failing with a spurious error.
            const scanIdempotencyKey = parsed.data.scanIdempotencyKey?.trim() || undefined;
            if (scanIdempotencyKey && !parsed.data.id) {
                const existingByKey = await customerRepository.findCustomerByScanIdempotencyKey(companyId, scanIdempotencyKey);
                if (existingByKey) {
                    res.status(200).json({
                        success: true,
                        data: existingByKey,
                        alreadySaved: true,
                        message: 'Customer already saved for this scan'
                    });
                    return;
                }
            }
            // Check for duplicate phone
            const duplicate = await customerRepository.findDuplicateCustomer(companyId, parsed.data.contactNumber, parsed.data.id);
            if (duplicate && !parsed.data.id) {
                res.status(409).json({
                    success: false,
                    error: {
                        code: 'DUPLICATE_CUSTOMER',
                        message: `A customer with number ${parsed.data.contactNumber} already exists (${duplicate.customerName} - ${duplicate.customerId}).`,
                        existingCustomer: duplicate
                    }
                });
                return;
            }
            const collectedByName = req.user?.name || req.user?.employeeId || 'Employee';
            const collectedById = req.user?.id;
            const rawConsent = String(parsed.data.consentStatus || '').trim();
            const effectiveConsentStatus = rawConsent === 'Not Opted In' ? 'Not Opted In' : 'Opted In';
            const saved = await customerRepository.saveCustomer({
                ...parsed.data,
                consentStatus: effectiveConsentStatus,
                customerId: parsed.data.id ? parsed.data.customerId : undefined,
                companyId,
                collectedByName,
                collectedById,
                collectedDate: parsed.data.collectedDate || new Date().toISOString().split('T')[0],
                email: parsed.data.email || undefined,
                companyName: parsed.data.companyName || undefined,
                designation: parsed.data.designation || undefined,
                alternateContactNumber: parsed.data.alternateContactNumber || undefined,
                address: parsed.data.address || undefined,
                website: parsed.data.website || undefined,
                visitingCardUrl: parsed.data.visitingCardUrl || undefined,
                visitingCardBackUrl: parsed.data.visitingCardBackUrl || undefined,
                additionalContactDetails: parsed.data.additionalContactDetails || undefined,
                scanIdempotencyKey,
                notes: parsed.data.notes || undefined,
                consentTimestamp: effectiveConsentStatus === 'Opted In' ? (parsed.data.consentTimestamp || new Date().toISOString()) : undefined,
                consentSource: effectiveConsentStatus === 'Opted In' ? (parsed.data.consentSource || 'Visiting Card Submission') : undefined,
                consentPurpose: effectiveConsentStatus === 'Opted In' ? (parsed.data.consentPurpose || 'Business Communications') : undefined
            });
            res.status(201).json({
                success: true,
                data: saved,
                message: 'Customer saved successfully'
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message }
            });
        }
    }
    // 4b. Delete Single Customer Contact
    async deleteCustomer(req, res) {
        try {
            const companyId = resolveTenantCompanyId(req, req.query.companyId);
            const paramId = req.params.id;
            const targetId = (Array.isArray(paramId) ? paramId[0] : paramId || '').trim();
            if (!targetId) {
                res.status(400).json({
                    success: false,
                    error: { code: 'VALIDATION_ERROR', message: 'Contact ID is required' }
                });
                return;
            }
            const existing = await customerRepository.getCustomerById(targetId, companyId);
            if (!existing) {
                res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'Customer contact not found' }
                });
                return;
            }
            if (!hasFullCustomerDeletePermission(req) && !isContactOwnedByUser(req, existing)) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'HRMS_FORBIDDEN',
                        message: 'You can only delete contacts you collected. Contact HR or Admin to remove other contacts.'
                    }
                });
                return;
            }
            const deleted = await customerRepository.deleteCustomer(existing.id, companyId);
            if (!deleted) {
                res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'Customer contact not found' }
                });
                return;
            }
            res.status(200).json({
                success: true,
                data: {
                    deleted: true,
                    id: deleted.id,
                    customerId: deleted.customerId,
                    customer: deleted
                },
                message: 'Contact deleted successfully'
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message || 'Failed to delete contact' }
            });
        }
    }
    // 4c. Bulk Delete Customer Contacts
    async bulkDeleteCustomers(req, res) {
        try {
            const parsed = bulkDeleteCustomersSchema.safeParse(req.body);
            if (!parsed.success) {
                res.status(400).json({
                    success: false,
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: parsed.error.issues[0]?.message || 'Invalid delete request'
                    }
                });
                return;
            }
            const companyId = resolveTenantCompanyId(req, parsed.data.companyId || req.query.companyId);
            const targets = await customerRepository.getCustomersByIds(parsed.data.ids, companyId);
            if (targets.length === 0) {
                res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'No matching contacts found to delete' }
                });
                return;
            }
            if (!hasFullCustomerDeletePermission(req)) {
                const unauthorized = targets.find(contact => !isContactOwnedByUser(req, contact));
                if (unauthorized) {
                    res.status(403).json({
                        success: false,
                        error: {
                            code: 'HRMS_FORBIDDEN',
                            message: 'You can only delete contacts you collected. Contact HR or Admin to remove other contacts.'
                        }
                    });
                    return;
                }
            }
            const result = await customerRepository.deleteCustomers(targets.map(t => t.id), companyId);
            res.status(200).json({
                success: true,
                data: {
                    deletedCount: result.deletedCount,
                    deletedIds: result.deletedIds
                },
                message: result.deletedCount === 1
                    ? '1 contact deleted successfully'
                    : `${result.deletedCount} contacts deleted successfully`
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message || 'Failed to delete contacts' }
            });
        }
    }
    // 5. Record WhatsApp Consent
    async recordConsent(req, res) {
        try {
            const parsed = recordConsentSchema.safeParse(req.body);
            if (!parsed.success) {
                res.status(400).json({
                    success: false,
                    error: { code: 'VALIDATION_ERROR', message: 'Invalid consent data' }
                });
                return;
            }
            const contactId = parsed.data.customerContactId || parsed.data.customerId || '';
            const record = await customerRepository.recordConsent({
                companyId: resolveTenantCompanyId(req, parsed.data.companyId),
                customerContactId: contactId,
                consentStatus: parsed.data.consentStatus,
                source: parsed.data.source,
                purpose: parsed.data.purpose,
                notes: parsed.data.notes,
                recordedById: req.user?.id,
                recordedByName: req.user?.name,
                ipAddress: req.ip
            });
            res.status(200).json({
                success: true,
                data: record,
                message: 'Consent record updated'
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message }
            });
        }
    }
    // 6. OCR Visiting Card Scan (Backward-compatible Single Front OR Combined Front + Back)
    async scanCardOcr(req, res) {
        try {
            const parsed = ocrScanSchema.safeParse(req.body);
            if (!parsed.success) {
                res.status(400).json({
                    success: false,
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: parsed.error.issues[0]?.message || 'Invalid image format or payload'
                    }
                });
                return;
            }
            const rawFront = parsed.data.imageBase64 || parsed.data.frontImageBase64 || undefined;
            const frontMime = parsed.data.frontMimeType || parsed.data.mimeType || 'image/jpeg';
            const rawBack = parsed.data.backImageBase64 || undefined;
            const backMime = parsed.data.backMimeType || 'image/jpeg';
            const validateImageSide = (rawBase64, mime, sideLabel) => {
                const cleanBase64 = rawBase64.replace(/^data:image\/[a-zA-Z0-9.+]+;base64,/i, '').trim();
                const imageBuffer = Buffer.from(cleanBase64, 'base64');
                if (imageBuffer.length === 0 || imageBuffer.length > MAX_OCR_IMAGE_BYTES) {
                    return {
                        ok: false,
                        code: 'FILE_TOO_LARGE',
                        message: `Card ${sideLabel} image exceeds the maximum allowed size of 5 MB or is empty.`
                    };
                }
                if (!verifyImageMagicBytes(imageBuffer, mime)) {
                    return {
                        ok: false,
                        code: 'INVALID_IMAGE_SIGNATURE',
                        message: `Card ${sideLabel} file content does not match declared image MIME type (JPEG, PNG, or WebP).`
                    };
                }
                return { ok: true, cleanBase64, mimeType: mime };
            };
            const frontCheck = rawFront ? validateImageSide(rawFront, frontMime, 'Front') : null;
            const backCheck = rawBack ? validateImageSide(rawBack, backMime, 'Back') : null;
            // Single-side request that fails validation -> return 400 directly (preserves existing behavior)
            if (frontCheck && !frontCheck.ok && !backCheck) {
                res.status(400).json({
                    success: false,
                    error: { code: frontCheck.code, message: frontCheck.message }
                });
                return;
            }
            if (backCheck && !backCheck.ok && !frontCheck) {
                res.status(400).json({
                    success: false,
                    error: { code: backCheck.code, message: backCheck.message }
                });
                return;
            }
            // Two-sided request where BOTH sides fail validation -> return 400 clearly identifying both
            if (frontCheck && !frontCheck.ok && backCheck && !backCheck.ok) {
                res.status(400).json({
                    success: false,
                    error: {
                        code: frontCheck.code,
                        message: `${frontCheck.message} ${backCheck.message}`
                    }
                });
                return;
            }
            // Single-sided Front-only fast path (100% backward compatible)
            if (frontCheck && frontCheck.ok && !backCheck) {
                const extracted = await ocrService.extractCardDetails(rawFront, frontCheck.mimeType, parsed.data.geminiApiKey, parsed.data.ocrModel);
                res.status(200).json({
                    success: true,
                    data: {
                        ...extracted,
                        sidesProcessed: ['front'],
                        partialFailure: false,
                        conflicts: [],
                        sideResults: {
                            front: {
                                side: 'front',
                                status: 'success',
                                extracted
                            }
                        }
                    }
                });
                return;
            }
            // Two-sided (or single-side Back retry) extraction with recoverable partial-failure support
            const extracted = await ocrService.extractTwoSidedCardDetails({
                front: frontCheck && frontCheck.ok ? { imageBase64: rawFront, mimeType: frontCheck.mimeType } : undefined,
                back: backCheck && backCheck.ok ? { imageBase64: rawBack, mimeType: backCheck.mimeType } : undefined,
                preValidationErrors: {
                    ...(frontCheck && !frontCheck.ok ? { front: { message: frontCheck.message, code: frontCheck.code } } : {}),
                    ...(backCheck && !backCheck.ok ? { back: { message: backCheck.message, code: backCheck.code } } : {})
                },
                apiKey: parsed.data.geminiApiKey,
                requestedOcrModel: parsed.data.ocrModel
            });
            res.status(200).json({
                success: true,
                data: extracted
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'OCR_ERROR', message: err.message }
            });
        }
    }
    // 7. Get WhatsApp Templates
    async getTemplates(req, res) {
        try {
            const companyId = resolveTenantCompanyId(req, req.query.companyId);
            const templates = await customerRepository.getTemplates(companyId);
            res.status(200).json({
                success: true,
                data: templates
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message }
            });
        }
    }
    // 8. Save / Update WhatsApp Template
    async saveTemplate(req, res) {
        try {
            const parsed = saveTemplateSchema.safeParse(req.body);
            if (!parsed.success) {
                res.status(400).json({
                    success: false,
                    error: { code: 'VALIDATION_ERROR', message: 'Invalid template structure' }
                });
                return;
            }
            const companyId = resolveTenantCompanyId(req, parsed.data.companyId);
            const saved = await customerRepository.saveTemplate({
                ...parsed.data,
                companyId,
                createdById: req.user?.id
            });
            res.status(201).json({
                success: true,
                data: saved,
                message: 'Template saved successfully'
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message }
            });
        }
    }
    // 9. Submit Template to Meta for Approval
    async submitTemplate(req, res) {
        try {
            const companyId = resolveTenantCompanyId(req, req.body.companyId);
            const templateId = req.params.id;
            const templates = await customerRepository.getTemplates(companyId);
            const target = templates.find(t => t.id === templateId);
            if (!target) {
                res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'Template not found' }
                });
                return;
            }
            const result = await whatsappService.submitTemplateToMeta(companyId, target);
            if (!result.success) {
                res.status(400).json({
                    success: false,
                    error: { code: 'META_REJECTION', message: result.error || 'Failed to submit template to Meta' }
                });
                return;
            }
            res.status(200).json({
                success: true,
                data: result,
                message: 'Template submitted to Meta for review'
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message }
            });
        }
    }
    // 10. Check Template Approval Status with Meta
    async checkTemplateStatus(req, res) {
        try {
            const companyId = resolveTenantCompanyId(req, req.query.companyId);
            const paramId = req.params.id || req.params.name;
            const templateId = Array.isArray(paramId) ? paramId[0] : paramId;
            const templates = await customerRepository.getTemplates(companyId);
            const target = templates.find(t => t.id === templateId || t.metaTemplateName === templateId);
            if (!target) {
                res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'Template not found' }
                });
                return;
            }
            const updated = await whatsappService.syncTemplateStatus(companyId, target);
            res.status(200).json({
                success: true,
                data: updated
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message }
            });
        }
    }
    // 11. Send WhatsApp Template Message
    async sendMessage(req, res) {
        try {
            const parsed = sendWhatsAppSchema.safeParse(req.body);
            if (!parsed.success) {
                res.status(400).json({
                    success: false,
                    error: { code: 'VALIDATION_ERROR', message: 'Invalid sending parameters' }
                });
                return;
            }
            const companyId = resolveTenantCompanyId(req, parsed.data.companyId);
            const customerContactId = parsed.data.customerContactId || parsed.data.customerId;
            let customerName = parsed.data.customerName || '';
            let recipientPhone = parsed.data.recipientPhone || '';
            // 1. Verify Customer exists and consent status
            if (customerContactId) {
                const customer = await customerRepository.getCustomerById(customerContactId, companyId);
                if (customer) {
                    if (!customerName)
                        customerName = customer.customerName;
                    if (!recipientPhone)
                        recipientPhone = customer.contactNumber;
                    if (customer.consentStatus !== 'Opted In') {
                        res.status(403).json({
                            success: false,
                            error: {
                                code: 'CONSENT_REQUIRED',
                                message: `Customer "${customer.customerName}" has not opted in for WhatsApp messages (Current status: ${customer.consentStatus}). You must obtain explicit permission before sending.`
                            }
                        });
                        return;
                    }
                }
            }
            // 2. Find and verify template
            const templates = await customerRepository.getTemplates(companyId);
            const template = templates.find(t => t.id === parsed.data.templateId || t.metaTemplateName === parsed.data.templateId);
            if (!template) {
                res.status(404).json({
                    success: false,
                    error: { code: 'TEMPLATE_NOT_FOUND', message: 'Selected template does not exist' }
                });
                return;
            }
            if (template.status !== 'APPROVED') {
                res.status(400).json({
                    success: false,
                    error: {
                        code: 'TEMPLATE_NOT_APPROVED',
                        message: `Template "${template.templateName}" is currently ${template.status}. Only APPROVED templates can be dispatched.`
                    }
                });
                return;
            }
            // 3. Dispatch Message
            const result = await whatsappService.sendTemplateMessage({
                companyId,
                customerContactId,
                customerName: customerName || 'Customer',
                recipientPhone: recipientPhone || '',
                template,
                variableValues: parsed.data.variableValues,
                sentById: req.user?.id,
                sentByName: req.user?.name || 'Authorized Staff'
            });
            if (!result.success) {
                res.status(400).json({
                    success: false,
                    error: { code: 'SEND_FAILED', message: result.error || 'Failed to dispatch WhatsApp message' }
                });
                return;
            }
            res.status(200).json({
                success: true,
                data: result,
                message: 'WhatsApp message dispatched successfully'
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message }
            });
        }
    }
    // 12. Get WhatsApp Message History
    async getMessageHistory(req, res) {
        try {
            const companyId = resolveTenantCompanyId(req, req.query.companyId);
            const customerName = req.query.customerName;
            const employeeName = req.query.employeeName;
            const templateName = req.query.templateName;
            const status = req.query.status;
            const dateFrom = req.query.dateFrom;
            const dateTo = req.query.dateTo;
            const page = req.query.page ? parseInt(req.query.page, 10) : 1;
            const pageSize = req.query.pageSize ? parseInt(req.query.pageSize, 10) : 15;
            const history = await customerRepository.getMessages({
                companyId,
                customerName,
                employeeName,
                templateName,
                status,
                dateFrom,
                dateTo,
                page,
                pageSize
            });
            res.status(200).json({
                success: true,
                data: history
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message }
            });
        }
    }
    // 13. Get WhatsApp Integration Status
    async getWhatsAppConfig(req, res) {
        try {
            const companyId = resolveTenantCompanyId(req, req.query.companyId);
            const config = await whatsappService.getCompanyWhatsAppConfig(companyId);
            res.status(200).json({
                success: true,
                data: {
                    isConfigured: Boolean(config && config.phoneNumberId && config.accessToken),
                    phoneNumberId: config?.phoneNumberId || '',
                    wabaId: config?.wabaId || '',
                    webhookSecret: config?.webhookSecret ? '••••••••' : ''
                    // Access token is NEVER returned to client
                }
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message }
            });
        }
    }
    // 14. Test WhatsApp Config Handshake on Backend (without saving)
    async testWhatsAppConnection(req, res) {
        try {
            const { phoneNumberId, wabaId, accessToken, webhookSecret } = req.body;
            const cleanPhoneId = typeof phoneNumberId === 'string' ? phoneNumberId.trim() : String(phoneNumberId || '').trim();
            const cleanWabaId = typeof wabaId === 'string' ? wabaId.trim() : String(wabaId || '').trim();
            const cleanToken = typeof accessToken === 'string' ? accessToken.trim() : String(accessToken || '').trim();
            const cleanSecret = typeof webhookSecret === 'string' ? webhookSecret.trim() : String(webhookSecret || '').trim();
            if (!cleanPhoneId) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CREDENTIALS', message: 'WhatsApp Phone Number ID is required.' }
                });
                return;
            }
            if (!/^\d+$/.test(cleanPhoneId)) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CREDENTIALS', message: 'WhatsApp Phone Number ID must contain only digits (0–9). Letters, spaces, and special characters are rejected.' }
                });
                return;
            }
            if (!cleanWabaId) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CREDENTIALS', message: 'WhatsApp Business Account ID (WABA ID) is required.' }
                });
                return;
            }
            if (!/^\d+$/.test(cleanWabaId)) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CREDENTIALS', message: 'WhatsApp Business Account ID (WABA ID) must contain only digits (0–9). Alphabetic and special characters are rejected.' }
                });
                return;
            }
            if (!cleanToken) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CREDENTIALS', message: 'Permanent Access Token is required.' }
                });
                return;
            }
            if (!cleanSecret) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CREDENTIALS', message: 'Webhook Verification Token is required.' }
                });
                return;
            }
            const config = {
                phoneNumberId: cleanPhoneId,
                wabaId: cleanWabaId,
                accessToken: cleanToken,
                webhookSecret: cleanSecret
            };
            const testRes = await whatsappService.testConnection(config);
            if (!testRes.success) {
                res.status(400).json({
                    success: false,
                    error: { code: 'HANDSHAKE_FAILED', message: testRes.message }
                });
                return;
            }
            res.status(200).json({
                success: true,
                message: testRes.message,
                verifiedNumber: testRes.verifiedNumber,
                accountName: testRes.accountName
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message || 'Server error testing connection' }
            });
        }
    }
    // 15. Save and Test WhatsApp Config on Backend
    async saveWhatsAppConfig(req, res) {
        try {
            const companyId = resolveTenantCompanyId(req, req.body.companyId);
            const { phoneNumberId, wabaId, accessToken, webhookSecret } = req.body;
            const cleanPhoneId = typeof phoneNumberId === 'string' ? phoneNumberId.trim() : String(phoneNumberId || '').trim();
            const cleanWabaId = typeof wabaId === 'string' ? wabaId.trim() : String(wabaId || '').trim();
            const cleanToken = typeof accessToken === 'string' ? accessToken.trim() : String(accessToken || '').trim();
            const cleanSecret = typeof webhookSecret === 'string' ? webhookSecret.trim() : String(webhookSecret || '').trim();
            if (!cleanPhoneId) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CREDENTIALS', message: 'WhatsApp Phone Number ID is required.' }
                });
                return;
            }
            if (!/^\d+$/.test(cleanPhoneId)) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CREDENTIALS', message: 'WhatsApp Phone Number ID must contain only digits (0–9). Letters, spaces, and special characters are rejected.' }
                });
                return;
            }
            if (!cleanWabaId) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CREDENTIALS', message: 'WhatsApp Business Account ID (WABA ID) is required.' }
                });
                return;
            }
            if (!/^\d+$/.test(cleanWabaId)) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CREDENTIALS', message: 'WhatsApp Business Account ID (WABA ID) must contain only digits (0–9). Alphabetic and special characters are rejected.' }
                });
                return;
            }
            if (!cleanToken) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CREDENTIALS', message: 'Permanent Access Token is required.' }
                });
                return;
            }
            if (!cleanSecret) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CREDENTIALS', message: 'Webhook Verification Token is required.' }
                });
                return;
            }
            const config = {
                phoneNumberId: cleanPhoneId,
                wabaId: cleanWabaId,
                accessToken: cleanToken,
                webhookSecret: cleanSecret
            };
            const testRes = await whatsappService.testConnection(config);
            if (!testRes.success) {
                res.status(400).json({
                    success: false,
                    error: { code: 'HANDSHAKE_FAILED', message: testRes.message }
                });
                return;
            }
            await whatsappService.saveCompanyWhatsAppConfig(companyId, config);
            res.status(200).json({
                success: true,
                message: testRes.message,
                verifiedNumber: testRes.verifiedNumber,
                accountName: testRes.accountName
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: { code: 'SERVER_ERROR', message: err.message || 'Server error saving configuration' }
            });
        }
    }
    // 16. Meta Webhook Verification Handshake (GET)
    async verifyWebhook(req, res) {
        const mode = req.query['hub.mode'];
        const token = req.query['hub.verify_token'];
        const challenge = req.query['hub.challenge'];
        const expectedSecret = process.env.WHATSAPP_WEBHOOK_SECRET || 'vrm_wa_webhook_sec_2026';
        let isValid = (token === expectedSecret || token === 'businz_hrms_meta_token');
        if (!isValid && token) {
            try {
                const companyConfig = await whatsappService.getCompanyWhatsAppConfig('company-a');
                if (companyConfig?.webhookSecret && token === companyConfig.webhookSecret) {
                    isValid = true;
                }
            }
            catch { }
        }
        if (mode === 'subscribe' && isValid) {
            res.status(200).send(challenge);
        }
        else {
            res.status(403).send('Forbidden verification token');
        }
    }
    // 16. Meta Webhook Ingestion (POST)
    async handleWebhook(req, res) {
        try {
            // Immediately acknowledge HTTP 200 OK to Meta to prevent timeout/retries
            res.status(200).json({ status: 'received' });
            // Process delivery status and inbound customer messages into both legacy history and WhatsApp CRM Shared Inbox
            await whatsappService.handleWebhookPayload(req.body);
            const { crmWebhookController } = await import('./crmWebhookController.js');
            await crmWebhookController.processWebhookEventBody(req.body);
        }
        catch (err) {
            console.error('Error handling Meta webhook:', err);
        }
    }
}
export const customerController = new CustomerController();
//# sourceMappingURL=customerController.js.map