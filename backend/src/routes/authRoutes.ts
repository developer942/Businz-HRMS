import { Router } from 'express';
import {
  acceptCompanyAdminInvite,
  changePassword,
  forgotPassword,
  getDevCapturedEmails,
  getOtpAuthConfig,
  listMyCompanies,
  login,
  logout,
  me,
  refreshSession,
  requestEmailOtpLogin,
  requestMobileOtpLogin,
  resetPassword,
  selectCompany,
  switchCompany,
  updateMyAvatar,
  verifyEmailOtpLogin,
  verifyMobileOtpLogin,
  verifyResetOtp,
  verifySuperAdminMfa,
} from '../controllers/authController.js';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requireTenantContext } from '../middleware/tenantContext.js';
import { authRateLimiter } from '../middleware/rateLimiter.js';

export const authRouter = Router();

authRouter.post('/login', authRateLimiter, login);
authRouter.post('/verify-mfa', authRateLimiter, verifySuperAdminMfa);
authRouter.post('/accept-invite', authRateLimiter, acceptCompanyAdminInvite);
authRouter.post('/select-company', authRateLimiter, selectCompany);
authRouter.post('/switch-company', authenticateToken, switchCompany);
authRouter.get('/companies', authenticateToken, listMyCompanies);
authRouter.post('/refresh', refreshSession);
authRouter.post('/logout', logout);
authRouter.get('/me', authenticateToken, me);
authRouter.put('/me/avatar', authenticateToken, requireTenantContext, updateMyAvatar);
authRouter.post('/change-password', authenticateToken, changePassword);

// Public OTP Capability Status (exposes no credentials)
authRouter.get('/otp-config', getOtpAuthConfig);
// Non-production loopback-only captured email inspector (404 in production)
authRouter.get('/dev-captured-emails', getDevCapturedEmails);

// Requirement 1: Secure Email OTP Password Reset Lifecycle Routes
authRouter.post('/forgot-password', authRateLimiter, forgotPassword);
authRouter.post('/verify-reset-otp', authRateLimiter, verifyResetOtp);
authRouter.post('/reset-password', authRateLimiter, resetPassword);

// Requirement 2: Optional Passwordless Email OTP Login Routes
authRouter.post('/otp-login/request', authRateLimiter, requestEmailOtpLogin);
authRouter.post('/otp-login/verify', authRateLimiter, verifyEmailOtpLogin);

// Requirement 3: Optional Mobile Number OTP Login Routes (DLT Compliant, Disabled Until Real SMS Provider Configured)
authRouter.post('/mobile-otp/request', authRateLimiter, requestMobileOtpLogin);
authRouter.post('/mobile-otp/verify', authRateLimiter, verifyMobileOtpLogin);
