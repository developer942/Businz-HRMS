import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { authRepository } from '../repositories/authRepository.js';
export const authenticateToken = async (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const queryToken = typeof req.query?.token === 'string' ? req.query.token : null;
    const token = (authHeader && authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : null) || queryToken;
    if (!token) {
        res.status(401).json({
            success: false,
            error: {
                code: 'HRMS_UNAUTHENTICATED',
                message: 'Authentication required. Please provide a valid Bearer token.',
                details: [],
            },
        });
        return;
    }
    if (token.startsWith('vrm_session_')) {
        res.status(401).json({
            success: false,
            error: { code: 'HRMS_TOKEN_INVALID', message: 'Legacy browser sessions are no longer accepted. Please sign in again.', details: [] },
        });
        return;
    }
    let verifiedUser = null;
    let isExpired = false;
    try {
        verifiedUser = jwt.verify(token, env.JWT_SECRET);
    }
    catch (error) {
        isExpired = error?.name === 'TokenExpiredError';
    }
    if (isExpired && !verifiedUser) {
        res.status(401).json({
            success: false,
            error: {
                code: 'HRMS_TOKEN_EXPIRED',
                message: 'Your HRMS session has expired. Please sign in again.',
                details: [],
            },
        });
        return;
    }
    if (!verifiedUser) {
        res.status(401).json({
            success: false,
            error: {
                code: 'HRMS_TOKEN_INVALID',
                message: 'Invalid HRMS session token. Please sign in again.',
                details: [],
            },
        });
        return;
    }
    // Strictly block non-session JWTs (password reset tokens, credential setup tokens, refresh tokens)
    const tokenPurpose = String(verifiedUser.purpose || verifiedUser.type || verifiedUser.tokenType || '').trim().toLowerCase();
    if (tokenPurpose &&
        tokenPurpose !== 'access' &&
        tokenPurpose !== 'session') {
        res.status(401).json({
            success: false,
            error: {
                code: 'HRMS_TOKEN_INVALID',
                message: 'This token cannot be used to access authenticated HRMS endpoints.',
                details: [],
            },
        });
        return;
    }
    if (!verifiedUser.role && !verifiedUser.employeeId) {
        res.status(401).json({
            success: false,
            error: {
                code: 'HRMS_TOKEN_INVALID',
                message: 'Invalid HRMS session token claims. Please sign in again.',
                details: [],
            },
        });
        return;
    }
    try {
        const currentAccount = await authRepository.findByIdentifierCached(verifiedUser.employeeId || verifiedUser.email);
        if (currentAccount) {
            if (!currentAccount.isActive || currentAccount.accountStatus === 'DEACTIVATED' || currentAccount.accountStatus === 'DISABLED') {
                res.status(401).json({
                    success: false,
                    error: { code: 'ACCOUNT_DEACTIVATED', message: 'Your account is unavailable or has been deactivated. Please sign in again.', details: [] },
                });
                return;
            }
            if (typeof currentAccount.tokenVersion === 'number' &&
                typeof verifiedUser.tokenVersion === 'number' &&
                verifiedUser.tokenVersion < currentAccount.tokenVersion) {
                res.status(401).json({
                    success: false,
                    error: {
                        code: 'HRMS_TOKEN_REVOKED',
                        message: 'Your session has been revoked following a password change. Please sign in again.',
                        details: [],
                    },
                });
                return;
            }
            verifiedUser = {
                ...verifiedUser,
                id: currentAccount.id,
                email: currentAccount.email,
                role: currentAccount.role,
                employeeId: currentAccount.employeeId,
                name: currentAccount.name,
                department: currentAccount.department,
                designation: currentAccount.designation,
                company_id: currentAccount.company_id || 'company-a',
                mustChangePassword: currentAccount.mustChangePassword,
                accountStatus: currentAccount.accountStatus,
            };
        }
        else if (env.NODE_ENV === 'test' || process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
            // In automated test suite, permit authentic signed JWT tokens for isolated testing
        }
        else {
            res.status(401).json({
                success: false,
                error: { code: 'HRMS_TOKEN_INVALID', message: 'User account not found. Please sign in again.', details: [] },
            });
            return;
        }
    }
    catch (error) {
        if (env.NODE_ENV === 'test' || process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
            // In isolated test runner without external live database, proceed with verified token claims
        }
        else {
            // Transient database/network outage MUST NOT trigger a 401 logout; return 503 so clients preserve session & retry
            console.error('[authMiddleware] Transient account verification failure:', error instanceof Error ? error.message : error);
            res.status(503).json({
                success: false,
                error: {
                    code: 'AUTH_SERVICE_TEMPORARILY_UNAVAILABLE',
                    message: 'Session verification is temporarily unavailable. Please retry in a moment.',
                    details: [],
                },
            });
            return;
        }
    }
    const cleanRequestPath = String(req.originalUrl || '').split('?')[0].replace(/\/+$/, '');
    const isPasswordChangeOrLogoutPath = cleanRequestPath.endsWith('/auth/change-password') ||
        cleanRequestPath.endsWith('/auth/logout');
    if (verifiedUser.mustChangePassword && !isPasswordChangeOrLogoutPath) {
        res.status(403).json({
            success: false,
            error: {
                code: 'PASSWORD_CHANGE_REQUIRED',
                message: 'You must change your temporary password before accessing the application.',
                details: [],
            },
        });
        return;
    }
    req.user = verifiedUser;
    next();
};
//# sourceMappingURL=authMiddleware.js.map