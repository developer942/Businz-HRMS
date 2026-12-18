import { settingsRepository } from '../repositories/settingsRepository.js';
import { updateCompanySettingsSchema, updateGeofenceSettingsSchema, } from '../validators/settingsValidators.js';
import { smtpConfigSchema, metaAdsConfigSchema, biometricConfigSchema, accountingConfigSchema, } from '../validators/integrationValidators.js';
import { integrationService } from '../services/integrationService.js';
import { normalizeAttendanceDayStartTime } from '../services/attendanceDayEngine.js';
const resolveSettingsCompanyId = (req, allowUnauthenticatedHeader = false) => {
    const tenantCompany = req.tenant?.companyId || req.user?.company_id;
    if (req.user?.isPlatformSuperAdmin) {
        const requested = (typeof req.query?.company_id === 'string' && req.query.company_id.trim()) ||
            (typeof req.query?.companyId === 'string' && req.query.companyId.trim()) ||
            (typeof req.body?.company_id === 'string' && req.body.company_id.trim()) ||
            (typeof req.body?.companyId === 'string' && req.body.companyId.trim()) ||
            (typeof req.headers['x-company-id'] === 'string' && req.headers['x-company-id'].trim());
        if (requested)
            return requested;
    }
    if (tenantCompany)
        return tenantCompany;
    if (allowUnauthenticatedHeader && typeof req.headers['x-company-id'] === 'string' && req.headers['x-company-id'].trim()) {
        return req.headers['x-company-id'].trim();
    }
    return 'company-a';
};
export const getCompanySettings = async (req, res, next) => {
    try {
        const companyId = resolveSettingsCompanyId(req);
        const company = await settingsRepository.getCompanySettings(companyId);
        res.status(200).json({
            success: true,
            data: company,
        });
    }
    catch (err) {
        next(err);
    }
};
export const updateCompanySettings = async (req, res, next) => {
    try {
        const validated = updateCompanySettingsSchema.parse(req.body);
        const companyId = resolveSettingsCompanyId(req);
        const updated = await settingsRepository.updateCompanySettings(validated, companyId);
        res.status(200).json({
            success: true,
            data: updated,
        });
    }
    catch (err) {
        next(err);
    }
};
export const getGeofenceSettings = async (req, res, next) => {
    try {
        const companyId = resolveSettingsCompanyId(req, false);
        const geofence = await settingsRepository.getGeofenceSettings(companyId);
        res.status(200).json({
            success: true,
            data: geofence,
        });
    }
    catch (err) {
        next(err);
    }
};
export const updateGeofenceSettings = async (req, res, next) => {
    try {
        const validated = updateGeofenceSettingsSchema.parse(req.body);
        const companyId = resolveSettingsCompanyId(req);
        const actorName = validated.confirmedBy ||
            validated.updatedBy ||
            req.user?.name ||
            req.user?.email ||
            req.user?.role ||
            'Authorized Admin';
        const updated = await settingsRepository.updateGeofenceSettings({
            ...validated,
            updatedBy: actorName,
            confirmedBy: actorName,
        }, companyId);
        res.status(200).json({
            success: true,
            data: updated,
        });
    }
    catch (err) {
        next(err);
    }
};
export const getAttendanceSettings = async (req, res, next) => {
    try {
        const companyId = resolveSettingsCompanyId(req);
        const config = await settingsRepository.getAttendanceConfig(companyId);
        res.status(200).json({
            success: true,
            data: config,
        });
    }
    catch (err) {
        next(err);
    }
};
export const updateAttendanceSettings = async (req, res, next) => {
    try {
        const body = (req.body && typeof req.body === 'object') ? req.body : {};
        const rawStart = body.attendanceDayStartTime ?? body.attendance_day_start_time;
        if (rawStart !== undefined && rawStart !== null) {
            const str = String(rawStart).trim();
            const validFormat = /^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(str) || /^(0?[1-9]|1[0-2]):[0-5]\d\s*(AM|PM)$/i.test(str);
            if (!validFormat) {
                res.status(400).json({
                    success: false,
                    error: {
                        code: 'INVALID_DAY_START_TIME',
                        message: 'Attendance Day Start Time must be a valid time in HH:MM format (e.g. 05:00).',
                    },
                });
                return;
            }
            body.attendanceDayStartTime = normalizeAttendanceDayStartTime(str);
        }
        const companyId = resolveSettingsCompanyId(req);
        const actor = req.user?.name ||
            req.user?.email ||
            req.user?.role ||
            'Authorized Admin';
        const updated = await settingsRepository.updateAttendanceConfig(body, actor, companyId);
        res.status(200).json({
            success: true,
            data: updated,
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Retrieves the verified company-specific SMTP configuration (passwords masked)
 */
export const getCompanySmtpConfig = async (req, res, next) => {
    try {
        const companyId = resolveSettingsCompanyId(req);
        const config = await settingsRepository.getCompanySmtpConfig(companyId);
        if (!config) {
            res.status(200).json({
                success: true,
                data: {
                    configured: false,
                    connected: false,
                    verifiedAt: null,
                    disconnectedAt: null,
                    companyId,
                    smtpHost: 'smtp.gmail.com',
                    smtpPort: 587,
                    secure: false,
                    senderEmail: '',
                    senderName: '',
                    hasPassword: false,
                    maskedPassword: '',
                },
            });
            return;
        }
        const hasCredentials = Boolean(config.senderEmail && config.appPasswordEncrypted);
        const isConnected = Boolean(config.connected && hasCredentials);
        res.status(200).json({
            success: true,
            data: {
                configured: isConnected,
                connected: isConnected,
                verifiedAt: config.verifiedAt || null,
                disconnectedAt: config.disconnectedAt || null,
                companyId: config.companyId,
                smtpHost: config.smtpHost,
                smtpPort: config.smtpPort,
                secure: config.secure,
                senderEmail: config.senderEmail,
                senderName: config.senderName,
                hasPassword: Boolean(config.appPasswordEncrypted),
                maskedPassword: config.appPasswordEncrypted ? '••••••••••••••••' : '',
                updatedAt: config.updatedAt,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Saves and encrypts company-specific SMTP configuration and marks it persistently connected.
 */
export const saveCompanySmtpConfig = async (req, res, next) => {
    try {
        const companyId = resolveSettingsCompanyId(req);
        // Strict Schema Validation
        const validation = smtpConfigSchema.safeParse(req.body);
        if (!validation.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: validation.error.errors[0]?.message || 'Invalid SMTP configuration',
                    details: validation.error.errors,
                },
            });
            return;
        }
        const { smtpHost, smtpPort, secure, senderEmail, senderName, appPassword } = validation.data;
        const existing = await settingsRepository.getCompanySmtpConfig(companyId);
        const cleanIncomingPass = (appPassword || '').replace(/\s+/g, '').trim();
        const hasNewPass = Boolean(cleanIncomingPass && !cleanIncomingPass.includes('•'));
        if (!hasNewPass && !existing?.appPasswordEncrypted) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'SMTP_CONFIG_INVALID',
                    message: 'Google Account App Password (16 characters) is required to save SMTP configuration.',
                    details: [],
                },
            });
            return;
        }
        const saved = await settingsRepository.saveCompanySmtpConfig(companyId, {
            smtpHost,
            smtpPort,
            secure,
            senderEmail,
            senderName,
            appPassword: hasNewPass ? cleanIncomingPass : undefined,
            connected: true,
            disconnectedAt: null,
        });
        res.status(200).json({
            success: true,
            message: 'SMTP configuration saved, encrypted, and connected permanently until disconnected.',
            data: {
                configured: saved.connected,
                connected: saved.connected,
                verifiedAt: saved.verifiedAt || null,
                disconnectedAt: saved.disconnectedAt || null,
                companyId: saved.companyId,
                smtpHost: saved.smtpHost,
                smtpPort: saved.smtpPort,
                secure: saved.secure,
                senderEmail: saved.senderEmail,
                senderName: saved.senderName,
                hasPassword: Boolean(saved.appPasswordEncrypted),
                maskedPassword: saved.appPasswordEncrypted ? '••••••••••••••••' : '',
                updatedAt: saved.updatedAt,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Tests live handshake with the target SMTP relay (e.g. smtp.gmail.com:587)
 * and persists `connected: true` in PostgreSQL so it remains connected across restarts.
 */
export const testCompanySmtpConnection = async (req, res, next) => {
    try {
        const { verifySmtpConnection } = await import('../services/emailService.js');
        const companyId = resolveSettingsCompanyId(req);
        // Strict Schema Validation
        const validation = smtpConfigSchema.safeParse(req.body);
        if (!validation.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: validation.error.errors[0]?.message || 'Invalid SMTP parameters',
                    details: validation.error.errors,
                },
            });
            return;
        }
        const { smtpHost, smtpPort, secure, senderEmail, senderName, appPassword, testRecipientEmail } = validation.data;
        const result = await verifySmtpConnection({
            companyId,
            smtpHost,
            smtpPort,
            secure,
            senderEmail,
            appPassword,
            testRecipientEmail,
        });
        // Durably persist verified SMTP configuration and connected=true in PostgreSQL
        let saved = null;
        if (result.success) {
            saved = await settingsRepository.saveCompanySmtpConfig(companyId, {
                smtpHost,
                smtpPort,
                secure,
                senderEmail,
                senderName,
                appPassword,
                connected: true,
                verifiedAt: new Date().toISOString(),
                disconnectedAt: null,
            });
        }
        res.status(200).json({
            success: true,
            message: result.message,
            data: saved
                ? {
                    configured: saved.connected,
                    connected: saved.connected,
                    verifiedAt: saved.verifiedAt || null,
                    disconnectedAt: null,
                    companyId: saved.companyId,
                    smtpHost: saved.smtpHost,
                    smtpPort: saved.smtpPort,
                    secure: saved.secure,
                    senderEmail: saved.senderEmail,
                    senderName: saved.senderName,
                    hasPassword: Boolean(saved.appPasswordEncrypted),
                    maskedPassword: saved.appPasswordEncrypted ? '••••••••••••••••' : '',
                    updatedAt: saved.updatedAt,
                }
                : undefined,
        });
    }
    catch (err) {
        res.status(400).json({
            success: false,
            error: {
                code: err.code || 'SMTP_CONNECTION_FAILED',
                message: err.message || 'SMTP Authentication failed. Please check host, port, email, and 16-digit App Password.',
            },
        });
    }
};
/**
 * Explicitly disconnects the company's Google Workspace / Gmail SMTP integration in PostgreSQL.
 * SMTP remains permanently connected until an authorized administrator triggers this endpoint.
 */
export const disconnectCompanySmtpConfig = async (req, res, next) => {
    try {
        const companyId = resolveSettingsCompanyId(req);
        const disconnected = await settingsRepository.disconnectCompanySmtpConfig(companyId);
        res.status(200).json({
            success: true,
            message: 'Google Workspace / Gmail SMTP disconnected. Outgoing emails will pause until reconnected.',
            data: {
                configured: false,
                connected: false,
                verifiedAt: disconnected.verifiedAt || null,
                disconnectedAt: disconnected.disconnectedAt || null,
                companyId: disconnected.companyId,
                smtpHost: disconnected.smtpHost,
                smtpPort: disconnected.smtpPort,
                secure: disconnected.secure,
                senderEmail: disconnected.senderEmail,
                senderName: disconnected.senderName,
                hasPassword: Boolean(disconnected.appPasswordEncrypted),
                maskedPassword: disconnected.appPasswordEncrypted ? '••••••••••••••••' : '',
                updatedAt: disconnected.updatedAt,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
// ============================================================================
// META ADS HANDLERS
// ============================================================================
export const getMetaAdsConfig = async (req, res, next) => {
    try {
        const companyId = resolveSettingsCompanyId(req);
        const config = await integrationService.getMetaAdsConfig(companyId);
        res.status(200).json({
            success: true,
            data: config || {
                businessId: '',
                adAccountId: '',
                pixelId: '',
                autoIngestCandidates: false,
                targetJobPost: '',
                isConfigured: false
            }
        });
    }
    catch (err) {
        next(err);
    }
};
export const saveMetaAdsConfig = async (req, res, next) => {
    try {
        const companyId = resolveSettingsCompanyId(req);
        const validation = metaAdsConfigSchema.safeParse(req.body);
        if (!validation.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: validation.error.errors[0]?.message || 'Invalid Meta Ads configuration',
                    details: validation.error.errors
                }
            });
            return;
        }
        await integrationService.saveMetaAdsConfig(companyId, validation.data);
        res.status(200).json({
            success: true,
            message: 'Meta Ads configuration saved successfully.'
        });
    }
    catch (err) {
        next(err);
    }
};
export const testMetaAdsConnection = async (req, res, next) => {
    try {
        const validation = metaAdsConfigSchema.safeParse(req.body);
        if (!validation.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: validation.error.errors[0]?.message || 'Invalid Meta Ads credentials',
                    details: validation.error.errors
                }
            });
            return;
        }
        const result = await integrationService.testMetaAdsConnection(validation.data);
        if (!result.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'HANDSHAKE_FAILED',
                    message: result.message
                }
            });
            return;
        }
        res.status(200).json({
            success: true,
            message: result.message,
            accountName: result.accountName,
            accountStatus: result.accountStatus
        });
    }
    catch (err) {
        next(err);
    }
};
// ============================================================================
// BIOMETRIC ATTENDANCE GATEWAY HANDLERS
// ============================================================================
export const getBiometricsConfig = async (req, res, next) => {
    try {
        const companyId = resolveSettingsCompanyId(req);
        const config = await integrationService.getBiometricsConfig(companyId);
        res.status(200).json({
            success: true,
            data: config || {
                deviceIp: '',
                devicePort: 4370,
                syncIntervalMins: 15,
                deviceBrand: '',
                autoSyncMusterRoll: false,
                isConfigured: false
            }
        });
    }
    catch (err) {
        next(err);
    }
};
export const saveBiometricsConfig = async (req, res, next) => {
    try {
        const companyId = resolveSettingsCompanyId(req);
        const validation = biometricConfigSchema.safeParse(req.body);
        if (!validation.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: validation.error.errors[0]?.message || 'Invalid Biometric hardware configuration',
                    details: validation.error.errors
                }
            });
            return;
        }
        await integrationService.saveBiometricsConfig(companyId, validation.data);
        res.status(200).json({
            success: true,
            message: 'Biometric hardware configuration saved successfully.'
        });
    }
    catch (err) {
        next(err);
    }
};
export const testBiometricsConnection = async (req, res, next) => {
    try {
        const validation = biometricConfigSchema.safeParse(req.body);
        if (!validation.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: validation.error.errors[0]?.message || 'Invalid Biometric device settings',
                    details: validation.error.errors
                }
            });
            return;
        }
        const result = await integrationService.testBiometricsConnection(validation.data);
        if (!result.success) {
            res.status(400).json({
                success: false,
                isLanDevice: result.isLanDevice ?? false,
                error: {
                    code: result.isLanDevice ? 'LAN_DEVICE_UNREACHABLE' : 'DEVICE_UNREACHABLE',
                    message: result.message
                }
            });
            return;
        }
        res.status(200).json({
            success: true,
            message: result.message
        });
    }
    catch (err) {
        next(err);
    }
};
// ============================================================================
// ACCOUNTING (TALLY & ZOHO) HANDLERS
// ============================================================================
export const getAccountingConfig = async (req, res, next) => {
    try {
        const companyId = resolveSettingsCompanyId(req);
        const config = await integrationService.getAccountingConfig(companyId);
        res.status(200).json({
            success: true,
            data: config || {
                accountingProvider: 'Tally Prime XML Server',
                serverEndpoint: '',
                companyNameInTally: '',
                organizationId: '',
                autoSyncFrequency: 'Monthly on Payroll Close',
                isConfigured: false
            }
        });
    }
    catch (err) {
        next(err);
    }
};
export const saveAccountingConfig = async (req, res, next) => {
    try {
        const companyId = resolveSettingsCompanyId(req);
        const validation = accountingConfigSchema.safeParse(req.body);
        if (!validation.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: validation.error.errors[0]?.message || 'Invalid Accounting configuration',
                    details: validation.error.errors
                }
            });
            return;
        }
        await integrationService.saveAccountingConfig(companyId, validation.data);
        res.status(200).json({
            success: true,
            message: 'Accounting integration configuration saved successfully.'
        });
    }
    catch (err) {
        next(err);
    }
};
export const testAccountingConnection = async (req, res, next) => {
    try {
        const validation = accountingConfigSchema.safeParse(req.body);
        if (!validation.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: validation.error.errors[0]?.message || 'Invalid Accounting parameters',
                    details: validation.error.errors
                }
            });
            return;
        }
        const result = await integrationService.testAccountingConnection(validation.data);
        if (!result.success) {
            res.status(400).json({
                success: false,
                isLanEndpoint: result.isLanEndpoint ?? false,
                error: {
                    code: result.isLanEndpoint ? 'LAN_ENDPOINT_UNREACHABLE' : 'ACCOUNTING_CONNECT_FAILED',
                    message: result.message
                }
            });
            return;
        }
        res.status(200).json({
            success: true,
            message: result.message
        });
    }
    catch (err) {
        next(err);
    }
};
// ============================================================================
// SMS OTP PROVIDER (INDIAN DLT COMPLIANT) HANDLERS
// ============================================================================
export const getSmsOtpConfig = async (req, res, next) => {
    try {
        const { smsOtpService } = await import('../services/smsOtpService.js');
        const companyId = resolveSettingsCompanyId(req);
        const view = await smsOtpService.getAdminConfigView(companyId);
        res.status(200).json({
            success: true,
            data: view,
        });
    }
    catch (err) {
        next(err);
    }
};
export const saveSmsOtpConfig = async (req, res, next) => {
    try {
        const { smsOtpService } = await import('../services/smsOtpService.js');
        const { auditRepository } = await import('../repositories/auditRepository.js');
        const companyId = resolveSettingsCompanyId(req);
        const saved = await smsOtpService.saveConfig(companyId, {
            enabled: Boolean(req.body.enabled),
            provider: req.body.provider || 'MSG91',
            apiEndpoint: req.body.apiEndpoint,
            senderId: String(req.body.senderId || ''),
            dltEntityId: String(req.body.dltEntityId || ''),
            dltTemplateId: String(req.body.dltTemplateId || ''),
            apiKey: req.body.apiKey,
            isVerified: Boolean(req.body.isVerified),
        });
        await auditRepository.recordLog('SMS_PROVIDER_CONFIG_UPDATED', req.user?.employeeId || 'ADMIN', req.user?.email || 'Admin', {
            provider: saved.provider,
            senderId: saved.senderId,
            dltCompliant: saved.dltCompliant,
            enabled: saved.enabled,
        });
        res.status(200).json({
            success: true,
            message: 'SMS OTP provider configuration saved and encrypted.',
            data: saved,
        });
    }
    catch (err) {
        res.status(400).json({
            success: false,
            error: {
                code: 'SMS_CONFIG_INVALID',
                message: err.message || 'Invalid SMS OTP provider configuration.',
            },
        });
    }
};
export const testSmsOtpConnection = async (req, res, next) => {
    try {
        const { smsOtpService } = await import('../services/smsOtpService.js');
        const companyId = resolveSettingsCompanyId(req);
        const result = await smsOtpService.testProviderConnection(companyId, {
            provider: req.body.provider || 'MSG91',
            apiEndpoint: req.body.apiEndpoint,
            senderId: String(req.body.senderId || ''),
            dltEntityId: String(req.body.dltEntityId || ''),
            dltTemplateId: String(req.body.dltTemplateId || ''),
            apiKey: req.body.apiKey,
        });
        if (!result.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'SMS_PROVIDER_TEST_FAILED',
                    message: result.message,
                },
            });
            return;
        }
        res.status(200).json({
            success: true,
            message: result.message,
        });
    }
    catch (err) {
        next(err);
    }
};
//# sourceMappingURL=settingsController.js.map