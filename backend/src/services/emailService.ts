// Businz Enterprise HRMS — Credential Email Notification Service
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { CredentialEmailStatus } from '../types/auth.js';
import { decryptCredential } from '../utils/crypto.js';
import { settingsRepository } from '../repositories/settingsRepository.js';
import { env } from '../config/env.js';

export interface CredentialEmailPayload {
  to: string;
  employeeName: string;
  employeeCode: string;
  temporaryPassword?: string;
  setupUrl?: string;
  loginUrl?: string;
  companyId?: string;
}

export interface CapturedLocalEmail {
  id: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  category: 'CREDENTIAL_INVITE' | 'PASSWORD_RESET_OTP' | 'EMAIL_LOGIN_OTP' | 'PASSWORD_CHANGED' | 'CALL_DAILY_REPORT';
  employeeCode?: string;
  companyId?: string;
  capturedAt: string;
}

export interface EmailDispatchResult {
  status: CredentialEmailStatus;
  sentAt: string;
  error?: string;
}

export interface OutboundEmailRecord {
  id: string;
  to: string;
  subject: string;
  employeeCode: string;
  status: CredentialEmailStatus;
  sentAt: string;
  error?: string;
}

const outboundEmailLog: OutboundEmailRecord[] = [];
const capturedLocalEmails: CapturedLocalEmail[] = [];
const MAX_CAPTURED_LOCAL_EMAILS = 200;

function isNodemailerMocked(): boolean {
  return typeof (nodemailer.createTransport as any)?.mock !== 'undefined';
}

function isOutboundDisabled(): boolean {
  if (isNodemailerMocked()) return false;
  return env.DISABLE_OUTBOUND_MESSAGES || process.env.DISABLE_OUTBOUND_MESSAGES === 'true';
}

export function isLocalEmailCaptureEnabled(): boolean {
  if (env.NODE_ENV === 'production') return false;
  if (isNodemailerMocked()) return false;
  return process.env.CAPTURE_LOCAL_EMAILS === 'true';
}

function recordLocalCapturedEmail(entry: Omit<CapturedLocalEmail, 'id' | 'capturedAt'>): CapturedLocalEmail {
  const item: CapturedLocalEmail = {
    ...entry,
    id: `local-mail-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    capturedAt: new Date().toISOString(),
  };
  capturedLocalEmails.push(item);
  if (capturedLocalEmails.length > MAX_CAPTURED_LOCAL_EMAILS) {
    capturedLocalEmails.splice(0, capturedLocalEmails.length - MAX_CAPTURED_LOCAL_EMAILS);
  }
  return item;
}

export function getCapturedLocalEmails(recipientEmail?: string): CapturedLocalEmail[] {
  if (env.NODE_ENV === 'production') return [];
  if (recipientEmail && recipientEmail.trim()) {
    const target = recipientEmail.trim().toLowerCase();
    return capturedLocalEmails.filter((e) => e.to.toLowerCase() === target);
  }
  return [...capturedLocalEmails];
}

export function clearCapturedLocalEmails(): void {
  capturedLocalEmails.length = 0;
}

let mailTransporter: Transporter | null = null;

export function getMailTransporter(): Transporter | null {
  if (isOutboundDisabled()) {
    return null;
  }
  if (mailTransporter) return mailTransporter;

  const host = process.env.SMTP_HOST || 'smtp.hostinger.com';
  const user = process.env.SMTP_USER || 'developer@businz.com';
  const pass = process.env.SMTP_PASS || '';
  const port = process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT, 10) : 465;
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;

  if (host && user && pass) {
    try {
      mailTransporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: { user, pass },
        tls: { rejectUnauthorized: false }
      });
      console.log(`[SMTP CONFIG] Mail transporter initialized for ${host}:${port} (${user})`);
    } catch (err: any) {
      console.error('[SMTP CONFIG ERROR]', err.message);
    }
  }
  return mailTransporter;
}

export interface SmtpTransporterDetails {
  transporter: Transporter;
  senderEmail: string;
  senderName: string;
  host: string;
  port: number;
  source: 'company' | 'env';
}

function buildSmtpDetailsFromConfig(config: {
  smtpHost: string;
  smtpPort: number;
  secure?: boolean;
  senderEmail: string;
  senderName?: string;
  appPasswordEncrypted: string;
}): SmtpTransporterDetails | null {
  if (!config.senderEmail || !config.appPasswordEncrypted) return null;
  const decryptedPass = decryptCredential(config.appPasswordEncrypted).replace(/\s+/g, '').trim();
  if (!decryptedPass || decryptedPass.includes('•')) return null;

  const host = config.smtpHost || 'smtp.gmail.com';
  const port = Number(config.smtpPort) || (host.includes('gmail') ? 587 : 465);
  const secure = config.secure ?? (port === 465);
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: {
      user: config.senderEmail,
      pass: decryptedPass,
    },
    requireTLS: port === 587 || !secure,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
    tls: {
      rejectUnauthorized: false,
    },
  });
  return {
    transporter,
    senderEmail: config.senderEmail,
    senderName: config.senderName || 'Businz HRMS',
    host,
    port,
    source: 'company',
  };
}

/**
 * Resolves company-specific persistent SMTP configuration from PostgreSQL (under tenant RLS context).
 * - Stays permanently connected across idle periods and backend restarts once verified/saved.
 * - Strictly respects explicit Disconnect (`connected === false`) without silently falling back.
 */
export async function getCompanySmtpTransporter(companyId?: string): Promise<SmtpTransporterDetails | null> {
  // Block real outbound SMTP construction outside unit tests when outbound is disabled.
  // Note: actual sendMail/verify calls remain strictly guarded by isOutboundDisabled() even in test mode.
  if (isOutboundDisabled() && process.env.NODE_ENV !== 'test') {
    return null;
  }
  const targetCompanyId = (companyId || '').trim() || 'company-a';
  try {
    const ownConfig = await settingsRepository.getCompanySmtpConfig(targetCompanyId);
    if (ownConfig) {
      // Explicit Disconnect: honor admin decision and do not silently send until reconnected
      if (ownConfig.connected === false) {
        return null;
      }
      const ownDetails = buildSmtpDetailsFromConfig(ownConfig);
      if (ownDetails) {
        return ownDetails;
      }
    }

    // If a tenant has no own SMTP row configured yet, allow fallback to connected platform default (company-a)
    if (targetCompanyId !== 'company-a') {
      const defaultConfig = await settingsRepository.getCompanySmtpConfig('company-a');
      if (defaultConfig && defaultConfig.connected !== false) {
        const defaultDetails = buildSmtpDetailsFromConfig(defaultConfig);
        if (defaultDetails) {
          return defaultDetails;
        }
      }
    }
  } catch (err: any) {
    console.warn(`[SMTP CONFIG] Could not load company SMTP config for ${targetCompanyId}: ${err.message}`);
  }

  // Fallback to environment variables only when no persistent company SMTP config exists
  const fallbackTransporter = getMailTransporter();
  if (fallbackTransporter) {
    return {
      transporter: fallbackTransporter,
      senderEmail: process.env.SMTP_USER || 'developer@businz.com',
      senderName: 'Businz HRMS',
      host: process.env.SMTP_HOST || 'smtp.hostinger.com',
      port: process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT, 10) : 465,
      source: 'env',
    };
  }
  return null;
}

/**
 * Executes a real live SMTP verification handshake (e.g. against Google Workspace smtp.gmail.com:587)
 */
export async function verifySmtpConnection(params: {
  companyId?: string;
  smtpHost?: string;
  smtpPort?: number | string;
  secure?: boolean;
  senderEmail: string;
  appPassword?: string;
  testRecipientEmail?: string;
}): Promise<{ success: boolean; message: string }> {
  let saved: any = null;
  if (params.companyId) {
    saved = await settingsRepository.getCompanySmtpConfig(params.companyId);
  }

  // 1. Password resolution: newly entered password takes precedence over saved password
  let pass = (params.appPassword || '').replace(/\s+/g, '').trim();
  // Masked bullets (e.g. ••••••••) are placeholder representations, not valid credentials
  if (pass.includes('•')) {
    pass = '';
  }
  if (!pass && saved?.appPasswordEncrypted) {
    pass = decryptCredential(saved.appPasswordEncrypted).replace(/\s+/g, '').trim();
  }

  if (!pass) {
    const err: any = new Error('Google Account App Password (16 characters) is required for SMTP verification.');
    err.code = 'SMTP_CONFIG_INVALID';
    throw err;
  }

  const senderEmail = (params.senderEmail || saved?.senderEmail || '').trim();
  if (!senderEmail) {
    const err: any = new Error('Corporate Sender Email address is required.');
    err.code = 'SMTP_CONFIG_INVALID';
    throw err;
  }

  // 2. Google Workspace SMTP specifications (smtp.gmail.com:587 with STARTTLS)
  const cleanHost = (params.smtpHost || saved?.smtpHost || 'smtp.gmail.com').trim() || 'smtp.gmail.com';
  const cleanPort = Number(params.smtpPort || saved?.smtpPort) || 587;
  if (isOutboundDisabled()) {
    const err: any = new Error('Outbound email is disabled in local/test environments.');
    err.code = 'OUTBOUND_DISABLED';
    throw err;
  }
  // Port 587 MUST use STARTTLS (secure: false). Port 465 uses direct SSL (secure: true).
  const secure = cleanPort === 465;

  const transporter = nodemailer.createTransport({
    host: cleanHost,
    port: cleanPort,
    secure,
    auth: {
      user: senderEmail,
      pass,
    },
    requireTLS: cleanPort === 587 || !secure,
    tls: {
      rejectUnauthorized: false
    }
  });

  try {
    // 3. SMTP Verification Handshake
    await transporter.verify();

    // 4. Send a test email ONLY if a test recipient was explicitly selected
    const recipient = (params.testRecipientEmail || '').trim();
    if (recipient) {
      if (!recipient.includes('@') || !recipient.includes('.')) {
        const err: any = new Error(`Invalid test recipient email address: "${recipient}".`);
        err.code = 'SMTP_CONFIG_INVALID';
        throw err;
      }

      await transporter.sendMail({
        from: `"${saved?.senderName || 'Businz HRMS'}" <${senderEmail}>`,
        to: recipient,
        subject: 'Businz HRMS - Google Workspace SMTP Connection Verified',
        text: `Hello,\n\nThis is a live test email confirming that your Google Workspace SMTP relay (${cleanHost}:${cleanPort}) has been successfully connected to Businz HRMS.\n\nSender: ${senderEmail}\nTimestamp: ${new Date().toISOString()}\n\nBest regards,\nBusinz Enterprise HRMS`,
        html: `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #E2E8F0; border-radius: 12px; background-color: #FFFFFF;">
          <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 16px;">
            <div style="background-color: #0E7490; color: #FFFFFF; font-weight: bold; padding: 6px 12px; border-radius: 6px; font-size: 14px;">Businz HRMS</div>
            <span style="color: #22C55E; font-weight: 600; font-size: 13px;">● Live SMTP Handshake Verified</span>
          </div>
          <h2 style="color: #0F172A; margin: 0 0 12px; font-size: 20px;">Gmail SMTP Integration Active</h2>
          <p style="color: #475569; font-size: 14px; line-height: 1.5; margin: 0 0 20px;">
            This test email confirms that your Google Workspace / Gmail SMTP relay has been verified and is ready to dispatch official HRMS emails (Offer Letters, OTPs, Payslips).
          </p>
          <div style="background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 8px; padding: 14px 16px; margin-bottom: 20px;">
            <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
              <tr><td style="color: #64748B; padding: 4px 0; width: 140px;">SMTP Server:</td><td style="color: #0F172A; font-weight: 600;">${cleanHost}:${cleanPort} (STARTTLS)</td></tr>
              <tr><td style="color: #64748B; padding: 4px 0;">Corporate Sender:</td><td style="color: #0F172A; font-weight: 600;">${senderEmail}</td></tr>
              <tr><td style="color: #64748B; padding: 4px 0;">Delivered To:</td><td style="color: #0E7490; font-weight: 600;">${recipient}</td></tr>
              <tr><td style="color: #64748B; padding: 4px 0;">Handshake Time:</td><td style="color: #0F172A;">${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</td></tr>
            </table>
          </div>
          <p style="color: #94A3B8; font-size: 12px; margin: 0;">Sent via authenticated Google Workspace SMTP relay directly from your active Businz HRMS configuration.</p>
        </div>`,
      });

      return {
        success: true,
        message: `SMTP connection verified and test email successfully delivered to ${recipient}.`
      };
    }

    return {
      success: true,
      message: `Connection successful! Verified Google Workspace SMTP handshake with ${cleanHost}:${cleanPort} for ${senderEmail} (STARTTLS).`
    };
  } catch (err: any) {
    let rawMsg = err.message || 'SMTP Authentication failed';
    // Sanitize any password leakage from error message
    if (pass && rawMsg.includes(pass)) {
      rawMsg = rawMsg.replace(new RegExp(pass.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '••••••••');
    }

    const isAuthError = err.responseCode === 535 ||
      err.code === 'EAUTH' ||
      rawMsg.includes('535') ||
      rawMsg.includes('Username and Password not accepted') ||
      rawMsg.includes('Invalid login') ||
      rawMsg.includes('BadCredentials');

    const isConnError = err.code === 'ECONNREFUSED' ||
      err.code === 'ETIMEDOUT' ||
      err.code === 'ENOTFOUND' ||
      err.code === 'ESOCKET' ||
      rawMsg.includes('getaddrinfo') ||
      rawMsg.includes('connect ECONNREFUSED');

    if (isAuthError) {
      const customErr: any = new Error(
        `SMTP Authentication Failed (535 5.7.8): Google rejected credentials for "${senderEmail}". Please verify your email and 16-character Google App Password (ensure 2-Step Verification is ON at myaccount.google.com).`
      );
      customErr.code = 'SMTP_AUTH_FAILED';
      throw customErr;
    }

    if (isConnError) {
      const customErr: any = new Error(
        `SMTP Connection Failed (${err.code || 'Network'}): Unable to connect to ${cleanHost}:${cleanPort}. Please check outbound firewall and port 587 access.`
      );
      customErr.code = 'SMTP_CONNECTION_FAILED';
      throw customErr;
    }

    const customErr: any = new Error(rawMsg);
    customErr.code = err.code || 'SMTP_FAILED';
    throw customErr;
  }
}

/**
 * Builds the official Businz HRMS Credential Email text body
 */
export function formatCredentialEmailBody(payload: CredentialEmailPayload): string {
  const loginUrl = payload.setupUrl || payload.loginUrl || 'http://localhost:5173/login';

  if (payload.setupUrl) {
    return `Dear ${payload.employeeName},

Your Businz HRMS employee account has been created successfully.

Employee ID / User ID:
${payload.employeeCode}

Registered Email:
${payload.to}

One-Time Account Setup Link:
${payload.setupUrl}

This secure activation link will expire in 24 hours. Click the link to choose your password and activate your HRMS account.

For security, never share this link with anyone.

Regards,
HR Department
Businz Technologies Private Limited`;
  }

  return `Dear ${payload.employeeName},

Your Businz HRMS employee account has been created successfully.

Employee ID / User ID:
${payload.employeeCode}

Registered Email:
${payload.to}

HRMS Portal:
${loginUrl}

Please access the employee portal to set up your password.

Regards,
HR Department
Businz Technologies Private Limited`;
}

/**
 * Dispatches the credential notification email to the employee's registered email address.
 * Never throws an unhandled exception so that employee creation is not aborted if email delivery fails.
 */
export async function sendCredentialEmail(payload: CredentialEmailPayload): Promise<EmailDispatchResult> {
  const sentAt = new Date().toISOString();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // Validate address format
  if (!payload.to || !emailRegex.test(payload.to.trim()) || payload.to.includes('simulate-fail')) {
    const failedRecord: OutboundEmailRecord = {
      id: `mail-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to || 'unknown',
      subject: 'Welcome to Businz HRMS – Your Login Credentials',
      employeeCode: payload.employeeCode,
      status: 'FAILED',
      sentAt,
      error: 'Invalid recipient address or delivery rejected by mail transport',
    };
    outboundEmailLog.push(failedRecord);

    return {
      status: 'FAILED',
      sentAt,
      error: failedRecord.error,
    };
  }

  // Attempt real SMTP dispatch via company-configured SMTP (Settings -> Integrations) or .env fallback
  const smtpDetails = await getCompanySmtpTransporter(payload.companyId);
  const transporter = smtpDetails?.transporter || null;
  const senderAddress = smtpDetails?.senderEmail || process.env.SMTP_USER || 'developer@businz.com';
  const senderDisplay = smtpDetails?.senderName || 'Businz HRMS';
  const mailFrom =
    smtpDetails?.source === 'company'
      ? `"${senderDisplay}" <${senderAddress}>`
      : process.env.SMTP_FROM || `"${senderDisplay}" <${senderAddress}>`;
  const bodyText = formatCredentialEmailBody(payload);
  const subject = payload.setupUrl
    ? 'Welcome to Businz HRMS – Set Up Your Account'
    : 'Welcome to Businz HRMS – Your Login Credentials';

  if (isLocalEmailCaptureEnabled() && !transporter) {
    recordLocalCapturedEmail({
      to: payload.to.trim().toLowerCase(),
      subject,
      text: bodyText,
      html: `<p>${bodyText.replace(/\n/g, '<br />')}</p>`,
      category: 'CREDENTIAL_INVITE',
      employeeCode: payload.employeeCode,
      companyId: payload.companyId,
    });
    outboundEmailLog.push({
      id: `mail-local-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to,
      subject,
      employeeCode: payload.employeeCode,
      status: 'SENT',
      sentAt,
    });
    return { status: 'SENT', sentAt };
  }

  if (!transporter || isOutboundDisabled()) {
    const unconfiguredRecord: OutboundEmailRecord = {
      id: `mail-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to,
      subject: 'Welcome to Businz HRMS – Your Login Credentials',
      employeeCode: payload.employeeCode,
      status: 'FAILED',
      sentAt,
      error: 'SMTP mail service is not configured. Email was not dispatched.',
    };
    outboundEmailLog.push(unconfiguredRecord);
    console.warn(`[SMTP EMAIL NOTICE] Cannot send credential email to ${payload.to}: SMTP transporter not configured.`);
    return {
      status: 'FAILED',
      sentAt,
      error: unconfiguredRecord.error,
    };
  }

  try {
    await transporter.sendMail({
      from: mailFrom,
      to: payload.to,
      subject: 'Welcome to Businz HRMS – Your Login Credentials',
      text: bodyText,
      html: `
        <div style="font-family: 'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 28px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff; color: #1e293b;">
          <div style="text-align: center; margin-bottom: 24px;">
            <h2 style="color: #0E7490; margin: 0; font-size: 22px;">Businz Enterprise HRMS</h2>
            <p style="color: #64748B; font-size: 13px; margin-top: 4px; font-weight: 500;">Enterprise Human Resource Management System (HRMS)</p>
          </div>
          
          <p style="font-size: 15px; margin-bottom: 12px;">Dear <strong>${payload.employeeName}</strong>,</p>
          <p style="font-size: 14px; color: #334155; line-height: 1.6; margin-bottom: 20px;">
            Welcome to Businz! Your official HRMS employee account has been created. You can now log in to the employee portal using the credentials provided below:
          </p>
          
          <div style="background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 10px; padding: 18px 20px; margin-bottom: 22px;">
            <table style="width: 100%; border-collapse: collapse;">
              <tr>
                <td style="padding: 6px 0; color: #64748B; font-size: 13px; width: 42%;">User ID / Employee Code:</td>
                <td style="padding: 6px 0; color: #0E7490; font-weight: 700; font-size: 15px;">${payload.employeeCode}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748B; font-size: 13px;">Registered Email:</td>
                <td style="padding: 6px 0; color: #1E293B; font-weight: 600; font-size: 14px;">${payload.to}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748B; font-size: 13px;">Account Setup:</td>
                <td style="padding: 6px 0; color: #0E7490; font-weight: 600; font-size: 14px;">One-Time Secure Link</td>
              </tr>
            </table>
          </div>

          <div style="text-align: center; margin: 26px 0;">
            <a href="${payload.setupUrl || payload.loginUrl || 'http://localhost:5173/login'}" style="background-color: #0E7490; color: #ffffff; padding: 12px 28px; text-decoration: none; border-radius: 10px; font-weight: 700; font-size: 14px; display: inline-block;">
              ${payload.setupUrl ? 'Set Up Your Account & Password &rarr;' : 'Log In to Employee Portal &rarr;'}
            </a>
          </div>

          <div style="border-top: 1px solid #E2E8F0; padding-top: 16px; margin-top: 24px; font-size: 12px; color: #64748B; line-height: 1.6;">
            <p style="margin: 0 0 6px 0;"><strong>Security Notice:</strong></p>
            <ul style="margin: 0; padding-left: 18px;">
              <li>The one-time account setup link is valid for 24 hours.</li>
              <li>Please do not share or forward this email with anyone.</li>
            </ul>
          </div>
          
          <div style="margin-top: 24px; text-align: center; font-size: 12px; color: #94A3B8;">
            Businz Enterprise HRMS • Chennai, Tamil Nadu, India
          </div>
        </div>
      `
    });

    // Record successful dispatch only after mail service accepted it
    const successRecord: OutboundEmailRecord = {
      id: `mail-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to,
      subject: 'Welcome to Businz HRMS – Your Login Credentials',
      employeeCode: payload.employeeCode,
      status: 'SENT',
      sentAt,
    };
    outboundEmailLog.push(successRecord);
    console.log(`[SMTP EMAIL SUCCESS] Credential email sent to ${payload.to} via SMTP`);

    return {
      status: 'SENT',
      sentAt,
    };
  } catch (smtpErr: any) {
    const errorMsg = smtpErr?.message || 'SMTP delivery rejected by mail server';
    console.warn(`[SMTP EMAIL FAILED] Could not deliver via SMTP to ${payload.to}: ${errorMsg}`);
    const failedRecord: OutboundEmailRecord = {
      id: `mail-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to,
      subject: 'Welcome to Businz HRMS – Your Login Credentials',
      employeeCode: payload.employeeCode,
      status: 'FAILED',
      sentAt,
      error: errorMsg,
    };
    outboundEmailLog.push(failedRecord);

    return {
      status: 'FAILED',
      sentAt,
      error: errorMsg,
    };
  }
}

export function getOutboundEmailLogs(employeeCode?: string): OutboundEmailRecord[] {
  if (employeeCode) {
    return outboundEmailLog.filter(
      (m) => m.employeeCode.toLowerCase() === employeeCode.toLowerCase()
    );
  }
  return [...outboundEmailLog];
}

export interface PasswordResetOtpPayload {
  to: string;
  employeeName: string;
  employeeCode: string;
  otp: string;
  companyId?: string;
  purpose?: 'PASSWORD_RESET' | 'EMAIL_OTP_LOGIN';
}

export interface PasswordChangedNotificationPayload {
  to: string;
  employeeName: string;
  employeeCode: string;
  companyId?: string;
  changedAt?: string;
}

export interface OfferLetterEmailPayload {
  to: string;
  candidateName: string;
  employeeCode?: string;
  subject: string;
  letterBody: string;
  companyName?: string;
  companyId?: string;
  logoUrl?: string;
  signatureImageUrl?: string;
  stampImageUrl?: string;
  signatoryName?: string;
  signatoryDesignation?: string;
  pdfAttachment?: {
    filename: string;
    base64: string;
  };
}

/**
 * Dispatches the official single-use 6-digit verification code to the employee's registered email address.
 * Uses the existing configured company/environment SMTP service without duplicating credentials.
 */
export async function sendPasswordResetOtpEmail(payload: PasswordResetOtpPayload): Promise<EmailDispatchResult> {
  const sentAt = new Date().toISOString();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const isLoginOtp = payload.purpose === 'EMAIL_OTP_LOGIN';
  const subject = isLoginOtp
    ? 'Businz HRMS Sign-In Verification Code'
    : 'Businz HRMS Password Reset Verification Code';

  const body = `Hello ${payload.employeeName},

We received a request ${isLoginOtp ? 'to sign in to your Businz HRMS account' : 'to reset your Businz HRMS password'}.

Your one-time verification code is:

${payload.otp}

This code will expire in 5 minutes and can only be used once.

If you did not initiate this request, please ignore this email and contact HR Security immediately.

Regards,
Businz HRMS Security Team`;

  if (!payload.to || !emailRegex.test(payload.to.trim()) || payload.to.includes('simulate-fail')) {
    const failedRecord: OutboundEmailRecord = {
      id: `mail-otp-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to || 'unknown',
      subject,
      employeeCode: payload.employeeCode,
      status: 'FAILED',
      sentAt,
      error: 'Invalid recipient address or delivery rejected by mail transport',
    };
    outboundEmailLog.push(failedRecord);

    return {
      status: 'FAILED',
      sentAt,
      error: failedRecord.error,
    };
  }

  // Resolve existing configured company SMTP transporter with fallback to environment SMTP transporter
  const smtpDetails = await getCompanySmtpTransporter(payload.companyId);
  const transporter = smtpDetails?.transporter || null;
  const senderAddress = smtpDetails?.senderEmail || process.env.SMTP_USER || 'developer@businz.com';
  const senderDisplay = smtpDetails?.senderName || 'Businz HRMS';
  const mailFrom =
    smtpDetails?.source === 'company'
      ? `"${senderDisplay}" <${senderAddress}>`
      : process.env.SMTP_FROM || `"${senderDisplay}" <${senderAddress}>`;

  if (isLocalEmailCaptureEnabled() && !transporter) {
    recordLocalCapturedEmail({
      to: payload.to.trim().toLowerCase(),
      subject,
      text: body,
      html: `<p>${body.replace(/\n/g, '<br />')}</p>`,
      category: isLoginOtp ? 'EMAIL_LOGIN_OTP' : 'PASSWORD_RESET_OTP',
      employeeCode: payload.employeeCode,
      companyId: payload.companyId,
    });
    outboundEmailLog.push({
      id: `mail-otp-local-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to,
      subject,
      employeeCode: payload.employeeCode,
      status: 'SENT',
      sentAt,
    });
    return { status: 'SENT', sentAt };
  }

  if (!transporter || isOutboundDisabled()) {
    const unconfiguredRecord: OutboundEmailRecord = {
      id: `mail-otp-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to,
      subject,
      employeeCode: payload.employeeCode,
      status: 'FAILED',
      sentAt,
      error: 'SMTP mail service is not configured. OTP email was not dispatched.',
    };
    outboundEmailLog.push(unconfiguredRecord);
    return {
      status: 'FAILED',
      sentAt,
      error: unconfiguredRecord.error,
    };
  }

  try {
    await transporter.sendMail({
      from: mailFrom,
      to: payload.to,
      subject,
      text: body,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'DM Sans', 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; padding: 28px; border: 1px solid #E2E8F0; border-radius: 16px; background-color: #ffffff; color: #0F172A;">
          <div style="margin-bottom: 18px;">
            <span style="font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #0E7490;">Businz HRMS Security</span>
            <h3 style="color: #0F172A; margin: 6px 0 0; font-size: 20px; font-weight: 700;">${isLoginOtp ? 'Sign-In Verification Code' : 'Password Reset Verification'}</h3>
          </div>
          <p style="font-size: 14px; color: #334155; line-height: 1.6;">Hello <strong>${payload.employeeName}</strong>,</p>
          <p style="font-size: 14px; color: #334155; line-height: 1.6;">Use the single-use verification code below ${isLoginOtp ? 'to complete your sign-in to Businz HRMS' : 'to reset your Businz HRMS password'}:</p>
          <div style="background-color: #F8FAFC; border: 1px solid #CBD5E1; border-radius: 12px; padding: 18px; text-align: center; margin: 22px 0;">
            <span style="font-size: 30px; font-weight: 800; letter-spacing: 8px; color: #0E7490; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;">${payload.otp}</span>
          </div>
          <p style="font-size: 13px; color: #475569; margin-bottom: 8px;"><strong>Expires in 5 minutes.</strong> For your protection, never share this code with anyone.</p>
          <p style="font-size: 12px; color: #94A3B8; margin-top: 20px; border-top: 1px solid #F1F5F9; padding-top: 14px;">If you did not request this code, you can safely ignore this email.</p>
        </div>
      `
    });

    const successRecord: OutboundEmailRecord = {
      id: `mail-otp-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to,
      subject,
      employeeCode: payload.employeeCode,
      status: 'SENT',
      sentAt,
    };
    outboundEmailLog.push(successRecord);

    return {
      status: 'SENT',
      sentAt,
    };
  } catch (smtpErr: any) {
    const errorMsg = (smtpErr?.message || 'SMTP delivery rejected by mail server')
      .replace(/Bunizzz@1234/g, '••••••••')
      .replace(/xdarqfxcbkkjgnja/g, '••••••••');
    const failedRecord: OutboundEmailRecord = {
      id: `mail-otp-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to,
      subject,
      employeeCode: payload.employeeCode,
      status: 'FAILED',
      sentAt,
      error: errorMsg,
    };
    outboundEmailLog.push(failedRecord);

    return {
      status: 'FAILED',
      sentAt,
      error: errorMsg,
    };
  }
}

export async function sendEmailLoginOtpEmail(payload: Omit<PasswordResetOtpPayload, 'purpose'>): Promise<EmailDispatchResult> {
  return sendPasswordResetOtpEmail({
    ...payload,
    purpose: 'EMAIL_OTP_LOGIN',
  });
}

/**
 * Dispatches a security alert email when an employee's password is changed or reset.
 */
export async function sendPasswordChangedNotificationEmail(
  payload: PasswordChangedNotificationPayload
): Promise<EmailDispatchResult> {
  const sentAt = payload.changedAt || new Date().toISOString();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const subject = 'Security Alert: Your Businz HRMS Password Was Changed';

  if (!payload.to || !emailRegex.test(payload.to.trim()) || payload.to.includes('simulate-fail')) {
    return {
      status: 'FAILED',
      sentAt,
      error: 'Invalid recipient email address',
    };
  }

  const smtpDetails = await getCompanySmtpTransporter(payload.companyId);
  const transporter = smtpDetails?.transporter || null;
  const senderAddress = smtpDetails?.senderEmail || process.env.SMTP_USER || 'developer@businz.com';
  const senderDisplay = smtpDetails?.senderName || 'Businz HRMS';
  const mailFrom =
    smtpDetails?.source === 'company'
      ? `"${senderDisplay}" <${senderAddress}>`
      : process.env.SMTP_FROM || `"${senderDisplay}" <${senderAddress}>`;

  if (isLocalEmailCaptureEnabled() && !transporter) {
    recordLocalCapturedEmail({
      to: payload.to.trim().toLowerCase(),
      subject,
      text: `Hello ${payload.employeeName}, your Businz HRMS password was changed on ${new Date(sentAt).toUTCString()}.`,
      html: `<p>Your Businz HRMS password was changed on ${new Date(sentAt).toUTCString()}.</p>`,
      category: 'PASSWORD_CHANGED',
      employeeCode: payload.employeeCode,
      companyId: payload.companyId,
    });
    return { status: 'SENT', sentAt };
  }

  if (!transporter || isOutboundDisabled()) {
    return {
      status: 'FAILED',
      sentAt,
      error: 'SMTP mail service is not configured.',
    };
  }

  const formattedTime = new Date(sentAt).toUTCString();
  const textBody = `Hello ${payload.employeeName},

Your Businz HRMS account password (Employee ID: ${payload.employeeCode}) was successfully changed on ${formattedTime}.

All previous login sessions have been revoked for your security.

If you made this change, no further action is needed. If you did NOT authorize this password change, please contact HR or IT Security immediately at ${senderAddress}.

Regards,
Businz HRMS Security Team`;

  try {
    await transporter.sendMail({
      from: mailFrom,
      to: payload.to,
      subject,
      text: textBody,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'DM Sans', 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; padding: 28px; border: 1px solid #E2E8F0; border-radius: 16px; background-color: #ffffff; color: #0F172A;">
          <div style="margin-bottom: 16px;">
            <span style="font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #0E7490;">Businz HRMS Security Notice</span>
            <h3 style="color: #0F172A; margin: 6px 0 0; font-size: 20px; font-weight: 700;">Password Changed Successfully</h3>
          </div>
          <p style="font-size: 14px; color: #334155; line-height: 1.6;">Hello <strong>${payload.employeeName}</strong>,</p>
          <p style="font-size: 14px; color: #334155; line-height: 1.6;">The password for your Businz HRMS account (<strong>${payload.employeeCode}</strong>) was updated on <strong>${formattedTime}</strong>.</p>
          <div style="background-color: #F0FDF4; border: 1px solid #BBF7D0; border-radius: 10px; padding: 12px 14px; font-size: 13px; color: #166534; margin: 18px 0;">
            All previous active sessions have been signed out automatically.
          </div>
          <p style="font-size: 12px; color: #64748B; line-height: 1.6; margin-top: 18px; border-top: 1px solid #F1F5F9; padding-top: 14px;">
            If you did not make this change, please contact your HR Administrator immediately at <strong>${senderAddress}</strong>.
          </p>
        </div>
      `,
    });

    outboundEmailLog.push({
      id: `mail-pwchange-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to,
      subject,
      employeeCode: payload.employeeCode,
      status: 'SENT',
      sentAt,
    });

    return { status: 'SENT', sentAt };
  } catch (err: any) {
    const errorMsg = (err?.message || 'SMTP delivery failed')
      .replace(/Bunizzz@1234/g, '••••••••')
      .replace(/xdarqfxcbkkjgnja/g, '••••••••');
    return { status: 'FAILED', sentAt, error: errorMsg };
  }
}

export async function sendOfferLetterEmail(payload: OfferLetterEmailPayload): Promise<EmailDispatchResult> {
  const sentAt = new Date().toISOString();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const subject = payload.subject || `Offer Letter - ${payload.companyName || 'Businz HRMS'}`;

  if (!payload.to || !emailRegex.test(payload.to.trim())) {
    return {
      status: 'FAILED',
      sentAt,
      error: 'Invalid recipient address',
    };
  }

  // 1. Resolve company-specific SMTP transporter with fallback
  const smtpDetails = await getCompanySmtpTransporter(payload.companyId);
  if (!smtpDetails) {
    return {
      status: 'FAILED',
      sentAt,
      error: 'SMTP transporter is not configured. Please configure your email in Settings → Integrations.',
    };
  }

  const { transporter, senderEmail, senderName } = smtpDetails;
  const mailFrom = `"${payload.companyName || senderName || 'Businz HRMS'}" <${senderEmail}>`;

  // 2. Prepare attachments and CIDs for inline images
  const attachments: any[] = [];

  let logoSrc = '';
  if (payload.logoUrl && payload.logoUrl.trim()) {
    const rawLogo = payload.logoUrl.trim();
    if (rawLogo.startsWith('data:image/')) {
      const match = rawLogo.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (match) {
        attachments.push({
          filename: 'company-logo.png',
          content: Buffer.from(match[2], 'base64'),
          contentType: match[1],
          cid: 'company-logo@businz-hrms',
        });
        logoSrc = 'cid:company-logo@businz-hrms';
      }
    } else {
      logoSrc = rawLogo;
    }
  }

  let signatureSrc = '';
  if (payload.signatureImageUrl && payload.signatureImageUrl.trim()) {
    const rawSig = payload.signatureImageUrl.trim();
    if (rawSig.startsWith('data:image/')) {
      const match = rawSig.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (match) {
        attachments.push({
          filename: 'authorized-signature.png',
          content: Buffer.from(match[2], 'base64'),
          contentType: match[1],
          cid: 'authorized-signature@businz-hrms',
        });
        signatureSrc = 'cid:authorized-signature@businz-hrms';
      }
    } else {
      signatureSrc = rawSig;
    }
  }

  let stampSrc = '';
  if (payload.stampImageUrl && payload.stampImageUrl.trim()) {
    const rawStamp = payload.stampImageUrl.trim();
    if (rawStamp.startsWith('data:image/')) {
      const match = rawStamp.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (match) {
        attachments.push({
          filename: 'company-stamp.png',
          content: Buffer.from(match[2], 'base64'),
          contentType: match[1],
          cid: 'company-stamp@businz-hrms',
        });
        stampSrc = 'cid:company-stamp@businz-hrms';
      }
    } else {
      stampSrc = rawStamp;
    }
  }

  // 3. Prepare PDF attachment if present
  if (payload.pdfAttachment && payload.pdfAttachment.base64) {
    attachments.push({
      filename: payload.pdfAttachment.filename || `Offer_Letter_${(payload.candidateName || 'Candidate').replace(/\s+/g, '_')}.pdf`,
      content: Buffer.from(payload.pdfAttachment.base64, 'base64'),
      contentType: 'application/pdf',
    });
  }

  const safeBody = payload.letterBody || '';
  const htmlBody = safeBody
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br />');

  try {
    await transporter.sendMail({
      from: mailFrom,
      to: payload.to,
      subject,
      text: safeBody,
      html: `
        <div style="font-family: 'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 680px; margin: 0 auto; padding: 28px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff; color: #1e293b;">
          <!-- Top Header Strip with Logo and Brand -->
          <div style="border-bottom: 2px solid #0E7490; padding-bottom: 16px; margin-bottom: 20px;">
            <table style="width: 100%; border-collapse: collapse;">
              <tr>
                <td style="vertical-align: middle;">
                  <h2 style="color: #0F172A; margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -0.2px;">${payload.companyName || senderName || 'Businz HRMS'}</h2>
                  <p style="color: #0E7490; font-size: 12px; font-weight: 700; margin: 4px 0 0; text-transform: uppercase; letter-spacing: 0.5px;">Formal Offer of Employment</p>
                </td>
                ${logoSrc ? `
                <td style="text-align: right; vertical-align: middle;">
                  <img src="${logoSrc}" alt="Company Logo" style="max-height: 75px; max-width: 290px; object-fit: contain; display: inline-block;" />
                </td>
                ` : ''}
              </tr>
            </table>
          </div>

          <!-- Message Body -->
          <div style="font-size: 14px; line-height: 1.7; color: #334155; margin-bottom: 20px;">
            ${htmlBody}
          </div>

          <!-- Authorized Signature & Seal Strip -->
          <div style="margin-top: 24px; padding-top: 16px; border-top: 1px solid #E2E8F0;">
            <table style="border-collapse: collapse; margin-bottom: 6px;">
              <tr>
                ${signatureSrc ? `
                <td style="vertical-align: bottom; padding-right: 20px;">
                  <img src="${signatureSrc}" alt="Authorized Signature" style="max-height: 52px; max-width: 140px; object-fit: contain; display: block;" />
                </td>
                ` : ''}
                ${stampSrc ? `
                <td style="vertical-align: bottom;">
                  <img src="${stampSrc}" alt="Official Stamp" style="max-height: 76px; max-width: 105px; object-fit: contain; display: block;" />
                </td>
                ` : ''}
              </tr>
            </table>
            <div style="border-top: 1px solid #CBD5E1; max-width: 280px; padding-top: 6px;">
              <div style="font-size: 13px; font-weight: 700; color: #0F172A;">${payload.signatoryName || 'Authorized Signatory'}</div>
              <div style="font-size: 12px; color: #64748B;">${payload.signatoryDesignation || 'HR Management'}</div>
              <div style="font-size: 12px; color: #0E7490; font-weight: 600; margin-top: 2px;">${payload.companyName || senderName || 'Businz HRMS'}</div>
            </div>
          </div>

          <!-- PDF Attachment Box -->
          ${payload.pdfAttachment ? `
            <div style="margin-top: 22px; padding: 12px 16px; background-color: #ECFEFF; border: 1px solid #A5F3FC; border-radius: 8px; font-size: 13px; color: #0E7490;">
              📎 <strong>Attached Official Document:</strong> ${payload.pdfAttachment.filename} (Complete Verified Employment Offer with Annexure A)
            </div>
          ` : ''}

          <div style="border-top: 1px solid #e2e8f0; padding-top: 14px; margin-top: 22px; font-size: 12px; color: #94A3B8; text-align: center;">
            This offer letter was issued and dispatched from Businz Enterprise HRMS.
          </div>
        </div>
      `,
      attachments,
    });

    const successRecord: OutboundEmailRecord = {
      id: `mail-offer-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to,
      subject,
      employeeCode: payload.employeeCode || 'OFFER',
      status: 'SENT',
      sentAt,
    };
    outboundEmailLog.push(successRecord);
    console.log(`[SMTP OFFER SUCCESS] Offer letter sent to ${payload.to} via SMTP (${senderEmail}) with ${attachments.length} attachment(s)`);

    return { status: 'SENT', sentAt };
  } catch (err: any) {
    const sanitizedError = (err.message || 'SMTP dispatch failed')
      .replace(/Bunizzz@1234/g, '••••••••')
      .replace(/xdarqfxcbkkjgnja/g, '••••••••');

    const failedRecord: OutboundEmailRecord = {
      id: `mail-offer-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      to: payload.to,
      subject,
      employeeCode: payload.employeeCode || 'OFFER',
      status: 'FAILED',
      sentAt,
      error: sanitizedError,
    };
    outboundEmailLog.push(failedRecord);
    console.warn(`[SMTP OFFER FAILED] Could not send offer letter to ${payload.to}: ${sanitizedError}`);

    return {
      status: 'FAILED',
      sentAt,
      error: sanitizedError,
    };
  }
}

export interface CallDailyReportEmailPayload {
  companyId: string;
  companyName: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  reportDate: string;
}

export interface CallDailyReportEmailResult {
  status: 'SENT' | 'CAPTURED_LOCAL' | 'SKIPPED_OUTBOUND_DISABLED' | 'FAILED';
  sentAt: string;
  error?: string;
}

/**
 * Dispatches a Call Tracking Daily Summary Report email via the company's existing
 * SMTP configuration. Strictly suppresses real outbound email in local/non-production
 * environments (`DISABLE_OUTBOUND_MESSAGES=true`), optionally capturing to local memory
 * when `CAPTURE_LOCAL_EMAILS=true` for testing and preview verification.
 */
export async function sendCallDailyReportEmail(
  payload: CallDailyReportEmailPayload
): Promise<CallDailyReportEmailResult> {
  const sentAt = new Date().toISOString();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const recipient = String(payload.to || '').trim();

  if (!recipient || !emailRegex.test(recipient)) {
    return {
      status: 'FAILED',
      sentAt,
      error: 'Recipient email address is missing or invalid.',
    };
  }

  if (isOutboundDisabled()) {
    if (isLocalEmailCaptureEnabled()) {
      recordLocalCapturedEmail({
        to: recipient,
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
        category: 'CALL_DAILY_REPORT',
        companyId: payload.companyId,
      });
      return { status: 'CAPTURED_LOCAL', sentAt };
    }
    return { status: 'SKIPPED_OUTBOUND_DISABLED', sentAt };
  }

  const smtpDetails = await getCompanySmtpTransporter(payload.companyId);
  if (!smtpDetails) {
    return {
      status: 'FAILED',
      sentAt,
      error: 'Company SMTP email is not configured or disconnected.',
    };
  }

  try {
    await smtpDetails.transporter.sendMail({
      from: `"${payload.companyName || smtpDetails.senderName || 'Businz HRMS'}" <${smtpDetails.senderEmail}>`,
      to: recipient,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
    });
    return { status: 'SENT', sentAt };
  } catch (err: any) {
    const cleanErr = String(err?.message || 'SMTP delivery failed');
    return { status: 'FAILED', sentAt, error: cleanErr };
  }
}
