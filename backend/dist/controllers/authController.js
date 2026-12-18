import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { authRepository, isPrivilegedRole } from '../repositories/authRepository.js';
import { auditRepository } from '../repositories/auditRepository.js';
import { tenantRepository } from '../repositories/tenantRepository.js';
import { passwordResetRepository } from '../repositories/passwordResetRepository.js';
import { REFRESH_COOKIE_NAME, refreshSessionRepository } from '../repositories/refreshSessionRepository.js';
import { env } from '../config/env.js';
import { runWithTenantContext } from '../config/tenantTxContext.js';
import { sendPasswordResetOtpEmail, sendEmailLoginOtpEmail, sendPasswordChangedNotificationEmail, getCapturedLocalEmails, isLocalEmailCaptureEnabled, } from '../services/emailService.js';
import { smsOtpService, normalizeMobileToE164 } from '../services/smsOtpService.js';
import { issueMfaChallengeToken, recordSuperAdminAudit, superAdminSecurityService, verifyMfaChallengeToken, } from '../services/superAdminSecurityService.js';
import { changePasswordSchema, loginSchema, selectCompanySchema, switchCompanySchema, forgotPasswordSchema, verifyResetOtpSchema, resetPasswordSchema, emailOtpLoginRequestSchema, emailOtpLoginVerifySchema, mobileOtpLoginRequestSchema, mobileOtpLoginVerifySchema, } from '../validators/authValidators.js';
const OTP_EXPIRY_MS = 5 * 60 * 1000; // Strictly 5 minutes (300 seconds)
const OTP_EXPIRY_SECONDS = 300;
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_OTP_ATTEMPTS = 5;
const MAX_OTP_REQUESTS_PER_WINDOW = 3;
const OTP_RATE_WINDOW_MINUTES = 15;
function parseCookies(cookieHeader) {
    const cookies = {};
    if (!cookieHeader)
        return cookies;
    for (const part of cookieHeader.split(';')) {
        const idx = part.indexOf('=');
        if (idx <= 0)
            continue;
        const key = part.slice(0, idx).trim();
        const val = part.slice(idx + 1).trim();
        if (key) {
            try {
                cookies[key] = decodeURIComponent(val);
            }
            catch {
                cookies[key] = val;
            }
        }
    }
    return cookies;
}
function getIncomingRefreshTokenDetails(req) {
    const cookies = parseCookies(req.headers.cookie);
    const fromCookie = cookies[REFRESH_COOKIE_NAME];
    if (fromCookie && fromCookie.trim())
        return { token: fromCookie.trim(), source: 'cookie' };
    const fromBody = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
    return fromBody ? { token: fromBody, source: 'body' } : { token: null, source: null };
}
function getIncomingRefreshToken(req) {
    return getIncomingRefreshTokenDetails(req).token;
}
function isMobileClientRequest(req) {
    const clientPlatform = String(req.headers['x-client-platform'] || '').trim().toLowerCase();
    if (clientPlatform === 'mobile' || clientPlatform === 'android' || clientPlatform === 'ios') {
        return true;
    }
    const ua = String(req.headers['user-agent'] || '');
    return /\bDart\/|Flutter/i.test(ua);
}
function setRefreshCookie(res, refreshToken, expiresAt) {
    const isProd = env.NODE_ENV === 'production';
    const maxAgeSeconds = Math.max(60, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
    const segments = [
        `${REFRESH_COOKIE_NAME}=${encodeURIComponent(refreshToken)}`,
        'Path=/api',
        'HttpOnly',
        'SameSite=Lax',
        `Max-Age=${maxAgeSeconds}`,
        `Expires=${expiresAt.toUTCString()}`,
    ];
    if (isProd)
        segments.push('Secure');
    res.setHeader('Set-Cookie', segments.join('; '));
}
function clearRefreshCookie(res) {
    const isProd = env.NODE_ENV === 'production';
    const segments = [
        `${REFRESH_COOKIE_NAME}=`,
        'Path=/api',
        'HttpOnly',
        'SameSite=Lax',
        'Max-Age=0',
        'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    ];
    if (isProd)
        segments.push('Secure');
    res.setHeader('Set-Cookie', segments.join('; '));
}
function buildSessionUserPayload(user, snapshot, subscriptionAccess, memberships) {
    const activeCompanyId = user.company_id || user.companyId || 'company-a';
    return {
        id: user.id,
        platformUserId: user.platformUserId,
        membershipId: user.membershipId,
        email: user.email,
        name: user.name,
        role: user.role,
        employeeId: user.employeeId,
        department: user.department,
        designation: user.designation,
        company_id: activeCompanyId,
        companyId: activeCompanyId,
        activeCompanyId,
        isGrandfathered: Boolean(snapshot?.isGrandfathered ?? user.isGrandfathered ?? activeCompanyId === 'company-a'),
        isPlatformSuperAdmin: Boolean(user.isPlatformSuperAdmin),
        platformRole: user.platformRole || null,
        mustChangePassword: user.mustChangePassword,
        accountStatus: user.accountStatus,
        credentialEmailStatus: user.credentialEmailStatus,
        credentialEmailSentAt: user.credentialEmailSentAt,
        lastLoginAt: user.lastLoginAt,
        attendanceMethod: user.attendanceMethod || 'Face Attendance',
        canonicalAttendanceMethod: user.canonicalAttendanceMethod || 'FACE_ATTENDANCE',
        avatarUrl: user.avatarUrl || user.avatar || null,
        avatar: user.avatarUrl || user.avatar || null,
        enabledModules: snapshot?.enabledModules || user.enabledModules || [],
        entitlementsLoaded: Boolean(snapshot || Array.isArray(user.enabledModules)),
        subscriptionStatus: subscriptionAccess?.effectiveStatus ||
            snapshot?.subscriptionStatus ||
            user.subscriptionStatus ||
            'ACTIVE',
        subscription: snapshot
            ? {
                status: subscriptionAccess?.effectiveStatus || snapshot.subscriptionStatus,
                planCode: snapshot.planCode,
                planName: snapshot.planName,
                isGrandfathered: snapshot.isGrandfathered,
                maxEmployees: snapshot.maxEmployeesOverride ?? snapshot.maxEmployees,
                inGracePeriod: Boolean(subscriptionAccess?.inGracePeriod),
                accessAllowed: subscriptionAccess ? subscriptionAccess.allowed : true,
                restrictionCode: subscriptionAccess?.code || null,
                daysRemaining: subscriptionAccess?.daysRemaining ?? null,
                trialEndAt: snapshot.trialEndAt,
                currentPeriodEnd: snapshot.currentPeriodEnd,
                graceEndAt: snapshot.graceEndAt,
            }
            : undefined,
        memberships: memberships || user.memberships,
    };
}
/**
 * Shared post-authentication resolver for password, Email OTP, and Mobile OTP logins.
 * Handles unified single-identity + multi-company membership selection, VRM preservation,
 * and company-scoped session token issuance without duplicating logic.
 */
async function issueAuthenticatedSessionResponse(params) {
    const { req, res, authMethod, requestedCompanyId, mfaVerified } = params;
    let sessionUser = params.user;
    let memberships = sessionUser.memberships || [];
    if (sessionUser.platformUserId && memberships.length === 0) {
        try {
            memberships = await tenantRepository.getAuthorizedMemberships(sessionUser.platformUserId);
        }
        catch {
            memberships = [];
        }
    }
    // Multi-company membership check: prompt selector ONLY if user has >1 company and none selected yet
    if (!requestedCompanyId &&
        sessionUser.platformUserId &&
        !sessionUser.isPlatformSuperAdmin &&
        memberships.length > 1) {
        const companySelectionToken = authRepository.generateCompanySelectionToken({
            platformUserId: sessionUser.platformUserId,
            email: sessionUser.email,
            authMethod,
        });
        res.status(200).json({
            success: true,
            data: {
                requiresCompanySelection: true,
                companySelectionToken,
                memberships,
                isPlatformSuperAdmin: false,
                platformRole: null,
            },
        });
        return;
    }
    if (requestedCompanyId) {
        const canEnterPlatform = Boolean(sessionUser.isPlatformSuperAdmin && requestedCompanyId === 'platform');
        const authorizedMembership = memberships.find((m) => m.companyId === requestedCompanyId);
        if (!canEnterPlatform && !authorizedMembership) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'MEMBERSHIP_NOT_AUTHORIZED',
                    message: 'You do not have an active membership for the selected company.',
                    details: [],
                },
            });
            return;
        }
        const scopedAccount = await authRepository.findByIdentifier(sessionUser.email, requestedCompanyId);
        if (scopedAccount) {
            sessionUser = scopedAccount;
        }
        else if (authorizedMembership) {
            sessionUser = {
                ...sessionUser,
                company_id: authorizedMembership.companyId,
                membershipId: authorizedMembership.membershipId,
                role: authorizedMembership.role,
                employeeId: authorizedMembership.employeeCode || sessionUser.employeeId,
                isGrandfathered: authorizedMembership.isGrandfathered,
            };
        }
    }
    let entitlementSnapshot = null;
    let subscriptionAccess = null;
    const activeCompanyId = sessionUser.company_id || 'company-a';
    if (activeCompanyId !== 'platform') {
        try {
            entitlementSnapshot = await tenantRepository.getCompanyEntitlementSnapshot(activeCompanyId);
            if (entitlementSnapshot) {
                subscriptionAccess = tenantRepository.evaluateSubscriptionAccess(entitlementSnapshot);
                if (!sessionUser.isPlatformSuperAdmin &&
                    (subscriptionAccess.code === 'COMPANY_ARCHIVED' ||
                        subscriptionAccess.code === 'COMPANY_SUSPENDED' ||
                        subscriptionAccess.effectiveStatus === 'SUSPENDED')) {
                    const isArchived = subscriptionAccess.code === 'COMPANY_ARCHIVED';
                    await auditRepository.recordLog('TENANT_ACCESS_BLOCKED', sessionUser.employeeId, sessionUser.email, {
                        companyId: activeCompanyId,
                        reason: subscriptionAccess.code || subscriptionAccess.effectiveStatus,
                    });
                    res.status(403).json({
                        success: false,
                        error: {
                            code: isArchived ? 'COMPANY_ARCHIVED' : 'COMPANY_SUSPENDED',
                            message: isArchived
                                ? subscriptionAccess.message || 'This company workspace has been archived.'
                                : 'This company account is suspended. All company data is safely preserved. Please contact your BUSINZ administrator to complete payment and reactivate access.',
                            details: [],
                        },
                    });
                    return;
                }
            }
        }
        catch {
            // Safe fallback in isolated tests without SaaS tables
        }
    }
    let superAdminTimeoutMinutes;
    let superAdminTotpEnabled = false;
    if (sessionUser.isPlatformSuperAdmin) {
        try {
            const secRow = await superAdminSecurityService.resolveSuperAdminUserRow(sessionUser.email, sessionUser.platformUserId);
            if (secRow) {
                superAdminTimeoutMinutes = secRow.sessionTimeoutMinutes || 30;
                superAdminTotpEnabled = Boolean(secRow.totpEnabled);
                if (superAdminTotpEnabled && !mfaVerified) {
                    const mfaChallengeToken = issueMfaChallengeToken({
                        userId: secRow.id,
                        email: secRow.email,
                        authMethod,
                    });
                    res.status(200).json({
                        success: true,
                        data: {
                            requiresMfa: true,
                            mfaChallengeToken,
                            email: secRow.email,
                            isPlatformSuperAdmin: true,
                            platformRole: 'PLATFORM_SUPER_ADMIN',
                        },
                    });
                    return;
                }
            }
            else {
                superAdminTimeoutMinutes = 30;
            }
        }
        catch {
            superAdminTimeoutMinutes = 30;
        }
    }
    await authRepository.recordLoginSuccess(sessionUser);
    if (sessionUser.isPlatformSuperAdmin) {
        const ipAddress = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || null;
        await auditRepository
            .recordLog('PLATFORM_SUPER_ADMIN_LOGIN', sessionUser.employeeId || 'EMP-000', sessionUser.email, {
            authMethod,
            ip: ipAddress,
            mfaVerified: Boolean(mfaVerified),
        })
            .catch(() => { });
        await recordSuperAdminAudit({
            actorUserId: sessionUser.platformUserId || null,
            actorEmail: sessionUser.email,
            action: 'SUPER_ADMIN_LOGIN',
            targetEntityType: 'users',
            targetEntityId: sessionUser.platformUserId || sessionUser.email,
            newValues: {
                authMethod,
                mfaVerified: Boolean(mfaVerified || !superAdminTotpEnabled),
                totpEnabled: superAdminTotpEnabled,
                sessionTimeoutMinutes: superAdminTimeoutMinutes || 30,
            },
            reason: mfaVerified ? 'Platform Super Admin signed in with 2FA verification' : 'Platform Super Admin signed in',
            ipAddress,
        });
    }
    const isMobileClient = isMobileClientRequest(req);
    const token = authRepository.generateToken(sessionUser, authMethod, sessionUser.isPlatformSuperAdmin
        ? {
            expiresInOverride: `${superAdminTimeoutMinutes || 30}m`,
            sessionTimeoutMinutes: superAdminTimeoutMinutes || 30,
            mfaVerified: Boolean(mfaVerified || !superAdminTotpEnabled),
        }
        : isMobileClient
            ? { expiresInOverride: '7d' }
            : undefined);
    const superAdminRefreshTtlMs = sessionUser.isPlatformSuperAdmin
        ? Math.max(30, superAdminTimeoutMinutes || 30) * 60 * 1000
        : undefined;
    const refreshSession = await refreshSessionRepository.createSession({
        userId: sessionUser.id,
        platformUserId: sessionUser.platformUserId,
        activeCompanyId,
        membershipId: sessionUser.membershipId,
        employeeCode: sessionUser.employeeId || sessionUser.email,
        authMethod,
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
        ...(superAdminRefreshTtlMs
            ? {
                slidingTtlMs: superAdminRefreshTtlMs,
                absoluteMaxTtlMs: 24 * 60 * 60 * 1000,
            }
            : {}),
    });
    setRefreshCookie(res, refreshSession.refreshToken, refreshSession.expiresAt);
    res.status(200).json({
        success: true,
        data: {
            accessToken: token,
            refreshToken: refreshSession.refreshToken,
            sessionTimeoutMinutes: superAdminTimeoutMinutes,
            user: {
                ...buildSessionUserPayload(sessionUser, entitlementSnapshot, subscriptionAccess, memberships),
                ...(sessionUser.isPlatformSuperAdmin
                    ? { sessionTimeoutMinutes: superAdminTimeoutMinutes || 30, totpEnabled: superAdminTotpEnabled }
                    : {}),
            },
        },
    });
}
export const verifySuperAdminMfa = async (req, res, next) => {
    try {
        const mfaChallengeToken = String(req.body?.mfaChallengeToken || '').trim();
        const code = String(req.body?.code || '').trim();
        if (!mfaChallengeToken || !code) {
            res.status(400).json({
                success: false,
                error: { code: 'INVALID_MFA_INPUT', message: 'Verification code is required.', details: [] },
            });
            return;
        }
        const challenge = verifyMfaChallengeToken(mfaChallengeToken);
        if (!challenge) {
            res.status(401).json({
                success: false,
                error: { code: 'MFA_CHALLENGE_EXPIRED', message: '2FA verification session expired. Please sign in again.', details: [] },
            });
            return;
        }
        const valid = await superAdminSecurityService.verifyUserMfaCode(challenge.email, code, challenge.platformUserId);
        const ipAddress = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || null;
        if (!valid) {
            await recordSuperAdminAudit({
                actorUserId: challenge.platformUserId,
                actorEmail: challenge.email,
                action: 'SUPER_ADMIN_2FA_FAILED',
                targetEntityType: 'users',
                targetEntityId: challenge.platformUserId,
                reason: 'Invalid 2FA verification code entered during login',
                ipAddress,
            });
            res.status(401).json({
                success: false,
                error: { code: 'INVALID_MFA_CODE', message: 'Invalid authenticator or backup code. Please try again.', details: [] },
            });
            return;
        }
        const user = await authRepository.findByIdentifier(challenge.email);
        if (!user || !user.isPlatformSuperAdmin) {
            res.status(401).json({
                success: false,
                error: { code: 'HRMS_TOKEN_INVALID', message: 'Platform Super Admin account not found.', details: [] },
            });
            return;
        }
        await issueAuthenticatedSessionResponse({
            req,
            res,
            user,
            authMethod: challenge.authMethod || 'password',
            mfaVerified: true,
        });
    }
    catch (err) {
        next(err);
    }
};
export const acceptCompanyAdminInvite = async (req, res, next) => {
    try {
        const token = String(req.body?.token || '').trim();
        const newPassword = String(req.body?.password || req.body?.newPassword || '');
        const result = await superAdminSecurityService.acceptCompanyAdminInvite(token, newPassword);
        res.status(200).json({
            success: true,
            message: 'Your password has been set. You can now sign in to your company HRMS workspace.',
            data: result,
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Strictly non-production loopback-only helper to inspect emails captured while
 * DISABLE_OUTBOUND_MESSAGES=true & CAPTURE_LOCAL_EMAILS=true during local verification.
 * Always returns 404 in production or when local capture is not explicitly enabled.
 */
export const getDevCapturedEmails = (req, res) => {
    if (env.NODE_ENV === 'production' || !isLocalEmailCaptureEnabled()) {
        res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Not found', details: [] } });
        return;
    }
    const remoteIp = String(req.ip || req.socket?.remoteAddress || '').trim();
    const isLoopback = remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1';
    if (!isLoopback) {
        res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Loopback access only.', details: [] } });
        return;
    }
    const emailFilter = typeof req.query?.email === 'string' ? req.query.email : undefined;
    res.status(200).json({
        success: true,
        data: getCapturedLocalEmails(emailFilter),
    });
};
export const login = async (req, res, next) => {
    try {
        const validated = loginSchema.parse(req.body);
        const identifier = ('identifier' in validated ? validated.identifier : validated.email).trim();
        const requestedCompanyId = validated.companyId;
        const user = await authRepository.findByIdentifier(identifier, requestedCompanyId);
        if (!user) {
            await auditRepository.recordLog('LOGIN_FAILED', identifier, 'Anonymous', {
                reason: 'User account not found',
            });
            res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_CREDENTIALS',
                    message: 'Invalid email or password',
                    details: [],
                },
            });
            return;
        }
        // Check account active / deactivated / disabled status
        if (user.accountStatus === 'DEACTIVATED' || user.accountStatus === 'DISABLED' || !user.isActive) {
            await auditRepository.recordLog('LOGIN_FAILED', user.employeeId, user.email, {
                reason: `Account ${user.accountStatus.toLowerCase()}`,
            });
            const errorCode = user.accountStatus === 'DISABLED' ? 'ACCOUNT_DISABLED' : 'ACCOUNT_DEACTIVATED';
            res.status(403).json({
                success: false,
                error: {
                    code: errorCode,
                    message: 'Your account has been deactivated. Please contact HR or CEO for reactivation.',
                    details: [],
                },
            });
            return;
        }
        const isMatch = await authRepository.verifyPassword(validated.password, user.passwordHash, user.plainPassword, user.additionalPlainPasswords);
        if (!isMatch) {
            await auditRepository.recordLog('LOGIN_FAILED', user.employeeId, user.email, {
                reason: 'Invalid password',
            });
            res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_CREDENTIALS',
                    message: 'Invalid email or password',
                    details: [],
                },
            });
            return;
        }
        await issueAuthenticatedSessionResponse({
            req,
            res,
            user,
            authMethod: 'password',
            requestedCompanyId,
        });
    }
    catch (err) {
        next(err);
    }
};
export const selectCompany = async (req, res, next) => {
    try {
        const validated = selectCompanySchema.parse(req.body);
        const verified = authRepository.verifyCompanySelectionToken(validated.companySelectionToken);
        if (!verified) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'HRMS_TOKEN_INVALID',
                    message: 'Company selection session expired. Please sign in again.',
                    details: [],
                },
            });
            return;
        }
        const membership = await tenantRepository.findMembershipForUserCompany(verified.platformUserId, validated.companyId);
        if (!membership) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'MEMBERSHIP_NOT_AUTHORIZED',
                    message: 'You do not have an active membership for the requested company.',
                    details: [],
                },
            });
            return;
        }
        const scopedUser = await authRepository.findByIdentifier(verified.email, validated.companyId);
        if (!scopedUser || !scopedUser.isActive || scopedUser.accountStatus !== 'ACTIVE') {
            res.status(403).json({
                success: false,
                error: {
                    code: 'ACCOUNT_DEACTIVATED',
                    message: 'Your membership or account in that company is not active.',
                    details: [],
                },
            });
            return;
        }
        await auditRepository
            .recordLog('COMPANY_SELECTED', scopedUser.employeeId, scopedUser.email, {
            companyId: validated.companyId,
            membershipId: membership.membershipId,
        })
            .catch(() => { });
        await issueAuthenticatedSessionResponse({
            req,
            res,
            user: scopedUser,
            authMethod: verified.authMethod,
            requestedCompanyId: validated.companyId,
        });
    }
    catch (err) {
        next(err);
    }
};
export const switchCompany = async (req, res, next) => {
    try {
        if (!req.user) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'UNAUTHORIZED',
                    message: 'Authentication required',
                    details: [],
                },
            });
            return;
        }
        const validated = switchCompanySchema.parse(req.body);
        const targetCompanyId = validated.companyId.trim();
        const lookupKey = req.user.email || req.user.employeeId || req.user.id;
        const targetAccount = await authRepository.findByIdentifier(lookupKey, targetCompanyId);
        if (!targetAccount || !targetAccount.isActive || targetAccount.accountStatus !== 'ACTIVE') {
            res.status(403).json({
                success: false,
                error: {
                    code: 'MEMBERSHIP_NOT_AUTHORIZED',
                    message: 'You do not have an active membership in the target company.',
                    details: [],
                },
            });
            return;
        }
        await auditRepository
            .recordLog('COMPANY_SWITCHED', targetAccount.employeeId, targetAccount.email, {
            fromCompanyId: req.user.company_id || 'company-a',
            toCompanyId: targetCompanyId,
        })
            .catch(() => { });
        await issueAuthenticatedSessionResponse({
            req,
            res,
            user: targetAccount,
            authMethod: req.user.authMethod || 'password',
            requestedCompanyId: targetCompanyId,
        });
    }
    catch (err) {
        next(err);
    }
};
export const listMyCompanies = async (req, res, next) => {
    try {
        if (!req.user) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'UNAUTHORIZED',
                    message: 'Authentication required',
                    details: [],
                },
            });
            return;
        }
        let memberships = [];
        if (req.user.platformUserId) {
            memberships = await tenantRepository.getAuthorizedMemberships(req.user.platformUserId).catch(() => []);
        }
        else if (req.user.email) {
            const pu = await tenantRepository.findPlatformUserByIdentifier(req.user.email).catch(() => null);
            if (pu) {
                memberships = await tenantRepository.getAuthorizedMemberships(pu.id).catch(() => []);
            }
        }
        res.status(200).json({
            success: true,
            data: {
                activeCompanyId: req.tenant?.companyId || req.user.company_id || 'company-a',
                isPlatformSuperAdmin: Boolean(req.user.isPlatformSuperAdmin),
                platformRole: req.user.platformRole || null,
                memberships,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
export const changePassword = async (req, res, next) => {
    try {
        if (!req.user) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'UNAUTHORIZED',
                    message: 'Authentication required',
                    details: [],
                },
            });
            return;
        }
        const validated = changePasswordSchema.parse(req.body);
        const result = await authRepository.changePassword(req.user.email || req.user.employeeId || '', validated.currentPassword, validated.newPassword, req.user.email);
        if (!result.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'PASSWORD_CHANGE_FAILED',
                    message: result.message || 'Failed to update password',
                    details: [],
                },
            });
            return;
        }
        const updatedUser = await authRepository.findByIdentifier(req.user.email || req.user.employeeId || req.user.id || '', req.user.company_id);
        if (!updatedUser) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'SESSION_REFRESH_FAILED',
                    message: 'Password changed. Please sign in again.',
                    details: [],
                },
            });
            return;
        }
        // Dispatch password-change notification email asynchronously using existing SMTP service
        if (updatedUser.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(updatedUser.email)) {
            void sendPasswordChangedNotificationEmail({
                to: updatedUser.email,
                employeeName: updatedUser.name,
                employeeCode: updatedUser.employeeId,
                companyId: updatedUser.company_id,
            }).catch(() => { });
        }
        const accessToken = authRepository.generateToken(updatedUser, 'password', !updatedUser.isPlatformSuperAdmin && isMobileClientRequest(req) ? { expiresInOverride: '7d' } : undefined);
        const refreshSession = await refreshSessionRepository.createSession({
            userId: updatedUser.id,
            platformUserId: updatedUser.platformUserId,
            activeCompanyId: updatedUser.company_id,
            membershipId: updatedUser.membershipId,
            employeeCode: updatedUser.employeeId || updatedUser.email,
            authMethod: 'password',
            userAgent: req.headers['user-agent'],
            ipAddress: req.ip,
        });
        setRefreshCookie(res, refreshSession.refreshToken, refreshSession.expiresAt);
        res.status(200).json({
            success: true,
            message: 'Password updated successfully. You may now access the full dashboard.',
            data: { accessToken, refreshToken: refreshSession.refreshToken },
        });
    }
    catch (err) {
        next(err);
    }
};
export const me = async (req, res, next) => {
    try {
        if (!req.user) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'UNAUTHORIZED',
                    message: 'Authentication required',
                    details: [],
                },
            });
            return;
        }
        // Hydrate fresh authoritative attendanceMethod & active SaaS tenant context from PostgreSQL
        const identifier = req.user.employeeId || req.user.email || req.user.id;
        const activeCompanyId = req.tenant?.companyId || req.user.company_id || 'company-a';
        const liveAccount = identifier
            ? await authRepository.findByIdentifier(identifier, activeCompanyId).catch(() => null)
            : null;
        let entitlementSnapshot = null;
        let subscriptionAccess = null;
        let memberships = liveAccount?.memberships;
        if (activeCompanyId !== 'platform') {
            entitlementSnapshot = await tenantRepository.getCompanyEntitlementSnapshot(activeCompanyId).catch(() => null);
            if (entitlementSnapshot) {
                subscriptionAccess = tenantRepository.evaluateSubscriptionAccess(entitlementSnapshot);
            }
        }
        const resolvedPlatformUserId = liveAccount?.platformUserId || req.user.platformUserId;
        if (!memberships && resolvedPlatformUserId) {
            memberships = await tenantRepository.getAuthorizedMemberships(resolvedPlatformUserId).catch(() => undefined);
        }
        const hydratedUser = buildSessionUserPayload({ ...req.user, ...(liveAccount || {}) }, entitlementSnapshot, subscriptionAccess, memberships);
        let superAdminTimeoutMinutes;
        if (req.user.isPlatformSuperAdmin) {
            const secRow = await superAdminSecurityService.resolveSuperAdminUserRow(req.user.email, req.user.platformUserId).catch(() => null);
            superAdminTimeoutMinutes = secRow?.sessionTimeoutMinutes || req.user.sessionTimeoutMinutes || 30;
        }
        res.status(200).json({
            success: true,
            data: {
                ...req.user,
                ...hydratedUser,
                ...(req.user.isPlatformSuperAdmin ? { sessionTimeoutMinutes: superAdminTimeoutMinutes } : {}),
                ...(liveAccount
                    ? {
                        attendanceMethod: liveAccount.attendanceMethod || 'Face Attendance',
                        canonicalAttendanceMethod: liveAccount.canonicalAttendanceMethod || 'FACE_ATTENDANCE',
                        avatarUrl: liveAccount.avatarUrl || null,
                        avatar: liveAccount.avatarUrl || null,
                    }
                    : {}),
            },
        });
    }
    catch (err) {
        next(err);
    }
};
const MAX_SELF_AVATAR_BYTES = 2 * 1024 * 1024; // 2 MB decoded image cap
const VALID_AVATAR_DATA_URI = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\r\n]+)$/i;
/**
 * Self-service endpoint allowing any authenticated employee (Employee, Accounts,
 * Manager, HR, or CEO) to upload or clear their own profile photo.
 * Strictly tenant-scoped to the caller's own employee record inside PostgreSQL.
 */
export const updateMyAvatar = async (req, res, next) => {
    try {
        if (!req.user) {
            res.status(401).json({
                success: false,
                error: { code: 'UNAUTHORIZED', message: 'Authentication required', details: [] },
            });
            return;
        }
        const rawInput = req.body?.avatarUrl ?? req.body?.avatar ?? null;
        let normalizedAvatar = null;
        if (rawInput !== null && rawInput !== undefined && String(rawInput).trim() !== '') {
            const candidate = String(rawInput).trim();
            const match = candidate.match(VALID_AVATAR_DATA_URI);
            if (!match) {
                res.status(400).json({
                    success: false,
                    error: {
                        code: 'INVALID_AVATAR_IMAGE',
                        message: 'Profile photo must be a valid JPEG, PNG, or WebP image.',
                        details: [],
                    },
                });
                return;
            }
            const base64Clean = match[2].replace(/\s+/g, '');
            const decodedBytes = Buffer.from(base64Clean, 'base64').byteLength;
            if (decodedBytes <= 0 || decodedBytes > MAX_SELF_AVATAR_BYTES) {
                res.status(400).json({
                    success: false,
                    error: {
                        code: 'AVATAR_TOO_LARGE',
                        message: 'Profile photo exceeds the 2 MB limit. Please choose a smaller image.',
                        details: [],
                    },
                });
                return;
            }
            const mimeSubtype = match[1].toLowerCase() === 'jpg' ? 'jpeg' : match[1].toLowerCase();
            normalizedAvatar = `data:image/${mimeSubtype};base64,${base64Clean}`;
        }
        const activeCompanyId = req.tenant?.companyId || req.user.company_id || 'company-a';
        const updated = await authRepository.updateSelfAvatar({
            userId: req.user.id,
            employeeId: req.user.employeeId,
            email: req.user.email,
            companyId: activeCompanyId,
            avatarUrl: normalizedAvatar,
        });
        if (!updated) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'EMPLOYEE_PROFILE_NOT_FOUND',
                    message: 'Your employee profile record could not be found in this workspace.',
                    details: [],
                },
            });
            return;
        }
        res.status(200).json({
            success: true,
            data: {
                employeeId: updated.employeeCode,
                avatarUrl: updated.avatarUrl,
                avatar: updated.avatarUrl,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Rotates a valid refresh token (from HttpOnly cookie or request body) into a fresh
 * short-lived access JWT while safely tolerating simultaneous multi-tab refresh races.
 */
export const refreshSession = async (req, res, next) => {
    try {
        const incoming = getIncomingRefreshTokenDetails(req);
        const incomingToken = incoming.token;
        if (!incomingToken) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'REFRESH_TOKEN_MISSING',
                    message: 'Your session has expired. Please sign in again.',
                    details: [],
                },
            });
            return;
        }
        const isMobile = isMobileClientRequest(req);
        const usePersistentRenewal = isMobile || incoming.source === 'body';
        let rotated;
        try {
            rotated = usePersistentRenewal
                ? await refreshSessionRepository.renewSession(incomingToken, {
                    userAgent: req.headers['user-agent'],
                    ipAddress: req.ip,
                })
                : await refreshSessionRepository.rotateSession(incomingToken, {
                    userAgent: req.headers['user-agent'],
                    ipAddress: req.ip,
                });
        }
        catch (dbErr) {
            console.error('[authController.refreshSession] Transient DB error:', dbErr instanceof Error ? dbErr.message : dbErr);
            res.status(503).json({
                success: false,
                error: {
                    code: 'AUTH_SERVICE_TEMPORARILY_UNAVAILABLE',
                    message: 'Unable to refresh session right now. Please retry shortly.',
                    details: [],
                },
            });
            return;
        }
        if ((rotated.status !== 'ROTATED' &&
            rotated.status !== 'RENEWED' &&
            rotated.status !== 'GRACE_REUSED') ||
            !rotated.session) {
            clearRefreshCookie(res);
            const code = rotated.status === 'EXPIRED'
                ? 'REFRESH_TOKEN_EXPIRED'
                : rotated.status === 'REPLAY_DETECTED' || rotated.status === 'REVOKED'
                    ? 'HRMS_TOKEN_REVOKED'
                    : 'REFRESH_TOKEN_INVALID';
            res.status(401).json({
                success: false,
                error: {
                    code,
                    message: 'Your session has expired or was signed out. Please sign in again.',
                    details: [],
                },
            });
            return;
        }
        let user;
        try {
            const targetCompanyId = rotated.session.activeCompanyId || undefined;
            const lookupId = rotated.session.platformUserId || rotated.session.employeeCode;
            user = await runWithTenantContext(targetCompanyId && targetCompanyId !== 'platform' ? targetCompanyId : 'company-a', targetCompanyId === 'platform' || !targetCompanyId, async () => {
                const primary = await authRepository.findByIdentifier(lookupId, targetCompanyId);
                if (primary)
                    return primary;
                if (rotated.session?.platformUserId && rotated.session?.employeeCode) {
                    return authRepository.findByIdentifier(rotated.session.employeeCode, targetCompanyId);
                }
                return null;
            });
        }
        catch (dbErr) {
            console.error('[authController.refreshSession] Transient user lookup error:', dbErr instanceof Error ? dbErr.message : dbErr);
            res.status(503).json({
                success: false,
                error: {
                    code: 'AUTH_SERVICE_TEMPORARILY_UNAVAILABLE',
                    message: 'Unable to verify account right now. Please retry shortly.',
                    details: [],
                },
            });
            return;
        }
        if (!user || !user.isActive || user.accountStatus === 'DEACTIVATED' || user.accountStatus === 'DISABLED') {
            if (rotated.session.activeCompanyId) {
                await refreshSessionRepository.revokeByRawToken(rotated.newRefreshToken || incomingToken);
            }
            else {
                await refreshSessionRepository.revokeAllForUser(rotated.session.employeeCode);
            }
            clearRefreshCookie(res);
            res.status(401).json({
                success: false,
                error: {
                    code: 'ACCOUNT_DEACTIVATED',
                    message: 'Your account is unavailable or has been deactivated. Please contact HR.',
                    details: [],
                },
            });
            return;
        }
        const activeCompanyId = user.company_id || rotated.session.activeCompanyId || 'company-a';
        const entitlementSnapshot = activeCompanyId !== 'platform'
            ? await tenantRepository.getCompanyEntitlementSnapshot(activeCompanyId).catch(() => null)
            : null;
        const subscriptionAccess = entitlementSnapshot
            ? tenantRepository.evaluateSubscriptionAccess(entitlementSnapshot)
            : null;
        if (!user.isPlatformSuperAdmin &&
            subscriptionAccess &&
            (subscriptionAccess.code === 'COMPANY_ARCHIVED' ||
                subscriptionAccess.code === 'COMPANY_SUSPENDED' ||
                subscriptionAccess.effectiveStatus === 'SUSPENDED')) {
            const isArchived = subscriptionAccess.code === 'COMPANY_ARCHIVED';
            res.status(403).json({
                success: false,
                error: {
                    code: isArchived ? 'COMPANY_ARCHIVED' : 'COMPANY_SUSPENDED',
                    message: isArchived
                        ? subscriptionAccess.message || 'This company workspace has been archived.'
                        : 'This company account is suspended. Please contact your BUSINZ administrator.',
                    details: [],
                },
            });
            return;
        }
        let superAdminTimeoutMinutes;
        if (user.isPlatformSuperAdmin) {
            const secRow = await superAdminSecurityService.resolveSuperAdminUserRow(user.email, user.platformUserId).catch(() => null);
            superAdminTimeoutMinutes = secRow?.sessionTimeoutMinutes || 30;
        }
        const accessToken = authRepository.generateToken(user, rotated.session.authMethod || 'password', user.isPlatformSuperAdmin
            ? {
                expiresInOverride: `${superAdminTimeoutMinutes || 30}m`,
                sessionTimeoutMinutes: superAdminTimeoutMinutes || 30,
            }
            : isMobile
                ? { expiresInOverride: '7d' }
                : undefined);
        if ((rotated.status === 'ROTATED' || rotated.status === 'RENEWED') && rotated.newRefreshToken && rotated.newExpiresAt) {
            setRefreshCookie(res, rotated.newRefreshToken, rotated.newExpiresAt);
        }
        res.status(200).json({
            success: true,
            data: {
                accessToken,
                ...((rotated.status === 'ROTATED' || rotated.status === 'RENEWED') && rotated.newRefreshToken
                    ? { refreshToken: rotated.newRefreshToken }
                    : {}),
                user: {
                    ...buildSessionUserPayload(user, entitlementSnapshot, subscriptionAccess, user.memberships),
                    ...(user.isPlatformSuperAdmin ? { sessionTimeoutMinutes: superAdminTimeoutMinutes || 30 } : {}),
                },
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Explicit user logout: revokes server-side refresh session family and clears HttpOnly cookie.
 */
export const logout = async (req, res, next) => {
    try {
        const incomingToken = getIncomingRefreshToken(req);
        if (incomingToken) {
            await refreshSessionRepository.revokeByRawToken(incomingToken);
        }
        if (req.user?.employeeId) {
            await auditRepository.recordLog('LOGOUT', req.user.employeeId, req.user.email, { ip: req.ip }).catch(() => { });
        }
        clearRefreshCookie(res);
        res.status(200).json({
            success: true,
            message: 'Signed out cleanly.',
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * REQUIREMENT 1: Initiates the Forgot Password flow.
 * - Generates single-use 6-digit OTP using crypto.randomInt
 * - Hashes OTP with bcrypt (never stores or logs plaintext OTP)
 * - 5-minute expiry
 * - Invalidates previous unused OTPs on resend
 * - Enforces request rate limits
 * - Returns generic response for unknown accounts to prevent enumeration
 * - Never exposes raw OTP in the HTTP response
 */
export const forgotPassword = async (req, res, next) => {
    try {
        const validated = forgotPasswordSchema.parse(req.body);
        const identifier = validated.email_or_employee_id.trim();
        // Generic message to prevent account enumeration
        const genericSuccessMessage = 'If an active account matches your details, a verification code has been sent to the registered email address.';
        const user = await authRepository.findByIdentifier(identifier);
        if (!user || user.accountStatus === 'DEACTIVATED' || user.accountStatus === 'DISABLED' || !user.isActive) {
            await auditRepository.recordLog('FORGOT_PASSWORD_ATTEMPT', identifier, 'Anonymous', {
                reason: 'User not found or deactivated',
                ip: req.ip,
            });
            res.status(200).json({
                success: true,
                message: genericSuccessMessage,
                data: {
                    expiresInSeconds: OTP_EXPIRY_SECONDS,
                    resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
                },
            });
            return;
        }
        // Check rate limit: Max 3 requests within 15 minutes
        const recentCount = await passwordResetRepository.countRecentRequests(user.employeeId, OTP_RATE_WINDOW_MINUTES, 'password_reset', user.company_id || 'company-a');
        if (recentCount >= MAX_OTP_REQUESTS_PER_WINDOW) {
            await auditRepository.recordLog('FORGOT_PASSWORD_RATE_LIMITED', user.employeeId, user.email || 'unknown', {
                recentCount,
                ip: req.ip,
            });
            res.status(429).json({
                success: false,
                error: {
                    code: 'RATE_LIMITED',
                    message: 'Too many OTP requests. Please wait 15 minutes before requesting another verification code.',
                },
            });
            return;
        }
        // Check if employee has a valid registered email address
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!user.email || !emailRegex.test(user.email.trim())) {
            await auditRepository.recordLog('FORGOT_PASSWORD_NO_EMAIL', user.employeeId, 'System', {
                reason: 'No valid registered email address',
            });
            res.status(400).json({
                success: false,
                error: {
                    code: 'NO_REGISTERED_EMAIL',
                    message: 'No registered email address is linked to this employee account. Please contact HR.',
                },
            });
            return;
        }
        // Generate cryptographically secure 6-digit OTP
        const rawOtp = crypto.randomInt(100000, 1000000).toString();
        const otpHash = await bcrypt.hash(rawOtp, 10);
        const expiresAt = new Date(Date.now() + OTP_EXPIRY_MS); // 5 minutes
        // Store in password_resets table (automatically invalidates prior active OTPs for this employee)
        const userCompanyId = user.company_id || 'company-a';
        const createdReset = await passwordResetRepository.createResetRecord({
            employeeId: user.employeeId,
            otpHash,
            expiresAt,
            purpose: 'password_reset',
            companyId: userCompanyId,
        });
        // Dispatch email via existing configured SMTP service
        const emailResult = await sendPasswordResetOtpEmail({
            to: user.email,
            employeeName: user.name,
            employeeCode: user.employeeId,
            otp: rawOtp,
            companyId: userCompanyId,
            purpose: 'PASSWORD_RESET',
        });
        if (emailResult.status === 'FAILED') {
            await passwordResetRepository.rollbackFailedDispatch(createdReset.id, userCompanyId);
            await auditRepository.recordLog('FORGOT_PASSWORD_ATTEMPT', user.employeeId, user.email, {
                reason: 'SMTP delivery failed',
                ip: req.ip,
            });
            res.status(503).json({
                success: false,
                error: {
                    code: 'SMTP_DELIVERY_FAILED',
                    message: 'Unable to send verification email at this time. Please try again shortly or contact HR.',
                },
            });
            return;
        }
        await auditRepository.recordLog('PASSWORD_RESET_OTP_SENT', user.employeeId, user.email, {
            expiresAt: expiresAt.toISOString(),
            ip: req.ip,
        });
        res.status(200).json({
            success: true,
            message: genericSuccessMessage,
            data: {
                expiresInSeconds: OTP_EXPIRY_SECONDS,
                resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Verifies the 6-digit password reset OTP.
 * Validates attempt count (< 5) and expiration (5 minutes).
 * On success, marks OTP used and issues a single-use 10-minute reset authorization token.
 */
export const verifyResetOtp = async (req, res, next) => {
    try {
        const validated = verifyResetOtpSchema.parse(req.body);
        const identifier = validated.email_or_employee_id.trim();
        const otp = validated.otp.trim();
        const user = await authRepository.findByIdentifier(identifier);
        if (!user || !user.isActive || user.accountStatus === 'DEACTIVATED' || user.accountStatus === 'DISABLED') {
            res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_OTP',
                    message: 'Invalid or expired verification code.',
                },
            });
            return;
        }
        const userCompanyId = user.company_id || 'company-a';
        const resetRecord = await passwordResetRepository.getLatestActiveReset(user.employeeId, 'password_reset', userCompanyId);
        if (!resetRecord) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_OTP',
                    message: 'Invalid or expired verification code.',
                },
            });
            return;
        }
        // Check expiry (5 minutes)
        if (new Date() > resetRecord.expiresAt) {
            await passwordResetRepository.markAsUsed(resetRecord.id, userCompanyId);
            res.status(400).json({
                success: false,
                error: {
                    code: 'OTP_EXPIRED',
                    message: 'Verification code has expired. Please request a new code.',
                },
            });
            return;
        }
        // Check attempt limit (max 5)
        if (resetRecord.attemptCount >= MAX_OTP_ATTEMPTS) {
            await passwordResetRepository.markAsUsed(resetRecord.id, userCompanyId);
            res.status(400).json({
                success: false,
                error: {
                    code: 'MAX_ATTEMPTS_EXCEEDED',
                    message: 'Maximum verification attempts exceeded. Please request a new code.',
                },
            });
            return;
        }
        // Compare OTP hash using bcrypt
        const isMatch = await bcrypt.compare(otp, resetRecord.otpHash);
        if (!isMatch) {
            const attempts = await passwordResetRepository.incrementAttempt(resetRecord.id, userCompanyId);
            if (attempts >= MAX_OTP_ATTEMPTS) {
                await passwordResetRepository.markAsUsed(resetRecord.id, userCompanyId);
            }
            await auditRepository.recordLog('PASSWORD_RESET_OTP_FAILED', user.employeeId, user.email, {
                attempt: attempts,
                ip: req.ip,
            });
            res.status(400).json({
                success: false,
                error: {
                    code: attempts >= MAX_OTP_ATTEMPTS ? 'MAX_ATTEMPTS_EXCEEDED' : 'INVALID_OTP',
                    message: attempts >= MAX_OTP_ATTEMPTS
                        ? 'Maximum verification attempts exceeded. Please request a new code.'
                        : 'Invalid or expired verification code.',
                    remainingAttempts: Math.max(0, MAX_OTP_ATTEMPTS - attempts),
                },
            });
            return;
        }
        // Atomically mark OTP used to prevent replay attacks
        const wasMarked = await passwordResetRepository.markAsUsed(resetRecord.id, userCompanyId);
        if (!wasMarked) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_OTP',
                    message: 'This verification code has already been used.',
                },
            });
            return;
        }
        const resetToken = passwordResetRepository.generateResetToken(user.employeeId, user.email, resetRecord.id);
        await auditRepository.recordLog('PASSWORD_RESET_OTP_VERIFIED', user.employeeId, user.email, {
            ip: req.ip,
        });
        res.status(200).json({
            success: true,
            message: 'Verification code verified successfully. You may now set a new password.',
            data: {
                resetToken,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Resets employee password using the single-use verified reset_token.
 * - Hashes password with bcrypt (cost 12)
 * - Consumes reset_token so it cannot be replayed
 * - Increments tokenVersion to revoke existing sessions
 * - Sends password-change notification email via existing SMTP service
 */
export const resetPassword = async (req, res, next) => {
    try {
        const validated = resetPasswordSchema.parse(req.body);
        const { reset_token, new_password } = validated;
        const tokenPayload = passwordResetRepository.verifyResetToken(reset_token);
        if (!tokenPayload) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_RESET_TOKEN',
                    message: 'Your password reset authorization has expired or was already used. Please request a new verification code.',
                },
            });
            return;
        }
        const user = await authRepository.findByIdentifier(tokenPayload.employeeId);
        if (!user || !user.isActive || user.accountStatus === 'DEACTIVATED' || user.accountStatus === 'DISABLED') {
            res.status(404).json({
                success: false,
                error: {
                    code: 'USER_NOT_FOUND',
                    message: 'Active employee account not found.',
                },
            });
            return;
        }
        // Consume single-use reset authorization token
        const consumed = passwordResetRepository.consumeResetToken(tokenPayload.resetId);
        if (!consumed) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_RESET_TOKEN',
                    message: 'This password reset authorization has already been used.',
                },
            });
            return;
        }
        // Update password securely, scrub legacy plaintext fields, and increment tokenVersion to revoke sessions
        const resetCompanyId = user.company_id || 'company-a';
        await runWithTenantContext(resetCompanyId, false, () => authRepository.updatePasswordDirectly(user.employeeId, new_password, user.email));
        // Send password-change notification email via existing SMTP service
        if (user.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email)) {
            const notifResult = await sendPasswordChangedNotificationEmail({
                to: user.email,
                employeeName: user.name,
                employeeCode: user.employeeId,
                companyId: user.company_id,
            });
            await auditRepository.recordLog('PASSWORD_CHANGE_NOTIFICATION_SENT', user.employeeId, user.email, {
                status: notifResult.status,
            });
        }
        res.status(200).json({
            success: true,
            message: 'Password reset successfully. Please sign in with your new password.',
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * REQUIREMENT 2: Optional Passwordless Email OTP Login — Request OTP
 * - Sends single-use 5-minute OTP to registered active user email (all roles including CEO, HR, Accounts)
 * - Uses generic response for unknown emails to prevent enumeration
 */
export const requestEmailOtpLogin = async (req, res, next) => {
    try {
        const validated = emailOtpLoginRequestSchema.parse(req.body);
        const email = validated.email.trim().toLowerCase();
        const genericMessage = 'If an active account matches this email, a one-time sign-in code has been sent.';
        const user = await authRepository.findByIdentifier(email);
        if (!user || !user.isActive || user.accountStatus === 'DEACTIVATED' || user.accountStatus === 'DISABLED') {
            await auditRepository.recordLog('EMAIL_OTP_LOGIN_REQUESTED', email, 'Anonymous', {
                reason: 'Account not found or inactive',
                ip: req.ip,
            });
            res.status(200).json({
                success: true,
                message: genericMessage,
                data: {
                    expiresInSeconds: OTP_EXPIRY_SECONDS,
                    resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
                },
            });
            return;
        }
        const recentCount = await passwordResetRepository.countRecentRequests(user.employeeId, OTP_RATE_WINDOW_MINUTES, 'email_otp_login');
        if (recentCount >= MAX_OTP_REQUESTS_PER_WINDOW) {
            await auditRepository.recordLog('FORGOT_PASSWORD_RATE_LIMITED', user.employeeId, user.email, {
                flow: 'email_otp_login',
                recentCount,
                ip: req.ip,
            });
            res.status(429).json({
                success: false,
                error: {
                    code: 'RATE_LIMITED',
                    message: 'Too many OTP requests. Please wait 15 minutes before requesting another code.',
                },
            });
            return;
        }
        const rawOtp = crypto.randomInt(100000, 1000000).toString();
        const otpHash = await bcrypt.hash(rawOtp, 10);
        const expiresAt = new Date(Date.now() + OTP_EXPIRY_MS);
        const otpCompanyId = user.company_id || 'company-a';
        const createdRecord = await passwordResetRepository.createResetRecord({
            employeeId: user.employeeId,
            otpHash,
            expiresAt,
            purpose: 'email_otp_login',
            companyId: otpCompanyId,
        });
        const emailResult = await sendEmailLoginOtpEmail({
            to: user.email,
            employeeName: user.name,
            employeeCode: user.employeeId,
            otp: rawOtp,
            companyId: otpCompanyId,
        });
        if (emailResult.status === 'FAILED') {
            await passwordResetRepository.rollbackFailedDispatch(createdRecord.id, otpCompanyId);
            res.status(503).json({
                success: false,
                error: {
                    code: 'SMTP_DELIVERY_FAILED',
                    message: 'Unable to send sign-in verification email at this time. Please use password sign-in.',
                },
            });
            return;
        }
        await auditRepository.recordLog('EMAIL_OTP_LOGIN_REQUESTED', user.employeeId, user.email, {
            expiresAt: expiresAt.toISOString(),
            ip: req.ip,
        });
        res.status(200).json({
            success: true,
            message: genericMessage,
            data: {
                expiresInSeconds: OTP_EXPIRY_SECONDS,
                resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * REQUIREMENT 2: Optional Passwordless Email OTP Login — Verify OTP & Create Session
 */
export const verifyEmailOtpLogin = async (req, res, next) => {
    try {
        const validated = emailOtpLoginVerifySchema.parse(req.body);
        const email = validated.email.trim().toLowerCase();
        const otp = validated.otp.trim();
        const user = await authRepository.findByIdentifier(email);
        if (!user || !user.isActive || user.accountStatus === 'DEACTIVATED' || user.accountStatus === 'DISABLED') {
            res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_OTP',
                    message: 'Invalid or expired verification code.',
                },
            });
            return;
        }
        const otpVerifyCompanyId = user.company_id || 'company-a';
        const resetRecord = await passwordResetRepository.getLatestActiveReset(user.employeeId, 'email_otp_login', otpVerifyCompanyId);
        if (!resetRecord) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_OTP',
                    message: 'Invalid or expired verification code.',
                },
            });
            return;
        }
        if (new Date() > resetRecord.expiresAt) {
            await passwordResetRepository.markAsUsed(resetRecord.id, otpVerifyCompanyId);
            res.status(401).json({
                success: false,
                error: {
                    code: 'OTP_EXPIRED',
                    message: 'Verification code has expired. Please request a new code.',
                },
            });
            return;
        }
        if (resetRecord.attemptCount >= MAX_OTP_ATTEMPTS) {
            await passwordResetRepository.markAsUsed(resetRecord.id, otpVerifyCompanyId);
            res.status(401).json({
                success: false,
                error: {
                    code: 'MAX_ATTEMPTS_EXCEEDED',
                    message: 'Maximum verification attempts exceeded. Please request a new code.',
                },
            });
            return;
        }
        const isMatch = await bcrypt.compare(otp, resetRecord.otpHash);
        if (!isMatch) {
            const attempts = await passwordResetRepository.incrementAttempt(resetRecord.id, otpVerifyCompanyId);
            if (attempts >= MAX_OTP_ATTEMPTS) {
                await passwordResetRepository.markAsUsed(resetRecord.id, otpVerifyCompanyId);
            }
            await auditRepository.recordLog('EMAIL_OTP_LOGIN_FAILED', user.employeeId, user.email, {
                attempt: attempts,
                ip: req.ip,
            });
            res.status(401).json({
                success: false,
                error: {
                    code: attempts >= MAX_OTP_ATTEMPTS ? 'MAX_ATTEMPTS_EXCEEDED' : 'INVALID_OTP',
                    message: 'Invalid or expired verification code.',
                    remainingAttempts: Math.max(0, MAX_OTP_ATTEMPTS - attempts),
                },
            });
            return;
        }
        const wasMarked = await passwordResetRepository.markAsUsed(resetRecord.id, otpVerifyCompanyId);
        if (!wasMarked) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_OTP',
                    message: 'This verification code has already been used.',
                },
            });
            return;
        }
        await auditRepository.recordLog('EMAIL_OTP_LOGIN_VERIFIED', user.employeeId, user.email, {
            ip: req.ip,
        });
        await issueAuthenticatedSessionResponse({
            req,
            res,
            user,
            authMethod: 'email_otp',
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Public OTP capability discovery endpoint for Login screen (exposes no credentials).
 */
export const getOtpAuthConfig = async (_req, res, next) => {
    try {
        const smsStatus = await smsOtpService.getPublicStatus('company-a');
        res.status(200).json({
            success: true,
            data: {
                emailOtpEnabled: true,
                mobileOtpEnabled: smsStatus.mobileOtpEnabled,
                dltCompliant: smsStatus.dltCompliant,
                mobileOtpStatusMessage: smsStatus.statusMessage,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * REQUIREMENT 3: Mobile Number OTP Login — Request OTP
 * - Disabled until a real DLT-compliant SMS provider is configured & verified
 * - Normalizes mobile number to E.164 format (+91...)
 * - Rejects duplicate mobile numbers across employees
 * - Never creates a new employee account from an unknown mobile number
 * - Enforces privileged role protection
 */
export const requestMobileOtpLogin = async (req, res, next) => {
    try {
        const validated = mobileOtpLoginRequestSchema.parse(req.body);
        const normalizedPhone = normalizeMobileToE164(validated.mobile_number);
        if (!normalizedPhone) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_MOBILE_NUMBER',
                    message: 'Please enter a valid 10-digit mobile number or E.164 formatted number (+91...).',
                },
            });
            return;
        }
        // Check whether a real, DLT-compliant SMS provider is configured & enabled
        const smsStatus = await smsOtpService.getPublicStatus('company-a');
        if (!smsStatus.mobileOtpEnabled) {
            await auditRepository.recordLog('MOBILE_OTP_PROVIDER_UNAVAILABLE', normalizedPhone, 'Anonymous', {
                ip: req.ip,
            });
            res.status(503).json({
                success: false,
                error: {
                    code: 'MOBILE_OTP_UNAVAILABLE',
                    message: 'Mobile OTP login is currently disabled until an authorized Indian DLT-compliant SMS provider is configured and tested.',
                },
            });
            return;
        }
        const lookup = await authRepository.findByMobileNumber(normalizedPhone);
        if (lookup.status === 'DUPLICATE') {
            await auditRepository.recordLog('MOBILE_OTP_DUPLICATE_NUMBER', normalizedPhone, 'System', {
                ip: req.ip,
            });
            res.status(409).json({
                success: false,
                error: {
                    code: 'DUPLICATE_MOBILE_NUMBER',
                    message: 'This mobile number is linked to multiple employee records. For security, please sign in using your Email or Employee ID.',
                },
            });
            return;
        }
        const genericSmsMessage = 'If an active employee account is linked to this verified mobile number, an SMS verification code has been sent.';
        if (lookup.status === 'NOT_FOUND' || !lookup.user) {
            // Never create an employee account from an unknown mobile number; return generic response
            await auditRepository.recordLog('MOBILE_OTP_LOGIN_FAILED', normalizedPhone, 'Anonymous', {
                reason: 'Unknown mobile number',
                ip: req.ip,
            });
            res.status(200).json({
                success: true,
                message: genericSmsMessage,
                data: {
                    normalizedMobile: normalizedPhone,
                    expiresInSeconds: OTP_EXPIRY_SECONDS,
                    resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
                },
            });
            return;
        }
        const user = lookup.user;
        if (isPrivilegedRole(user)) {
            await auditRepository.recordLog('EMAIL_OTP_PRIVILEGED_BLOCKED', user.employeeId, normalizedPhone, {
                role: user.role,
                channel: 'mobile_otp',
                ip: req.ip,
            });
            res.status(403).json({
                success: false,
                error: {
                    code: 'PRIVILEGED_MFA_REQUIRED',
                    message: 'Privileged accounts (CEO, HR, Accounts, Admin) require standard password authentication and cannot use passwordless OTP sign-in.',
                },
            });
            return;
        }
        const mobileCompanyId = user.company_id || 'company-a';
        const recentCount = await passwordResetRepository.countRecentRequests(user.employeeId, OTP_RATE_WINDOW_MINUTES, 'mobile_otp_login', mobileCompanyId);
        if (recentCount >= MAX_OTP_REQUESTS_PER_WINDOW) {
            res.status(429).json({
                success: false,
                error: {
                    code: 'RATE_LIMITED',
                    message: 'Too many OTP requests. Please wait 15 minutes before requesting another code.',
                },
            });
            return;
        }
        const rawOtp = crypto.randomInt(100000, 1000000).toString();
        const otpHash = await bcrypt.hash(rawOtp, 10);
        const expiresAt = new Date(Date.now() + OTP_EXPIRY_MS);
        const createdRecord = await passwordResetRepository.createResetRecord({
            employeeId: user.employeeId,
            otpHash,
            expiresAt,
            purpose: 'mobile_otp_login',
            companyId: mobileCompanyId,
        });
        const smsResult = await smsOtpService.sendSmsOtp({
            companyId: mobileCompanyId,
            toE164: normalizedPhone,
            otp: rawOtp,
            employeeCode: user.employeeId,
        });
        if (smsResult.status === 'FAILED') {
            await passwordResetRepository.rollbackFailedDispatch(createdRecord.id, mobileCompanyId);
            res.status(503).json({
                success: false,
                error: {
                    code: 'SMS_DELIVERY_FAILED',
                    message: smsResult.error || 'Unable to deliver SMS verification code at this time.',
                },
            });
            return;
        }
        await auditRepository.recordLog('MOBILE_OTP_LOGIN_REQUESTED', user.employeeId, normalizedPhone, {
            expiresAt: expiresAt.toISOString(),
            ip: req.ip,
        });
        res.status(200).json({
            success: true,
            message: genericSmsMessage,
            data: {
                normalizedMobile: normalizedPhone,
                expiresInSeconds: OTP_EXPIRY_SECONDS,
                resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * REQUIREMENT 3: Mobile Number OTP Login — Verify OTP & Create Session
 */
export const verifyMobileOtpLogin = async (req, res, next) => {
    try {
        const validated = mobileOtpLoginVerifySchema.parse(req.body);
        const normalizedPhone = normalizeMobileToE164(validated.mobile_number);
        const otp = validated.otp.trim();
        if (!normalizedPhone) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_MOBILE_NUMBER',
                    message: 'Please enter a valid mobile number.',
                },
            });
            return;
        }
        const smsStatus = await smsOtpService.getPublicStatus('company-a');
        if (!smsStatus.mobileOtpEnabled) {
            res.status(503).json({
                success: false,
                error: {
                    code: 'MOBILE_OTP_UNAVAILABLE',
                    message: 'Mobile OTP login is currently disabled until an authorized Indian DLT-compliant SMS provider is configured and tested.',
                },
            });
            return;
        }
        const lookup = await authRepository.findByMobileNumber(normalizedPhone);
        if (lookup.status === 'DUPLICATE') {
            res.status(409).json({
                success: false,
                error: {
                    code: 'DUPLICATE_MOBILE_NUMBER',
                    message: 'This mobile number is linked to multiple employee records. Please sign in using your Email or Employee ID.',
                },
            });
            return;
        }
        if (lookup.status !== 'FOUND' || !lookup.user) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_OTP',
                    message: 'Invalid or expired verification code.',
                },
            });
            return;
        }
        const user = lookup.user;
        if (isPrivilegedRole(user)) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'PRIVILEGED_MFA_REQUIRED',
                    message: 'Privileged accounts (CEO, HR, Accounts, Admin) require standard password authentication and cannot use passwordless OTP sign-in.',
                },
            });
            return;
        }
        const mobileVerifyCompanyId = user.company_id || 'company-a';
        const resetRecord = await passwordResetRepository.getLatestActiveReset(user.employeeId, 'mobile_otp_login', mobileVerifyCompanyId);
        if (!resetRecord) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_OTP',
                    message: 'Invalid or expired verification code.',
                },
            });
            return;
        }
        if (new Date() > resetRecord.expiresAt) {
            await passwordResetRepository.markAsUsed(resetRecord.id, mobileVerifyCompanyId);
            res.status(401).json({
                success: false,
                error: {
                    code: 'OTP_EXPIRED',
                    message: 'Verification code has expired. Please request a new code.',
                },
            });
            return;
        }
        if (resetRecord.attemptCount >= MAX_OTP_ATTEMPTS) {
            await passwordResetRepository.markAsUsed(resetRecord.id, mobileVerifyCompanyId);
            res.status(401).json({
                success: false,
                error: {
                    code: 'MAX_ATTEMPTS_EXCEEDED',
                    message: 'Maximum verification attempts exceeded. Please request a new code.',
                },
            });
            return;
        }
        const isMatch = await bcrypt.compare(otp, resetRecord.otpHash);
        if (!isMatch) {
            const attempts = await passwordResetRepository.incrementAttempt(resetRecord.id, mobileVerifyCompanyId);
            if (attempts >= MAX_OTP_ATTEMPTS) {
                await passwordResetRepository.markAsUsed(resetRecord.id, mobileVerifyCompanyId);
            }
            await auditRepository.recordLog('MOBILE_OTP_LOGIN_FAILED', user.employeeId, normalizedPhone, {
                attempt: attempts,
                ip: req.ip,
            });
            res.status(401).json({
                success: false,
                error: {
                    code: attempts >= MAX_OTP_ATTEMPTS ? 'MAX_ATTEMPTS_EXCEEDED' : 'INVALID_OTP',
                    message: 'Invalid or expired verification code.',
                    remainingAttempts: Math.max(0, MAX_OTP_ATTEMPTS - attempts),
                },
            });
            return;
        }
        const wasMarked = await passwordResetRepository.markAsUsed(resetRecord.id, mobileVerifyCompanyId);
        if (!wasMarked) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_OTP',
                    message: 'This verification code has already been used.',
                },
            });
            return;
        }
        await auditRepository.recordLog('MOBILE_OTP_LOGIN_VERIFIED', user.employeeId, normalizedPhone, {
            ip: req.ip,
        });
        await issueAuthenticatedSessionResponse({
            req,
            res,
            user,
            authMethod: 'mobile_otp',
        });
    }
    catch (err) {
        next(err);
    }
};
//# sourceMappingURL=authController.js.map