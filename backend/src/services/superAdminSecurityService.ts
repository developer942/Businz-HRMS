import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { hasDatabaseColumn, hasDatabaseTable, query, withTransaction } from '../config/database.js';
import { env } from '../config/env.js';
import { runWithTenantContext } from '../config/tenantTxContext.js';
import { encryptCredential, decryptCredential } from '../utils/crypto.js';
import { BCRYPT_ROUNDS } from '../repositories/authRepository.js';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateBase32Secret(byteLength = 20): string {
  const bytes = crypto.randomBytes(byteLength);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function decodeBase32(input: string): Buffer {
  const clean = String(input || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function computeTotpCode(secretBase32: string, timestampMs = Date.now(), stepSeconds = 30): string {
  const counter = Math.floor(timestampMs / 1000 / stepSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuf.writeUInt32BE(counter >>> 0, 4);

  const key = decodeBase32(secretBase32);
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1000000).padStart(6, '0');
}

export function verifyTotpCode(secretBase32: string, code: string, window = 1, timestampMs = Date.now()): boolean {
  const cleanCode = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) return false;
  const codeBuf = Buffer.from(cleanCode, 'utf8');
  for (let delta = -window; delta <= window; delta++) {
    const candidate = computeTotpCode(secretBase32, timestampMs + delta * 30000);
    const candBuf = Buffer.from(candidate, 'utf8');
    if (codeBuf.length === candBuf.length && crypto.timingSafeEqual(codeBuf, candBuf)) {
      return true;
    }
  }
  return false;
}

export function buildOtpAuthUri(email: string, secretBase32: string): string {
  const issuer = 'BUSINZ HRMS';
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secretBase32)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export interface SuperAdminAuditPayload {
  actorUserId?: string | null;
  actorEmail: string;
  action: string;
  targetCompanyId?: string | null;
  targetEntityType?: string | null;
  targetEntityId?: string | null;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  reason?: string | null;
  ipAddress?: string | null;
}

export async function recordSuperAdminAudit(entry: SuperAdminAuditPayload): Promise<void> {
  try {
    await runWithTenantContext(entry.targetCompanyId || null, true, () =>
      query(
        `INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id,
           target_entity_type, target_entity_id, old_values, new_values,
           reason, ip_address
         )
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)`,
        [
          entry.actorUserId || null,
          entry.actorEmail,
          entry.action,
          entry.targetCompanyId || null,
          entry.targetEntityType || null,
          entry.targetEntityId || null,
          entry.oldValues ? JSON.stringify(entry.oldValues) : null,
          entry.newValues ? JSON.stringify(entry.newValues) : null,
          entry.reason || null,
          entry.ipAddress || null,
        ]
      )
    );
  } catch (err) {
    console.warn('[SuperAdminAudit] Failed to record audit entry:', (err as any)?.message || err);
  }
}

export function issueMfaChallengeToken(params: {
  userId: string;
  email: string;
  authMethod: string;
}): string {
  return jwt.sign(
    {
      purpose: 'super_admin_mfa',
      platformUserId: params.userId,
      email: params.email,
      authMethod: params.authMethod,
    },
    env.JWT_SECRET,
    { expiresIn: '5m' }
  );
}

export function verifyMfaChallengeToken(token: string): {
  platformUserId: string;
  email: string;
  authMethod: string;
} | null {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET) as any;
    if (decoded?.purpose !== 'super_admin_mfa' || !decoded?.platformUserId || !decoded?.email) {
      return null;
    }
    return {
      platformUserId: String(decoded.platformUserId),
      email: String(decoded.email),
      authMethod: String(decoded.authMethod || 'password'),
    };
  } catch {
    return null;
  }
}

export class SuperAdminSecurityService {
  async resolveSuperAdminUserRow(email: string, userId?: string | null): Promise<{
    id: string;
    email: string;
    fullName: string;
    totpEnabled: boolean;
    totpSecretEncrypted: string | null;
    totpVerifiedAt: string | null;
    totpBackupCodesHash: string[];
    sessionTimeoutMinutes: number;
  } | null> {
    const res = await runWithTenantContext(null, true, () =>
      query<any>(
        `SELECT id, email, full_name,
                COALESCE(totp_enabled, FALSE) AS totp_enabled,
                totp_secret_encrypted,
                totp_verified_at,
                COALESCE(totp_backup_codes_hash, '[]'::jsonb) AS totp_backup_codes_hash,
                COALESCE(session_timeout_minutes, 30) AS session_timeout_minutes
         FROM public.users
         WHERE is_platform_super_admin = TRUE
           AND ($1::uuid IS NOT NULL AND id = $1::uuid OR LOWER(TRIM(email)) = LOWER(TRIM($2)))
         LIMIT 1`,
        [userId || null, email]
      )
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      email: String(row.email),
      fullName: String(row.full_name || row.email),
      totpEnabled: Boolean(row.totp_enabled),
      totpSecretEncrypted: row.totp_secret_encrypted ? String(row.totp_secret_encrypted) : null,
      totpVerifiedAt: row.totp_verified_at ? new Date(row.totp_verified_at).toISOString() : null,
      totpBackupCodesHash: Array.isArray(row.totp_backup_codes_hash) ? row.totp_backup_codes_hash.map(String) : [],
      sessionTimeoutMinutes: Number(row.session_timeout_minutes || 30),
    };
  }

  async ensurePlatformAdminDbRow(email: string, fullName = 'BUSINZ Platform Super Admin'): Promise<string> {
    const existing = await this.resolveSuperAdminUserRow(email, null);
    if (existing) return existing.id;
    const dummyHash = await bcrypt.hash(crypto.randomBytes(24).toString('base64url'), BCRYPT_ROUNDS);
    const ins = await runWithTenantContext(null, true, () =>
      query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
         VALUES ($1, $2, $3, TRUE, 'PLATFORM_SUPER_ADMIN', 'ACTIVE', FALSE)
         ON CONFLICT ((LOWER(TRIM(email)))) DO UPDATE SET is_platform_super_admin = TRUE, platform_role = 'PLATFORM_SUPER_ADMIN'
         RETURNING id`,
        [email.trim().toLowerCase(), fullName, dummyHash]
      )
    );
    return String(ins.rows[0].id);
  }

  async getSecuritySettings(email: string, userId?: string | null) {
    const row = await this.resolveSuperAdminUserRow(email, userId);
    return {
      email: row?.email || email,
      totpEnabled: Boolean(row?.totpEnabled),
      totpVerifiedAt: row?.totpVerifiedAt || null,
      backupCodesRemaining: row?.totpBackupCodesHash?.length || 0,
      sessionTimeoutMinutes: row?.sessionTimeoutMinutes || 30,
      privacyEnforcement: {
        employeeSalaryHidden: true,
        bankDetailsHidden: true,
        documentsHidden: true,
        gpsLocationHidden: true,
      },
    };
  }

  async initiateTotpSetup(email: string, userId?: string | null, ipAddress?: string | null) {
    const dbUserId = (await this.resolveSuperAdminUserRow(email, userId))?.id || (await this.ensurePlatformAdminDbRow(email));
    const secret = generateBase32Secret(20);
    const encrypted = encryptCredential(secret);
    await runWithTenantContext(null, true, () =>
      query(
        `UPDATE public.users
         SET totp_secret_encrypted = $2, updated_at = NOW()
         WHERE id = $1::uuid`,
        [dbUserId, encrypted]
      )
    );
    await recordSuperAdminAudit({
      actorUserId: dbUserId,
      actorEmail: email,
      action: 'SUPER_ADMIN_2FA_SETUP_INITIATED',
      targetEntityType: 'users',
      targetEntityId: dbUserId,
      reason: 'Generated new TOTP authenticator secret',
      ipAddress,
    });
    return {
      secret,
      otpauthUri: buildOtpAuthUri(email, secret),
      issuer: 'BUSINZ HRMS',
      account: email,
    };
  }

  async confirmTotpSetup(email: string, code: string, userId?: string | null, ipAddress?: string | null) {
    const row = await this.resolveSuperAdminUserRow(email, userId);
    if (!row || !row.totpSecretEncrypted) {
      throw Object.assign(new Error('Start 2FA setup first before verifying the code.'), {
        statusCode: 400,
        code: 'MFA_SETUP_NOT_STARTED',
      });
    }
    const secret = decryptCredential(row.totpSecretEncrypted);
    if (!verifyTotpCode(secret, code)) {
      throw Object.assign(new Error('Invalid 6-digit authenticator code. Please try again.'), {
        statusCode: 400,
        code: 'INVALID_MFA_CODE',
      });
    }

    const backupCodes: string[] = [];
    const backupHashes: string[] = [];
    for (let i = 0; i < 8; i++) {
      const codeStr = `${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      backupCodes.push(codeStr);
      backupHashes.push(sha256Hex(codeStr));
    }

    await runWithTenantContext(null, true, () =>
      query(
        `UPDATE public.users
         SET totp_enabled = TRUE,
             totp_verified_at = NOW(),
             totp_backup_codes_hash = $2::jsonb,
             updated_at = NOW()
         WHERE id = $1::uuid`,
        [row.id, JSON.stringify(backupHashes)]
      )
    );

    await recordSuperAdminAudit({
      actorUserId: row.id,
      actorEmail: row.email,
      action: 'SUPER_ADMIN_2FA_ENABLED',
      targetEntityType: 'users',
      targetEntityId: row.id,
      oldValues: { totpEnabled: row.totpEnabled },
      newValues: { totpEnabled: true, backupCodesGenerated: backupCodes.length },
      reason: 'Enabled two-factor authentication for Super Admin login',
      ipAddress,
    });

    return {
      totpEnabled: true,
      backupCodes,
    };
  }

  async disableTotp(email: string, code: string, reason: string, userId?: string | null, ipAddress?: string | null) {
    const row = await this.resolveSuperAdminUserRow(email, userId);
    if (!row || !row.totpEnabled) {
      throw Object.assign(new Error('Two-factor authentication is not currently enabled.'), {
        statusCode: 400,
        code: 'MFA_NOT_ENABLED',
      });
    }
    const valid = await this.verifyUserMfaCode(row.email, code, row.id);
    if (!valid) {
      throw Object.assign(new Error('Invalid authenticator or backup code.'), {
        statusCode: 400,
        code: 'INVALID_MFA_CODE',
      });
    }

    await runWithTenantContext(null, true, () =>
      query(
        `UPDATE public.users
         SET totp_enabled = FALSE,
             totp_secret_encrypted = NULL,
             totp_backup_codes_hash = '[]'::jsonb,
             updated_at = NOW()
         WHERE id = $1::uuid`,
        [row.id]
      )
    );

    await recordSuperAdminAudit({
      actorUserId: row.id,
      actorEmail: row.email,
      action: 'SUPER_ADMIN_2FA_DISABLED',
      targetEntityType: 'users',
      targetEntityId: row.id,
      oldValues: { totpEnabled: true },
      newValues: { totpEnabled: false },
      reason: reason || 'Disabled two-factor authentication',
      ipAddress,
    });

    return { totpEnabled: false };
  }

  async verifyUserMfaCode(email: string, rawCode: string, userId?: string | null): Promise<boolean> {
    const row = await this.resolveSuperAdminUserRow(email, userId);
    if (!row || !row.totpEnabled || !row.totpSecretEncrypted) return false;

    const secret = decryptCredential(row.totpSecretEncrypted);
    if (verifyTotpCode(secret, rawCode)) return true;

    // Check single-use backup recovery codes
    const normalized = String(rawCode || '').trim().toUpperCase();
    const hashed = sha256Hex(normalized);
    const idx = row.totpBackupCodesHash.indexOf(hashed);
    if (idx >= 0) {
      const remaining = [...row.totpBackupCodesHash];
      remaining.splice(idx, 1);
      await runWithTenantContext(null, true, () =>
        query(
          `UPDATE public.users SET totp_backup_codes_hash = $2::jsonb, updated_at = NOW() WHERE id = $1::uuid`,
          [row.id, JSON.stringify(remaining)]
        )
      );
      return true;
    }
    return false;
  }

  async updateSessionTimeout(
    email: string,
    minutes: number,
    userId?: string | null,
    ipAddress?: string | null
  ): Promise<{ sessionTimeoutMinutes: number }> {
    const cleanMins = Math.floor(Number(minutes));
    if (!Number.isFinite(cleanMins) || cleanMins < 5 || cleanMins > 480) {
      throw Object.assign(new Error('Session timeout must be between 5 and 480 minutes.'), {
        statusCode: 400,
        code: 'INVALID_SESSION_TIMEOUT',
      });
    }
    const existing = await this.resolveSuperAdminUserRow(email, userId);
    const dbUserId = existing?.id || (await this.ensurePlatformAdminDbRow(email));
    const oldVal = existing?.sessionTimeoutMinutes || 30;

    await runWithTenantContext(null, true, () =>
      query(
        `UPDATE public.users SET session_timeout_minutes = $2, updated_at = NOW() WHERE id = $1::uuid`,
        [dbUserId, cleanMins]
      )
    );

    await recordSuperAdminAudit({
      actorUserId: dbUserId,
      actorEmail: email,
      action: 'SUPER_ADMIN_SESSION_TIMEOUT_UPDATED',
      targetEntityType: 'users',
      targetEntityId: dbUserId,
      oldValues: { sessionTimeoutMinutes: oldVal },
      newValues: { sessionTimeoutMinutes: cleanMins },
      reason: `Changed Super Admin session timeout from ${oldVal}m to ${cleanMins}m`,
      ipAddress,
    });

    return { sessionTimeoutMinutes: cleanMins };
  }

  /**
   * Issues a 48-hour single-use SHA-256 hashed onboarding invite link for any company user
   * (CEO, HR Manager, Department Manager, Finance Manager, or Employee).
   * Invalidates any prior unused invite for the same email in the same company.
   */
  async issueEmployeeOnboardingInvite(params: {
    companyId: string;
    employeeRecordId?: string | null;
    email: string;
    fullName?: string | null;
    employeeCode?: string | null;
    roleLabel?: string | null;
    actorEmail: string;
    expiresHours?: number;
  }): Promise<{ email: string; invitePath: string; expiresAt: string; roleLabel: string }> {
    const cleanCompanyId = String(params.companyId || '').trim();
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    const roleLabel = String(params.roleLabel || 'Employee').trim() || 'Employee';
    const expiresHours = Math.max(1, Math.min(168, Math.floor(params.expiresHours || 48)));

    if (!cleanCompanyId || !cleanEmail || !cleanEmail.includes('@')) {
      throw Object.assign(new Error('Valid company and recipient email are required to issue an invite link.'), {
        statusCode: 400,
        code: 'INVALID_INVITE_INPUT',
      });
    }
    if (!(await hasDatabaseTable('company_admin_invites'))) {
      throw Object.assign(new Error('Onboarding invite storage is not available.'), {
        statusCode: 500,
        code: 'INVITES_UNAVAILABLE',
      });
    }

    const hasEmpCol = await hasDatabaseColumn('company_admin_invites', 'employee_record_id').catch(() => false);
    const hasRoleCol = await hasDatabaseColumn('company_admin_invites', 'invite_role').catch(() => false);
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + expiresHours * 60 * 60 * 1000).toISOString();

    await runWithTenantContext(cleanCompanyId, true, () =>
      withTransaction(async (client) => {
        let userId: string | null = null;
        const userRes = await client.query<{ id: string }>(
          `SELECT id FROM public.users WHERE LOWER(TRIM(email)) = $1 LIMIT 1`,
          [cleanEmail]
        );
        if (userRes.rows[0]?.id) {
          userId = String(userRes.rows[0].id);
        } else {
          const placeholderHash = await bcrypt.hash(crypto.randomBytes(24).toString('base64url'), BCRYPT_ROUNDS);
          const uIns = await client.query<{ id: string }>(
            `INSERT INTO public.users (email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
             VALUES ($1, $2, $3, FALSE, NULL, 'ACTIVE', TRUE)
             RETURNING id`,
            [cleanEmail, String(params.fullName || cleanEmail).trim(), placeholderHash]
          );
          userId = String(uIns.rows[0].id);
        }

        // Ensure company_memberships row exists for this company
        const roleKey = roleLabel.toLowerCase().includes('ceo')
          ? 'ceo'
          : roleLabel.toLowerCase().includes('hr')
            ? 'hr_manager'
            : roleLabel.toLowerCase().includes('finance') || roleLabel.toLowerCase().includes('account')
              ? 'finance_manager'
              : roleLabel.toLowerCase().includes('manager')
                ? 'department_manager'
                : 'employee';
        await client.query(
          `INSERT INTO public.company_memberships (
             user_id, company_id, employee_record_id, employee_code,
             role_key, role_label, status, is_billing_admin, is_default
           )
           VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, 'ACTIVE', $7, FALSE)
           ON CONFLICT (user_id, company_id) DO UPDATE SET
             employee_record_id = COALESCE(EXCLUDED.employee_record_id, public.company_memberships.employee_record_id),
             employee_code = COALESCE(EXCLUDED.employee_code, public.company_memberships.employee_code),
             role_key = EXCLUDED.role_key,
             role_label = EXCLUDED.role_label,
             status = 'ACTIVE',
             revoked_at = NULL,
             updated_at = NOW()`,
          [
            userId,
            cleanCompanyId,
            params.employeeRecordId || null,
            params.employeeCode || null,
            roleKey,
            roleLabel,
            roleKey === 'ceo',
          ]
        );

        // Invalidate any prior unused invite for this user in this company
        await client.query(
          `UPDATE public.company_admin_invites
           SET expires_at = NOW() - INTERVAL '1 second'
           WHERE company_id = $1 AND LOWER(TRIM(email)) = $2 AND used_at IS NULL`,
          [cleanCompanyId, cleanEmail]
        );

        if (hasEmpCol && hasRoleCol) {
          await client.query(
            `INSERT INTO public.company_admin_invites (
               company_id, user_id, employee_record_id, email, invite_role, token_hash, expires_at, created_by_email
             )
             VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7::timestamptz, $8)`,
            [
              cleanCompanyId,
              userId,
              params.employeeRecordId || null,
              cleanEmail,
              roleLabel,
              tokenHash,
              expiresAt,
              params.actorEmail,
            ]
          );
        } else {
          await client.query(
            `INSERT INTO public.company_admin_invites (company_id, user_id, email, token_hash, expires_at, created_by_email)
             VALUES ($1, $2::uuid, $3, $4, $5::timestamptz, $6)`,
            [cleanCompanyId, userId, cleanEmail, tokenHash, expiresAt, params.actorEmail]
          );
        }
      })
    );

    return {
      email: cleanEmail,
      invitePath: `/accept-invite?token=${rawToken}`,
      expiresAt,
      roleLabel,
    };
  }

  /**
   * Validates a one-time onboarding invite token (CEO, HR, Manager, or Employee) and lets the
   * invited user choose their own password securely.
   */
  async acceptCompanyAdminInvite(token: string, newPassword: string): Promise<{
    email: string;
    companyId: string;
    companyName: string;
    roleLabel: string;
  }> {
    const cleanToken = String(token || '').trim();
    const cleanPassword = String(newPassword || '');
    if (!cleanToken || cleanToken.length < 16) {
      throw Object.assign(new Error('Invalid invite link.'), { statusCode: 400, code: 'INVALID_INVITE_TOKEN' });
    }
    if (cleanPassword.length < 8) {
      throw Object.assign(new Error('Password must be at least 8 characters long.'), {
        statusCode: 400,
        code: 'WEAK_PASSWORD',
      });
    }

    const tokenHash = sha256Hex(cleanToken);
    const pwHash = await bcrypt.hash(cleanPassword, BCRYPT_ROUNDS);

    return runWithTenantContext(null, true, () =>
      withTransaction(async (client) => {
        const invRes = await client.query<any>(
          `SELECT cai.*, c.name AS company_name
           FROM public.company_admin_invites cai
           JOIN public.companies c ON c.id = cai.company_id
           WHERE cai.token_hash = $1
           FOR UPDATE OF cai`,
          [tokenHash]
        );
        const invite = invRes.rows[0];
        if (!invite) {
          throw Object.assign(new Error('This invite link is invalid or has already been removed.'), {
            statusCode: 404,
            code: 'INVITE_NOT_FOUND',
          });
        }
        if (invite.used_at) {
          throw Object.assign(new Error('This invite link has already been used.'), {
            statusCode: 409,
            code: 'INVITE_ALREADY_USED',
          });
        }
        if (new Date(invite.expires_at).getTime() < Date.now()) {
          throw Object.assign(new Error('This invite link has expired. Ask your HR or company administrator to resend a new invite.'), {
            statusCode: 410,
            code: 'INVITE_EXPIRED',
          });
        }

        await client.query(
          `UPDATE public.users
           SET password_hash = $2,
               must_change_password = FALSE,
               account_status = 'ACTIVE',
               updated_at = NOW()
           WHERE id = $1::uuid`,
          [invite.user_id, pwHash]
        );

        await client.query(
          `UPDATE public.employees
           SET password = $3,
               must_change_password = FALSE,
               account_status = 'ACTIVE',
               updated_at = NOW()
           WHERE company_id = $1 AND LOWER(TRIM(email::text)) = LOWER(TRIM($2))`,
          [invite.company_id, invite.email, pwHash]
        );

        await client.query(
          `UPDATE public.company_admin_invites SET used_at = NOW() WHERE id = $1::uuid`,
          [invite.id]
        );

        return {
          email: String(invite.email),
          companyId: String(invite.company_id),
          companyName: String(invite.company_name),
          roleLabel: String(invite.invite_role || 'HRMS'),
        };
      })
    );
  }
}

export const superAdminSecurityService = new SuperAdminSecurityService();
