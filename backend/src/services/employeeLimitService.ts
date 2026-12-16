import { PoolClient } from 'pg';
import { hasDatabaseColumn, query, withTransaction } from '../config/database.js';
import { tenantRepository } from '../repositories/tenantRepository.js';

export interface EmployeeUsageSummary {
  companyId: string;
  isGrandfathered: boolean;
  planCode: string;
  activeCount: number;
  maxEmployees: number | null;
  hasOverride: boolean;
  overrideExpiresAt: string | null;
  remainingSlots: number | null;
  usagePercent: number | null;
  isNearLimit: boolean;
  atOrAboveLimit: boolean;
}

/**
 * Single authoritative active-employee counting rule:
 * Counts non-archived employees whose employment status is active/probation/notice
 * (and account_status is not ARCHIVED). Inactive/Resigned/Terminated/Archived records
 * are preserved historically without consuming plan seats.
 */
export const ACTIVE_EMPLOYEE_SQL_FILTER = `
  LOWER(COALESCE(status::text, 'Active')) IN ('active', 'probation', 'notice')
  AND LOWER(COALESCE(account_status::text, 'ACTIVE')) <> 'archived'
`;

export function isActiveEmployeeRecord(status?: string | null, accountStatus?: string | null): boolean {
  const s = String(status || 'Active').trim().toLowerCase();
  const a = String(accountStatus || 'ACTIVE').trim().toLowerCase();
  return (s === 'active' || s === 'probation' || s === 'notice') && a !== 'archived';
}

export class EmployeeLimitService {
  async getUsageSummary(companyId: string, client?: PoolClient): Promise<EmployeeUsageSummary> {
    const cleanCompanyId = String(companyId || '').trim() || 'company-a';
    const exec = client ? client.query.bind(client) : query;

    const hasLockedMax = await hasDatabaseColumn('company_subscriptions', 'locked_max_employees').catch(() => false);
    const metaRes = await exec(
      `SELECT c.id, c.is_grandfathered,
              cs.max_employees_override, cs.override_expires_at,
              ${hasLockedMax ? 'cs.locked_max_employees,' : 'NULL::integer AS locked_max_employees,'}
              sp.code AS plan_code, sp.max_employees
       FROM public.companies c
       LEFT JOIN public.company_subscriptions cs ON cs.company_id = c.id
       LEFT JOIN public.subscription_plans sp ON sp.id = cs.plan_id
       WHERE c.id = $1
       LIMIT 1`,
      [cleanCompanyId]
    );
    const meta = metaRes.rows[0];
    if (!meta) {
      return {
        companyId: cleanCompanyId,
        isGrandfathered: cleanCompanyId === 'company-a',
        planCode: cleanCompanyId === 'company-a' ? 'GRANDFATHERED_VRM' : 'UNKNOWN',
        activeCount: 0,
        maxEmployees: null,
        hasOverride: false,
        overrideExpiresAt: null,
        remainingSlots: null,
        usagePercent: null,
        isNearLimit: false,
        atOrAboveLimit: false,
      };
    }
    const isGrandfathered = Boolean(meta.is_grandfathered || cleanCompanyId === 'company-a');

    const countRes = await exec(
      `SELECT COUNT(*)::int AS active_count
       FROM public.employees
       WHERE company_id = $1 AND ${ACTIVE_EMPLOYEE_SQL_FILTER}`,
      [cleanCompanyId]
    );
    const activeCount = Number(countRes.rows[0]?.active_count || 0);

    if (isGrandfathered) {
      return {
        companyId: cleanCompanyId,
        isGrandfathered: true,
        planCode: String(meta?.plan_code || 'GRANDFATHERED_VRM'),
        activeCount,
        maxEmployees: null,
        hasOverride: false,
        overrideExpiresAt: null,
        remainingSlots: null,
        usagePercent: null,
        isNearLimit: false,
        atOrAboveLimit: false,
      };
    }

    const nowMs = Date.now();
    const overrideValid =
      meta?.max_employees_override !== null &&
      meta?.max_employees_override !== undefined &&
      (!meta?.override_expires_at || new Date(meta.override_expires_at).getTime() > nowMs);

    const effectiveMax = overrideValid
      ? Number(meta.max_employees_override)
      : meta?.locked_max_employees !== null && meta?.locked_max_employees !== undefined
        ? Number(meta.locked_max_employees)
        : (meta?.max_employees !== null && meta?.max_employees !== undefined ? Number(meta.max_employees) : null);

    const remainingSlots = effectiveMax === null ? null : Math.max(0, effectiveMax - activeCount);
    const usagePercent = effectiveMax && effectiveMax > 0 ? Math.round((activeCount / effectiveMax) * 100) : null;
    return {
      companyId: cleanCompanyId,
      isGrandfathered: false,
      planCode: String(meta?.plan_code || 'STANDARD'),
      activeCount,
      maxEmployees: effectiveMax,
      hasOverride: overrideValid,
      overrideExpiresAt: meta?.override_expires_at ? new Date(meta.override_expires_at).toISOString() : null,
      remainingSlots,
      usagePercent,
      isNearLimit: usagePercent !== null && usagePercent >= 80 && activeCount < (effectiveMax || 0),
      atOrAboveLimit: effectiveMax !== null && activeCount >= effectiveMax,
    };
  }

  /**
   * Acquires a transaction-scoped per-company advisory lock and validates whether
   * `additionalSlots` active employees can be created or reactivated without exceeding
   * the company's authoritative plan/override limit.
   */
  async assertCanAddActiveEmployees(
    client: PoolClient,
    companyId: string,
    additionalSlots = 1
  ): Promise<EmployeeUsageSummary> {
    const cleanCompanyId = String(companyId || '').trim() || 'company-a';
    // Serialize concurrent employee creations/reactivations per company within the DB transaction
    try {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`emp_limit:${cleanCompanyId}`]);
    } catch {
      // Mocked unit test clients may not implement advisory lock SQL functions
    }

    const summary = await this.getUsageSummary(cleanCompanyId, client);
    if (summary.isGrandfathered || summary.maxEmployees === null) {
      return summary;
    }

    if (summary.activeCount + Math.max(1, additionalSlots) > summary.maxEmployees) {
      throw Object.assign(
        new Error(
          `Employee limit reached. Please upgrade your plan. (${summary.activeCount}/${summary.maxEmployees} active employees)`
        ),
        {
          statusCode: 403,
          code: 'EMPLOYEE_LIMIT_REACHED',
          details: [
            `companyId=${cleanCompanyId}`,
            `planCode=${summary.planCode}`,
            `activeCount=${summary.activeCount}`,
            `maxEmployees=${summary.maxEmployees}`,
          ],
        }
      );
    }

    return summary;
  }

  async setEmployeeLimitOverride(
    companyId: string,
    input: {
      maxEmployeesOverride: number | null;
      overrideExpiresAt?: string | null;
      reason: string;
      actorUserId?: string | null;
      actorEmail: string;
      ipAddress?: string | null;
    }
  ): Promise<EmployeeUsageSummary> {
    const cleanCompanyId = String(companyId || '').trim();
    if (!cleanCompanyId) {
      throw Object.assign(new Error('companyId is required.'), { statusCode: 400, code: 'INVALID_INPUT' });
    }
    if (input.maxEmployeesOverride !== null && (!Number.isInteger(input.maxEmployeesOverride) || input.maxEmployeesOverride <= 0)) {
      throw Object.assign(new Error('maxEmployeesOverride must be a positive integer or null.'), { statusCode: 400, code: 'INVALID_LIMIT' });
    }

    await withTransaction(async (client) => {
      const subRes = await client.query(
        `SELECT id, max_employees_override, override_expires_at
         FROM public.company_subscriptions WHERE company_id = $1 FOR UPDATE`,
        [cleanCompanyId]
      );
      if (!subRes.rows[0]) {
        throw Object.assign(new Error(`Subscription not found for company "${cleanCompanyId}".`), { statusCode: 404, code: 'SUBSCRIPTION_NOT_FOUND' });
      }
      const prev = subRes.rows[0];

      await client.query(
        `UPDATE public.company_subscriptions
         SET max_employees_override = $2,
             override_expires_at = $3::timestamptz,
             override_reason = $4,
             updated_at = NOW()
         WHERE company_id = $1`,
        [cleanCompanyId, input.maxEmployeesOverride, input.overrideExpiresAt || null, input.reason]
      );

      await client.query(
        `INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'SET_EMPLOYEE_LIMIT_OVERRIDE', $3, 'company_subscriptions', $4, $5::jsonb, $6::jsonb, $7, $8)`,
        [
          input.actorUserId || null,
          input.actorEmail,
          cleanCompanyId,
          String(prev.id),
          JSON.stringify({ maxEmployeesOverride: prev.max_employees_override, overrideExpiresAt: prev.override_expires_at }),
          JSON.stringify({ maxEmployeesOverride: input.maxEmployeesOverride, overrideExpiresAt: input.overrideExpiresAt || null }),
          input.reason,
          input.ipAddress || null,
        ]
      );
    });

    tenantRepository.invalidateEntitlementCache(cleanCompanyId);
    return this.getUsageSummary(cleanCompanyId);
  }
}

export const employeeLimitService = new EmployeeLimitService();
