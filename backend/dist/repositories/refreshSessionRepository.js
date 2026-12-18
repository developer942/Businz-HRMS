import crypto from 'crypto';
import { hasDatabaseColumn, hasDatabaseTable, query } from '../config/database.js';
import { env } from '../config/env.js';
export const REFRESH_COOKIE_NAME = 'businz_hrms_rt';
// Persistent employee/mobile login longevity:
// Once signed in, employees remain authenticated until they explicitly log out,
// change their password, are deactivated, or their company workspace is suspended.
// - 365-day sliding inactivity window (extended by +365 days on every refresh)
// - 10-year hard ceiling so active staff are never forcibly signed out
// - 300-second rotation grace window for rotating cookie sessions
export const SLIDING_TTL_MS = 365 * 24 * 60 * 60 * 1000;
export const ABSOLUTE_MAX_TTL_MS = 10 * 365 * 24 * 60 * 60 * 1000;
export const ROTATION_GRACE_MS = 300 * 1000;
const isIsolatedTestEnv = () => (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true' || env.NODE_ENV === 'test') &&
    !query?.mock;
const hashRefreshToken = (rawToken) => crypto.createHash('sha256').update(rawToken).digest('hex');
const generateRawRefreshToken = () => crypto.randomBytes(48).toString('base64url');
// In-memory store strictly for isolated unit tests without a DB mock
const memorySessionsByHash = new Map();
let schemaEnsured = false;
let schemaEnsurePromise = null;
async function ensureRefreshTable() {
    if (isIsolatedTestEnv())
        return false;
    if (schemaEnsured)
        return true;
    if (!schemaEnsurePromise) {
        schemaEnsurePromise = (async () => {
            try {
                // Non-owner application roles (e.g. hrms_app_user with NOBYPASSRLS) have
                // SELECT/INSERT/UPDATE/DELETE privileges on public.auth_refresh_tokens,
                // NOT table ownership for CREATE INDEX. Verify table existence first so
                // production NEVER fails DDL ownership checks and falls back to RAM!
                const exists = await hasDatabaseTable('auth_refresh_tokens');
                if (exists) {
                    schemaEnsured = true;
                    return;
                }
                await query(`
          CREATE TABLE IF NOT EXISTS public.auth_refresh_tokens (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id TEXT NOT NULL,
            employee_code TEXT NOT NULL,
            token_hash TEXT NOT NULL UNIQUE,
            token_family UUID NOT NULL,
            replaced_by_hash TEXT NULL,
            grace_until TIMESTAMPTZ NULL,
            auth_method TEXT NOT NULL DEFAULT 'password',
            user_agent TEXT NULL,
            ip_address TEXT NULL,
            absolute_expires_at TIMESTAMPTZ NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL,
            revoked_at TIMESTAMPTZ NULL,
            last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_employee_active
            ON public.auth_refresh_tokens (LOWER(employee_code))
            WHERE revoked_at IS NULL;
          CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_family
            ON public.auth_refresh_tokens (token_family);
        `);
                schemaEnsured = true;
            }
            catch (err) {
                schemaEnsurePromise = null;
                throw err;
            }
        })();
    }
    try {
        await schemaEnsurePromise;
        return true;
    }
    catch (err) {
        // In production, never silently fall back to an empty RAM Map — propagating
        // the error causes /auth/refresh to return 503 (transient) instead of 401 logout.
        if (env.NODE_ENV === 'production' && !isIsolatedTestEnv()) {
            throw err;
        }
        return false;
    }
}
const mapRow = (row) => ({
    id: String(row.id),
    userId: String(row.user_id),
    platformUserId: row.platform_user_id ? String(row.platform_user_id) : null,
    activeCompanyId: row.active_company_id ? String(row.active_company_id) : null,
    membershipId: row.membership_id ? String(row.membership_id) : null,
    employeeCode: String(row.employee_code),
    tokenHash: String(row.token_hash),
    tokenFamily: String(row.token_family),
    replacedByHash: row.replaced_by_hash ? String(row.replaced_by_hash) : null,
    graceUntil: row.grace_until ? new Date(row.grace_until) : null,
    authMethod: (row.auth_method || 'password'),
    userAgent: row.user_agent || null,
    ipAddress: row.ip_address || null,
    absoluteExpiresAt: new Date(row.absolute_expires_at),
    expiresAt: new Date(row.expires_at),
    revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
    lastUsedAt: new Date(row.last_used_at),
    createdAt: new Date(row.created_at),
});
export class RefreshSessionRepository {
    resetMemoryStoreForTests() {
        memorySessionsByHash.clear();
        schemaEnsured = false;
        schemaEnsurePromise = null;
    }
    hashToken(token) {
        return hashRefreshToken(token);
    }
    async createSession(params) {
        const rawToken = generateRawRefreshToken();
        const tokenHash = hashRefreshToken(rawToken);
        const tokenFamily = crypto.randomUUID();
        const now = Date.now();
        const slidingMs = Math.max(60_000, Number(params.slidingTtlMs || SLIDING_TTL_MS));
        const absoluteMs = Math.max(slidingMs, Number(params.absoluteMaxTtlMs || ABSOLUTE_MAX_TTL_MS));
        const expiresAt = new Date(now + slidingMs);
        const absoluteExpiresAt = new Date(now + absoluteMs);
        const authMethod = params.authMethod || 'password';
        const useDb = await ensureRefreshTable();
        if (!useDb) {
            const rec = {
                id: crypto.randomUUID(),
                userId: params.userId,
                platformUserId: params.platformUserId || null,
                activeCompanyId: params.activeCompanyId || null,
                membershipId: params.membershipId || null,
                employeeCode: params.employeeCode,
                tokenHash,
                tokenFamily,
                replacedByHash: null,
                graceUntil: null,
                authMethod,
                userAgent: params.userAgent || null,
                ipAddress: params.ipAddress || null,
                absoluteExpiresAt,
                expiresAt,
                revokedAt: null,
                lastUsedAt: new Date(now),
                createdAt: new Date(now),
            };
            memorySessionsByHash.set(tokenHash, rec);
            return { refreshToken: rawToken, expiresAt, tokenFamily };
        }
        const hasTenantCols = await hasDatabaseColumn('auth_refresh_tokens', 'active_company_id').catch(() => false);
        if (hasTenantCols) {
            await query(`INSERT INTO public.auth_refresh_tokens
           (user_id, platform_user_id, active_company_id, membership_id, employee_code, token_hash, token_family, auth_method, user_agent, ip_address, absolute_expires_at, expires_at)
         VALUES ($1, $2::uuid, $3, $4::uuid, $5, $6, $7::uuid, $8, $9, $10, $11, $12)`, [
                params.userId,
                params.platformUserId || null,
                params.activeCompanyId || null,
                params.membershipId || null,
                params.employeeCode,
                tokenHash,
                tokenFamily,
                authMethod,
                params.userAgent ? params.userAgent.slice(0, 250) : null,
                params.ipAddress ? params.ipAddress.slice(0, 64) : null,
                absoluteExpiresAt.toISOString(),
                expiresAt.toISOString(),
            ]);
        }
        else {
            await query(`INSERT INTO public.auth_refresh_tokens
           (user_id, employee_code, token_hash, token_family, auth_method, user_agent, ip_address, absolute_expires_at, expires_at)
         VALUES ($1, $2, $3, $4::uuid, $5, $6, $7, $8, $9)`, [
                params.userId,
                params.employeeCode,
                tokenHash,
                tokenFamily,
                authMethod,
                params.userAgent ? params.userAgent.slice(0, 250) : null,
                params.ipAddress ? params.ipAddress.slice(0, 64) : null,
                absoluteExpiresAt.toISOString(),
                expiresAt.toISOString(),
            ]);
        }
        // Opportunistic expired token pruning (~2% of logins)
        if (Math.random() < 0.02) {
            void query(`DELETE FROM public.auth_refresh_tokens WHERE expires_at < NOW() - INTERVAL '7 days' OR revoked_at < NOW() - INTERVAL '7 days'`).catch(() => { });
        }
        return { refreshToken: rawToken, expiresAt, tokenFamily };
    }
    /**
     * Rotates a refresh token safely with a 20-second concurrent grace window so
     * simultaneous API calls or multiple browser tabs refreshing at the same instant
     * never invalidate an employee's valid session.
     */
    async rotateSession(rawToken, meta) {
        if (!rawToken || rawToken.length < 24) {
            return { status: 'INVALID' };
        }
        const tokenHash = hashRefreshToken(rawToken);
        const now = new Date();
        const useDb = await ensureRefreshTable();
        if (!useDb) {
            const existing = memorySessionsByHash.get(tokenHash);
            if (!existing)
                return { status: 'INVALID' };
            if (existing.revokedAt)
                return { status: 'REVOKED' };
            if (existing.expiresAt <= now || existing.absoluteExpiresAt <= now)
                return { status: 'EXPIRED' };
            if (existing.replacedByHash) {
                if (existing.graceUntil && existing.graceUntil > now) {
                    // Concurrent refresh within grace window: allow without revoking family
                    return { status: 'GRACE_REUSED', session: existing };
                }
                // Replay outside grace window: revoke entire token family
                for (const rec of memorySessionsByHash.values()) {
                    if (rec.tokenFamily === existing.tokenFamily && !rec.revokedAt) {
                        rec.revokedAt = now;
                    }
                }
                return { status: 'REPLAY_DETECTED' };
            }
            const newRawToken = generateRawRefreshToken();
            const newHash = hashRefreshToken(newRawToken);
            const nextExpiry = new Date(Math.min(existing.absoluteExpiresAt.getTime(), now.getTime() + SLIDING_TTL_MS));
            existing.replacedByHash = newHash;
            existing.graceUntil = new Date(now.getTime() + ROTATION_GRACE_MS);
            existing.lastUsedAt = now;
            const rotated = {
                ...existing,
                id: crypto.randomUUID(),
                tokenHash: newHash,
                replacedByHash: null,
                graceUntil: null,
                expiresAt: nextExpiry,
                lastUsedAt: now,
                createdAt: now,
            };
            memorySessionsByHash.set(newHash, rotated);
            return { status: 'ROTATED', session: rotated, newRefreshToken: newRawToken, newExpiresAt: nextExpiry };
        }
        const foundRes = await query(`SELECT * FROM public.auth_refresh_tokens WHERE token_hash = $1 LIMIT 1`, [tokenHash]);
        if (!foundRes.rows.length) {
            return { status: 'INVALID' };
        }
        const existing = mapRow(foundRes.rows[0]);
        if (existing.revokedAt) {
            return { status: 'REVOKED' };
        }
        if (existing.expiresAt <= now || existing.absoluteExpiresAt <= now) {
            return { status: 'EXPIRED' };
        }
        // Check if another concurrent tab/request already rotated this token within the grace window
        if (existing.replacedByHash) {
            if (existing.graceUntil && existing.graceUntil > now) {
                return { status: 'GRACE_REUSED', session: existing };
            }
            // Replay after grace window: revoke the entire family to protect against token theft
            await query(`UPDATE public.auth_refresh_tokens SET revoked_at = NOW() WHERE token_family = $1::uuid AND revoked_at IS NULL`, [existing.tokenFamily]);
            return { status: 'REPLAY_DETECTED' };
        }
        const newRawToken = generateRawRefreshToken();
        const newHash = hashRefreshToken(newRawToken);
        const nextExpiry = new Date(Math.min(existing.absoluteExpiresAt.getTime(), now.getTime() + SLIDING_TTL_MS));
        const graceUntil = new Date(now.getTime() + ROTATION_GRACE_MS);
        // Atomic conditional update prevents race where two concurrent requests both try to rotate the same row
        const claimRes = await query(`UPDATE public.auth_refresh_tokens
       SET replaced_by_hash = $2, grace_until = $3, last_used_at = NOW()
       WHERE id = $1::uuid AND replaced_by_hash IS NULL AND revoked_at IS NULL
       RETURNING id`, [existing.id, newHash, graceUntil.toISOString()]);
        if (!claimRes.rowCount) {
            // Another concurrent request won the rotation race right before us — treat as grace reuse!
            const refetch = await query(`SELECT * FROM public.auth_refresh_tokens WHERE id = $1::uuid LIMIT 1`, [existing.id]);
            const latest = refetch.rows[0] ? mapRow(refetch.rows[0]) : null;
            if (latest && !latest.revokedAt && latest.graceUntil && latest.graceUntil > now) {
                return { status: 'GRACE_REUSED', session: latest };
            }
            return { status: 'REVOKED' };
        }
        const hasTenantCols = await hasDatabaseColumn('auth_refresh_tokens', 'active_company_id').catch(() => false);
        const insertRes = hasTenantCols
            ? await query(`INSERT INTO public.auth_refresh_tokens
             (user_id, platform_user_id, active_company_id, membership_id, employee_code, token_hash, token_family, auth_method, user_agent, ip_address, absolute_expires_at, expires_at)
           VALUES ($1, $2::uuid, $3, $4::uuid, $5, $6, $7::uuid, $8, $9, $10, $11, $12)
           RETURNING *`, [
                existing.userId,
                existing.platformUserId || null,
                existing.activeCompanyId || null,
                existing.membershipId || null,
                existing.employeeCode,
                newHash,
                existing.tokenFamily,
                existing.authMethod,
                (meta?.userAgent || existing.userAgent || '').slice(0, 250) || null,
                (meta?.ipAddress || existing.ipAddress || '').slice(0, 64) || null,
                existing.absoluteExpiresAt.toISOString(),
                nextExpiry.toISOString(),
            ])
            : await query(`INSERT INTO public.auth_refresh_tokens
             (user_id, employee_code, token_hash, token_family, auth_method, user_agent, ip_address, absolute_expires_at, expires_at)
           VALUES ($1, $2, $3, $4::uuid, $5, $6, $7, $8, $9)
           RETURNING *`, [
                existing.userId,
                existing.employeeCode,
                newHash,
                existing.tokenFamily,
                existing.authMethod,
                (meta?.userAgent || existing.userAgent || '').slice(0, 250) || null,
                (meta?.ipAddress || existing.ipAddress || '').slice(0, 64) || null,
                existing.absoluteExpiresAt.toISOString(),
                nextExpiry.toISOString(),
            ]);
        return {
            status: 'ROTATED',
            session: insertRes.rows[0] ? mapRow(insertRes.rows[0]) : existing,
            newRefreshToken: newRawToken,
            newExpiresAt: nextExpiry,
        };
    }
    /**
     * Persistent non-rotating sliding renewal for native mobile clients.
     * Extends `expires_at` by +SLIDING_TTL_MS in PostgreSQL without invalidating
     * the device's stored refresh token, so dropped cellular responses or concurrent
     * background/foreground wakes NEVER trigger false REPLAY_DETECTED logouts.
     * Still strictly enforces explicit logout (`revoked_at`), password change revocation,
     * account deactivation, and absolute expiry ceilings (including short Super Admin windows).
     */
    async renewSession(rawToken, meta) {
        if (!rawToken || rawToken.length < 24) {
            return { status: 'INVALID' };
        }
        const tokenHash = hashRefreshToken(rawToken);
        const now = new Date();
        const slidingMs = Math.max(60_000, Number(meta?.slidingTtlMs || SLIDING_TTL_MS));
        const useDb = await ensureRefreshTable();
        if (!useDb) {
            const existing = memorySessionsByHash.get(tokenHash);
            if (!existing)
                return { status: 'INVALID' };
            if (existing.revokedAt)
                return { status: 'REVOKED' };
            if (existing.expiresAt <= now || existing.absoluteExpiresAt <= now)
                return { status: 'EXPIRED' };
            // If this token belongs to a family where any token was explicitly revoked, deny renewal
            for (const rec of memorySessionsByHash.values()) {
                if (rec.tokenFamily === existing.tokenFamily && rec.revokedAt) {
                    return { status: 'REVOKED' };
                }
            }
            const effectiveSlidingMs = existing.activeCompanyId === 'platform'
                ? Math.min(slidingMs, 30 * 60 * 1000)
                : slidingMs;
            const nextExpiry = new Date(Math.min(existing.absoluteExpiresAt.getTime(), now.getTime() + effectiveSlidingMs));
            existing.expiresAt = nextExpiry;
            existing.lastUsedAt = now;
            if (meta?.userAgent)
                existing.userAgent = meta.userAgent.slice(0, 250);
            if (meta?.ipAddress)
                existing.ipAddress = meta.ipAddress.slice(0, 64);
            return {
                status: 'RENEWED',
                session: existing,
                newRefreshToken: rawToken,
                newExpiresAt: nextExpiry,
            };
        }
        const foundRes = await query(`SELECT * FROM public.auth_refresh_tokens WHERE token_hash = $1 LIMIT 1`, [tokenHash]);
        if (!foundRes.rows.length) {
            return { status: 'INVALID' };
        }
        const existing = mapRow(foundRes.rows[0]);
        if (existing.revokedAt) {
            return { status: 'REVOKED' };
        }
        if (existing.expiresAt <= now || existing.absoluteExpiresAt <= now) {
            return { status: 'EXPIRED' };
        }
        // Verify no token in this session family was explicitly revoked (e.g. logout/password reset)
        const familyRevokedRes = await query(`SELECT EXISTS (
         SELECT 1 FROM public.auth_refresh_tokens
         WHERE token_family = $1::uuid AND revoked_at IS NOT NULL
       ) AS revoked`, [existing.tokenFamily]);
        if (familyRevokedRes.rows[0]?.revoked) {
            return { status: 'REVOKED' };
        }
        const effectiveSlidingMs = existing.activeCompanyId === 'platform'
            ? Math.min(slidingMs, 30 * 60 * 1000)
            : slidingMs;
        const nextExpiry = new Date(Math.min(existing.absoluteExpiresAt.getTime(), now.getTime() + effectiveSlidingMs));
        const updatedRes = await query(`UPDATE public.auth_refresh_tokens
       SET expires_at = $2,
           last_used_at = NOW(),
           user_agent = COALESCE($3, user_agent),
           ip_address = COALESCE($4, ip_address)
       WHERE id = $1::uuid AND revoked_at IS NULL
       RETURNING *`, [
            existing.id,
            nextExpiry.toISOString(),
            meta?.userAgent ? meta.userAgent.slice(0, 250) : null,
            meta?.ipAddress ? meta.ipAddress.slice(0, 64) : null,
        ]);
        if (!updatedRes.rows.length) {
            return { status: 'REVOKED' };
        }
        return {
            status: 'RENEWED',
            session: mapRow(updatedRes.rows[0]),
            newRefreshToken: rawToken,
            newExpiresAt: nextExpiry,
        };
    }
    async revokeByRawToken(rawToken) {
        if (!rawToken)
            return;
        const tokenHash = hashRefreshToken(rawToken);
        const useDb = await ensureRefreshTable();
        if (!useDb) {
            const existing = memorySessionsByHash.get(tokenHash);
            if (existing) {
                const now = new Date();
                for (const rec of memorySessionsByHash.values()) {
                    if (rec.tokenFamily === existing.tokenFamily && !rec.revokedAt) {
                        rec.revokedAt = now;
                    }
                }
            }
            return;
        }
        await query(`UPDATE public.auth_refresh_tokens
       SET revoked_at = NOW()
       WHERE token_family IN (
         SELECT token_family FROM public.auth_refresh_tokens WHERE token_hash = $1
       ) AND revoked_at IS NULL`, [tokenHash]).catch(() => { });
    }
    async revokeAllForUser(employeeCodeOrUserId) {
        const clean = String(employeeCodeOrUserId || '').trim().toLowerCase();
        if (!clean)
            return;
        const useDb = await ensureRefreshTable();
        if (!useDb) {
            const now = new Date();
            for (const rec of memorySessionsByHash.values()) {
                if (rec.employeeCode.toLowerCase() === clean ||
                    rec.userId.toLowerCase() === clean) {
                    rec.revokedAt = now;
                }
            }
            return;
        }
        await query(`UPDATE public.auth_refresh_tokens
       SET revoked_at = NOW()
       WHERE (LOWER(employee_code) = $1 OR LOWER(user_id) = $1)
         AND revoked_at IS NULL`, [clean]).catch(() => { });
    }
}
export const refreshSessionRepository = new RefreshSessionRepository();
//# sourceMappingURL=refreshSessionRepository.js.map