import { hasDatabaseColumn, query, withTransaction } from '../config/database.js';
import { tenantRepository } from '../repositories/tenantRepository.js';
import { calculateBillingPeriodEnd } from '../utils/billingDates.js';

export interface PlanUpdateImpactOverride {
  companyId: string;
  companyCode: string;
  companyName: string;
  moduleKey: string;
  displayName: string;
  isEnabled: boolean;
  reason: string | null;
}

export interface PlanUpdateImpactPreview {
  planId: string;
  planCode: string;
  planName: string;
  affectedCompaniesCount: number;
  affectedCompanies: Array<{
    companyId: string;
    companyCode: string;
    companyName: string;
    status: string;
    overridesCount: number;
  }>;
  keptOverrides: PlanUpdateImpactOverride[];
  modulesTurningOn: Array<{ moduleKey: string; displayName: string }>;
  modulesTurningOff: Array<{ moduleKey: string; displayName: string }>;
  vrmProtected: boolean;
}

export interface PlanRecord {
  id: string;
  code: string;
  name: string;
  description: string | null;
  maxEmployees: number | null;
  monthlyPrice: number;
  annualPrice: number;
  priceNotSet: boolean;
  assignedCompaniesCount: number;
  currency: string;
  defaultTrialDays: number;
  defaultGraceDays: number;
  isCustom: boolean;
  isSystem: boolean;
  isActive: boolean;
  sortOrder: number;
  modules: string[];
  propagationSummary?: {
    appliedToExistingCompanies: boolean;
    updatedCompaniesCount: number;
    keptOverridesCount: number;
  };
}

export interface UpsertPlanInput {
  code: string;
  name: string;
  description?: string;
  maxEmployees?: number | null;
  monthlyPrice?: number;
  annualPrice?: number;
  currency?: string;
  defaultTrialDays?: number;
  defaultGraceDays?: number;
  isCustom?: boolean;
  isActive?: boolean;
  moduleKeys?: string[];
  applyToExistingCompanies?: boolean;
}

export interface ChangeCompanyPlanInput {
  planCode: string;
  billingCycle?: 'MONTHLY' | 'ANNUAL' | 'YEARLY' | 'CUSTOM';
  customMaxEmployees?: number | null;
  customPrice?: number | null;
  customDurationDays?: number | null;
  moduleOverrides?: Array<{ moduleKey: string; isEnabled: boolean }>;
  preserveExistingOverrides?: boolean;
  actorUserId?: string | null;
  actorEmail?: string;
  reason?: string;
  ipAddress?: string | null;
}

export class SubscriptionPlanService {
  async listPlans(includeInactive = false): Promise<PlanRecord[]> {
    const res = await query(
      `SELECT sp.*,
              (
                SELECT COUNT(*)::int
                FROM public.company_subscriptions cs
                JOIN public.companies c ON c.id = cs.company_id
                WHERE cs.plan_id = sp.id
                  AND c.status <> 'ARCHIVED'
                  AND (
                    sp.code = 'GRANDFATHERED_VRM'
                    OR (c.is_grandfathered = FALSE AND c.id <> 'company-a')
                  )
              ) AS assigned_companies_count,
              COALESCE(
                ARRAY(
                  SELECT pmm.module_key
                  FROM public.plan_module_mappings pmm
                  JOIN public.modules_catalog mc ON mc.module_key = pmm.module_key AND mc.is_active = TRUE
                  WHERE pmm.plan_id = sp.id AND pmm.is_enabled = TRUE
                  ORDER BY mc.sort_order ASC, pmm.module_key ASC
                ),
                '{}'::text[]
              ) AS modules
       FROM public.subscription_plans sp
       ${includeInactive ? '' : 'WHERE sp.is_active = TRUE'}
       ORDER BY sp.sort_order ASC, sp.code ASC`
    );

    return res.rows.map((r: any) => {
      const code = String(r.code);
      const isCustom = Boolean(r.is_custom);
      const monthlyPrice = Number(r.monthly_price || 0);
      const annualPrice = Number(r.annual_price || 0);
      const priceNotSet = !isCustom && code !== 'GRANDFATHERED_VRM' && monthlyPrice <= 0 && annualPrice <= 0;
      return {
        id: String(r.id),
        code,
        name: String(r.name),
        description: r.description ? String(r.description) : null,
        maxEmployees: r.max_employees !== null && r.max_employees !== undefined ? Number(r.max_employees) : null,
        monthlyPrice,
        annualPrice,
        priceNotSet,
        assignedCompaniesCount: Number(r.assigned_companies_count || 0),
        currency: String(r.currency || 'INR'),
        defaultTrialDays: Number(r.default_trial_days ?? 3),
        defaultGraceDays: Number(r.default_grace_days ?? 7),
        isCustom,
        isSystem: Boolean(r.is_system),
        isActive: Boolean(r.is_active),
        sortOrder: Number(r.sort_order ?? 100),
        modules: Array.isArray(r.modules) ? r.modules.map(String) : [],
      };
    });
  }

  async getPlanByCode(code: string): Promise<PlanRecord | null> {
    const clean = String(code || '').trim().toUpperCase();
    if (!clean) return null;
    const all = await this.listPlans(true);
    return all.find((p) => p.code.toUpperCase() === clean) || null;
  }

  /**
   * Previews the exact impact of saving changes to a subscription plan BEFORE Super Admin
   * chooses "Yes, all companies on this plan" vs "No, new companies only".
   * Reports the exact count of non-VRM companies on the plan, the modules turning ON/OFF,
   * and every per-company custom module override (source = 'OVERRIDE') that will be kept untouched.
   */
  async getPlanUpdateImpactPreview(
    code: string,
    proposedModuleKeys?: string[]
  ): Promise<PlanUpdateImpactPreview> {
    const cleanCode = String(code || '').trim().toUpperCase();
    if (!cleanCode) {
      throw Object.assign(new Error('Plan code is required.'), { statusCode: 400, code: 'INVALID_PLAN_CODE' });
    }
    const plan = await this.getPlanByCode(cleanCode);
    if (!plan) {
      throw Object.assign(new Error(`Plan "${cleanCode}" not found.`), { statusCode: 404, code: 'PLAN_NOT_FOUND' });
    }

    const catalogRes = await query<{ module_key: string; display_name: string; is_core: boolean }>(
      `SELECT module_key, display_name, is_core
       FROM public.modules_catalog
       WHERE is_active = TRUE
       ORDER BY sort_order ASC, module_key ASC`
    );
    const catalogMap = new Map<string, { displayName: string; isCore: boolean }>();
    const coreSet = new Set<string>();
    for (const r of catalogRes.rows) {
      const k = String(r.module_key);
      catalogMap.set(k, { displayName: String(r.display_name || k), isCore: Boolean(r.is_core) });
      if (r.is_core) coreSet.add(k);
    }

    const currentSet = new Set<string>([...plan.modules, ...coreSet]);
    const nextSet = Array.isArray(proposedModuleKeys)
      ? new Set<string>([
          ...proposedModuleKeys.map((k) => String(k || '').trim()).filter((k) => catalogMap.has(k)),
          ...coreSet,
        ])
      : new Set<string>(currentSet);

    const modulesTurningOn: Array<{ moduleKey: string; displayName: string }> = [];
    const modulesTurningOff: Array<{ moduleKey: string; displayName: string }> = [];
    for (const [key, meta] of catalogMap.entries()) {
      if (meta.isCore) continue;
      const wasOn = currentSet.has(key);
      const isNowOn = nextSet.has(key);
      if (!wasOn && isNowOn) {
        modulesTurningOn.push({ moduleKey: key, displayName: meta.displayName });
      } else if (wasOn && !isNowOn) {
        modulesTurningOff.push({ moduleKey: key, displayName: meta.displayName });
      }
    }

    if (cleanCode === 'GRANDFATHERED_VRM') {
      return {
        planId: plan.id,
        planCode: plan.code,
        planName: plan.name,
        affectedCompaniesCount: 0,
        affectedCompanies: [],
        keptOverrides: [],
        modulesTurningOn,
        modulesTurningOff,
        vrmProtected: true,
      };
    }

    const compsRes = await query<{
      company_id: string;
      company_code: string;
      company_name: string;
      status: string;
    }>(
      `SELECT c.id AS company_id, c.company_code, c.name AS company_name, c.status
       FROM public.company_subscriptions cs
       JOIN public.companies c ON c.id = cs.company_id
       WHERE cs.plan_id = $1::uuid
         AND c.status <> 'ARCHIVED'
         AND c.is_grandfathered = FALSE
         AND cs.is_grandfathered = FALSE
         AND c.id <> 'company-a'
       ORDER BY c.name ASC`,
      [plan.id]
    );

    const companyIds = compsRes.rows.map((r) => String(r.company_id));
    const overridesRes = companyIds.length > 0
      ? await query<{
          company_id: string;
          company_code: string;
          company_name: string;
          module_key: string;
          display_name: string;
          is_enabled: boolean;
          reason: string | null;
        }>(
          `SELECT cme.company_id, c.company_code, c.name AS company_name,
                  cme.module_key, mc.display_name, cme.is_enabled, cme.reason
           FROM public.company_module_entitlements cme
           JOIN public.companies c ON c.id = cme.company_id
           JOIN public.modules_catalog mc ON mc.module_key = cme.module_key AND mc.is_active = TRUE
           WHERE cme.company_id = ANY($1::text[])
             AND cme.source = 'OVERRIDE'
             AND mc.is_core = FALSE
           ORDER BY c.name ASC, mc.sort_order ASC, mc.module_key ASC`,
          [companyIds]
        )
      : { rows: [] as any[] };

    const overridesByCompany = new Map<string, number>();
    const keptOverrides: PlanUpdateImpactOverride[] = overridesRes.rows.map((r) => {
      const cid = String(r.company_id);
      overridesByCompany.set(cid, (overridesByCompany.get(cid) || 0) + 1);
      return {
        companyId: cid,
        companyCode: String(r.company_code || cid),
        companyName: String(r.company_name || cid),
        moduleKey: String(r.module_key),
        displayName: String(r.display_name || r.module_key),
        isEnabled: Boolean(r.is_enabled),
        reason: r.reason ? String(r.reason) : null,
      };
    });

    return {
      planId: plan.id,
      planCode: plan.code,
      planName: plan.name,
      affectedCompaniesCount: compsRes.rows.length,
      affectedCompanies: compsRes.rows.map((r) => {
        const cid = String(r.company_id);
        return {
          companyId: cid,
          companyCode: String(r.company_code || cid),
          companyName: String(r.company_name || cid),
          status: String(r.status || 'ACTIVE'),
          overridesCount: overridesByCompany.get(cid) || 0,
        };
      }),
      keptOverrides,
      modulesTurningOn,
      modulesTurningOff,
      vrmProtected: true,
    };
  }

  async upsertPlan(
    input: UpsertPlanInput,
    actor: { userId?: string | null; email: string; reason?: string; ipAddress?: string | null }
  ): Promise<PlanRecord> {
    const cleanCode = String(input.code || '').trim().toUpperCase();
    if (!cleanCode) {
      throw Object.assign(new Error('Plan code is required.'), { statusCode: 400, code: 'INVALID_PLAN_CODE' });
    }

    const hasLockedCols = await hasDatabaseColumn('company_subscriptions', 'locked_max_employees').catch(() => false);
    let updatedCompaniesCount = 0;
    let keptOverridesCount = 0;

    await withTransaction(async (client) => {
      // Preserve existing customer snapshots BEFORE modifying the plan template so editing a plan
      // never silently alters existing companies' active seat limits, prices, or module entitlements.
      const prevPlanRes = await client.query(
        `SELECT * FROM public.subscription_plans WHERE code = $1 FOR UPDATE`,
        [cleanCode]
      );
      const prevPlan = prevPlanRes.rows[0] || null;
      if (prevPlan && hasLockedCols) {
        await client.query(
          `UPDATE public.company_subscriptions
           SET locked_max_employees = COALESCE(locked_max_employees, $2),
               locked_monthly_price = COALESCE(locked_monthly_price, $3),
               locked_annual_price = COALESCE(locked_annual_price, $4),
               updated_at = NOW()
           WHERE plan_id = $1::uuid AND is_grandfathered = FALSE`,
          [prevPlan.id, prevPlan.max_employees, prevPlan.monthly_price, prevPlan.annual_price]
        );
      }

      const planRes = await client.query(
        `INSERT INTO public.subscription_plans (
           code, name, description, max_employees, monthly_price, annual_price,
           currency, default_trial_days, default_grace_days, is_custom, is_active
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (code) DO UPDATE SET
           name = EXCLUDED.name,
           description = COALESCE(EXCLUDED.description, public.subscription_plans.description),
           max_employees = EXCLUDED.max_employees,
           monthly_price = EXCLUDED.monthly_price,
           annual_price = EXCLUDED.annual_price,
           currency = EXCLUDED.currency,
           default_trial_days = EXCLUDED.default_trial_days,
           default_grace_days = EXCLUDED.default_grace_days,
           is_active = EXCLUDED.is_active,
           updated_at = NOW()
         RETURNING id`,
        [
          cleanCode,
          String(input.name || cleanCode).trim(),
          input.description ?? null,
          input.maxEmployees ?? null,
          Number(input.monthlyPrice ?? 0),
          Number(input.annualPrice ?? 0),
          String(input.currency || 'INR').trim().toUpperCase(),
          Number(input.defaultTrialDays ?? 3),
          Number(input.defaultGraceDays ?? 7),
          Boolean(input.isCustom ?? cleanCode === 'CUSTOM'),
          input.isActive !== false,
        ]
      );

      const planId = String(planRes.rows[0].id);

      if (Array.isArray(input.moduleKeys)) {
        const coreRes = await client.query<{ module_key: string }>(
          `SELECT module_key FROM public.modules_catalog WHERE is_active = TRUE AND is_core = TRUE`
        );
        const coreModuleKeys = coreRes.rows.map((r) => String(r.module_key));
        const cleanModules = Array.from(
          new Set([
            ...input.moduleKeys.map((m) => String(m).trim()).filter(Boolean),
            ...coreModuleKeys,
          ])
        );
        await client.query(`DELETE FROM public.plan_module_mappings WHERE plan_id = $1::uuid`, [planId]);
        for (const modKey of cleanModules) {
          await client.query(
            `INSERT INTO public.plan_module_mappings (plan_id, module_key, is_enabled)
             SELECT $1::uuid, mc.module_key, TRUE
             FROM public.modules_catalog mc
             WHERE mc.module_key = $2 AND mc.is_active = TRUE
             ON CONFLICT (plan_id, module_key) DO UPDATE SET is_enabled = TRUE`,
            [planId, modKey]
          );
        }
      }

      // ONLY if Super Admin explicitly opted in: propagate updated prices, seat limits, and plan-default modules
      // to existing non-grandfathered, non-archived companies on this plan (strictly preserving per-company OVERRIDE
      // module rows and NEVER touching VRM Structures company-a).
      if (input.applyToExistingCompanies === true && cleanCode !== 'GRANDFATHERED_VRM') {
        const affectedComps = await client.query<{ company_id: string }>(
          `SELECT cs.company_id
           FROM public.company_subscriptions cs
           JOIN public.companies c ON c.id = cs.company_id
           WHERE cs.plan_id = $1::uuid
             AND cs.is_grandfathered = FALSE
             AND c.is_grandfathered = FALSE
             AND c.id <> 'company-a'
             AND c.status <> 'ARCHIVED'`,
          [planId]
        );
        const affectedIds = affectedComps.rows.map((r) => String(r.company_id));
        updatedCompaniesCount = affectedIds.length;

        if (hasLockedCols && affectedIds.length > 0) {
          await client.query(
            `UPDATE public.company_subscriptions
             SET locked_max_employees = $2,
                 locked_monthly_price = $3,
                 locked_annual_price = $4,
                 grace_period_days = $5,
                 updated_at = NOW()
             WHERE plan_id = $1::uuid
               AND company_id = ANY($6::text[])
               AND is_grandfathered = FALSE
               AND company_id <> 'company-a'`,
            [
              planId,
              input.maxEmployees ?? null,
              Number(input.monthlyPrice ?? 0),
              Number(input.annualPrice ?? 0),
              Number(input.defaultGraceDays ?? 7),
              affectedIds,
            ]
          );
        }
        if (Array.isArray(input.moduleKeys) && affectedIds.length > 0) {
          const overrideCountRes = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt
             FROM public.company_module_entitlements cme
             JOIN public.modules_catalog mc ON mc.module_key = cme.module_key AND mc.is_active = TRUE
             WHERE cme.company_id = ANY($1::text[])
               AND cme.source = 'OVERRIDE'
               AND mc.is_core = FALSE`,
            [affectedIds]
          );
          keptOverridesCount = Number(overrideCountRes.rows[0]?.cnt || 0);

          for (const cid of affectedIds) {
            await client.query(
              `DELETE FROM public.company_module_entitlements WHERE company_id = $1 AND source = 'PLAN'`,
              [cid]
            );
            await client.query(
              `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
               SELECT $1, pmm.module_key, pmm.is_enabled, 'PLAN', $3, 'Applied updated plan template'
               FROM public.plan_module_mappings pmm
               JOIN public.modules_catalog mc ON mc.module_key = pmm.module_key AND mc.is_active = TRUE
               WHERE pmm.plan_id = $2::uuid AND pmm.is_enabled = TRUE
               ON CONFLICT (company_id, module_key) DO UPDATE SET
                 is_enabled = CASE
                   WHEN public.company_module_entitlements.source = 'OVERRIDE' THEN public.company_module_entitlements.is_enabled
                   ELSE EXCLUDED.is_enabled
                 END,
                 updated_at = NOW()`,
              [cid, planId, actor.email]
            );
          }
        }
      }

      await client.query(
        `INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_entity_type, target_entity_id,
           old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'UPSERT_SUBSCRIPTION_PLAN', 'subscription_plans', $3, $4::jsonb, $5::jsonb, $6, $7)`,
        [
          actor.userId || null,
          actor.email,
          cleanCode,
          prevPlan
            ? JSON.stringify({
                name: prevPlan.name,
                maxEmployees: prevPlan.max_employees,
                monthlyPrice: Number(prevPlan.monthly_price || 0),
                annualPrice: Number(prevPlan.annual_price || 0),
                defaultTrialDays: prevPlan.default_trial_days,
                defaultGraceDays: prevPlan.default_grace_days,
                isActive: prevPlan.is_active,
              })
            : null,
          JSON.stringify(input),
          actor.reason || `Updated plan configuration for ${cleanCode}`,
          actor.ipAddress || null,
        ]
      );
    });

    tenantRepository.invalidateEntitlementCache();
    const updated = await this.getPlanByCode(cleanCode);
    if (!updated) throw new Error('Failed to load updated subscription plan.');
    return {
      ...updated,
      propagationSummary: {
        appliedToExistingCompanies: input.applyToExistingCompanies === true && cleanCode !== 'GRANDFATHERED_VRM',
        updatedCompaniesCount,
        keptOverridesCount,
      },
    };
  }

  /**
   * Changes a company's plan (upgrade, downgrade, or CUSTOM configuration) while
   * strictly preserving all historical company data, employees, and audit trail.
   */
  async changeCompanyPlan(companyId: string, input: ChangeCompanyPlanInput): Promise<void> {
    const cleanCompanyId = String(companyId || '').trim();
    const cleanPlanCode = String(input.planCode || '').trim().toUpperCase();
    if (!cleanCompanyId || !cleanPlanCode) {
      throw Object.assign(new Error('companyId and planCode are required.'), { statusCode: 400, code: 'INVALID_INPUT' });
    }

    await withTransaction(async (client) => {
      const compRes = await client.query(
        `SELECT id, is_grandfathered FROM public.companies WHERE id = $1 FOR UPDATE`,
        [cleanCompanyId]
      );
      if (!compRes.rows[0]) {
        throw Object.assign(new Error(`Company "${cleanCompanyId}" not found.`), { statusCode: 404, code: 'COMPANY_NOT_FOUND' });
      }
      if (compRes.rows[0].is_grandfathered) {
        throw Object.assign(
          new Error('VRM Structures (company-a) is grandfathered and cannot be downgraded or restricted by plan changes.'),
          { statusCode: 403, code: 'GRANDFATHERED_TENANT_PROTECTED' }
        );
      }

      const planRes = await client.query(
        `SELECT id, code, max_employees, monthly_price, annual_price FROM public.subscription_plans WHERE code = $1 AND is_active = TRUE LIMIT 1`,
        [cleanPlanCode]
      );
      if (!planRes.rows[0]) {
        throw Object.assign(new Error(`Subscription plan "${cleanPlanCode}" not found or inactive.`), { statusCode: 404, code: 'PLAN_NOT_FOUND' });
      }
      const planId = String(planRes.rows[0].id);
      const hasLockedCols = await hasDatabaseColumn('company_subscriptions', 'locked_max_employees').catch(() => false);

      const prevSubRes = await client.query(
        `SELECT cs.*, sp.code AS prev_plan_code
         FROM public.company_subscriptions cs
         LEFT JOIN public.subscription_plans sp ON sp.id = cs.plan_id
         WHERE cs.company_id = $1
         FOR UPDATE OF cs`,
        [cleanCompanyId]
      );
      const prevSub = prevSubRes.rows[0];

      const rawCycle = String(input.billingCycle || (cleanPlanCode === 'CUSTOM' ? 'CUSTOM' : 'MONTHLY')).trim().toUpperCase();
      const billingCycle: 'MONTHLY' | 'ANNUAL' | 'CUSTOM' =
        rawCycle === 'ANNUAL' || rawCycle === 'YEARLY'
          ? 'ANNUAL'
          : rawCycle === 'CUSTOM'
            ? 'CUSTOM'
            : 'MONTHLY';
      const customMax = input.customMaxEmployees !== undefined ? input.customMaxEmployees : null;
      const customPrice = input.customPrice !== undefined ? input.customPrice : null;
      const customDurationDays = input.customDurationDays !== undefined ? input.customDurationDays : null;

      let subId: string;
      if (prevSub) {
        const upd = await client.query(
          `UPDATE public.company_subscriptions
           SET plan_id = $2::uuid,
               billing_cycle = $3,
               max_employees_override = COALESCE($4, CASE WHEN $5 THEN NULL ELSE max_employees_override END),
               custom_price = COALESCE($6, custom_price),
               custom_duration_days = COALESCE($7, custom_duration_days),
               ${hasLockedCols ? 'locked_max_employees = $8, locked_monthly_price = $9, locked_annual_price = $10,' : ''}
               updated_at = NOW()
           WHERE company_id = $1
           RETURNING id`,
          hasLockedCols
            ? [
                cleanCompanyId,
                planId,
                billingCycle,
                customMax,
                input.customMaxEmployees === null,
                customPrice,
                customDurationDays,
                planRes.rows[0].max_employees ?? null,
                planRes.rows[0].monthly_price ?? null,
                planRes.rows[0].annual_price ?? null,
              ]
            : [
                cleanCompanyId,
                planId,
                billingCycle,
                customMax,
                input.customMaxEmployees === null,
                customPrice,
                customDurationDays,
              ]
        );
        subId = String(upd.rows[0].id);
      } else {
        const now = new Date();
        const { endUtc } = calculateBillingPeriodEnd(now, billingCycle, { customDays: customDurationDays });
        const ins = await client.query(
          `INSERT INTO public.company_subscriptions (
             company_id, plan_id, status, billing_cycle, current_period_start,
             current_period_end, max_employees_override, custom_price, custom_duration_days
           )
           VALUES ($1, $2::uuid, 'ACTIVE', $3, $4::timestamptz, $5::timestamptz, $6, $7, $8)
           RETURNING id`,
          [cleanCompanyId, planId, billingCycle, now.toISOString(), endUtc.toISOString(), customMax, customPrice, customDurationDays]
        );
        subId = String(ins.rows[0].id);
      }

      // Sync plan default module entitlements (preserving explicit OVERRIDE rows if requested)
      if (!input.preserveExistingOverrides) {
        await client.query(`DELETE FROM public.company_module_entitlements WHERE company_id = $1`, [cleanCompanyId]);
      } else {
        await client.query(`DELETE FROM public.company_module_entitlements WHERE company_id = $1 AND source = 'PLAN'`, [cleanCompanyId]);
      }

      await client.query(
        `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
         SELECT $1, pmm.module_key, pmm.is_enabled, 'PLAN', $3, $4
         FROM public.plan_module_mappings pmm
         WHERE pmm.plan_id = $2::uuid
         ON CONFLICT (company_id, module_key) DO UPDATE SET
           is_enabled = CASE
             WHEN public.company_module_entitlements.source = 'OVERRIDE' AND $5 THEN public.company_module_entitlements.is_enabled
             ELSE EXCLUDED.is_enabled
           END,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()`,
        [
          cleanCompanyId,
          planId,
          input.actorEmail || 'PLATFORM_ADMIN',
          input.reason || `Plan changed to ${cleanPlanCode}`,
          Boolean(input.preserveExistingOverrides),
        ]
      );

      if (Array.isArray(input.moduleOverrides)) {
        for (const ov of input.moduleOverrides) {
          await client.query(
            `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
             SELECT $1, mc.module_key, $3, 'OVERRIDE', $4, $5
             FROM public.modules_catalog mc WHERE mc.module_key = $2
             ON CONFLICT (company_id, module_key) DO UPDATE SET
               is_enabled = EXCLUDED.is_enabled,
               source = 'OVERRIDE',
               updated_by = EXCLUDED.updated_by,
               reason = EXCLUDED.reason,
               updated_at = NOW()`,
            [cleanCompanyId, ov.moduleKey, Boolean(ov.isEnabled), input.actorEmail || 'PLATFORM_ADMIN', input.reason || 'Custom plan module override']
          );
        }
      }

      await client.query(
        `INSERT INTO public.subscription_history (
           company_id, subscription_id, event_type, previous_status, new_status,
           previous_plan_code, new_plan_code, actor_user_id, actor_email, reason, metadata
         )
         VALUES ($1, $2::uuid, 'PLAN_CHANGED', $3, $3, $4, $5, $6::uuid, $7, $8, $9::jsonb)`,
        [
          cleanCompanyId,
          subId,
          prevSub?.status || 'ACTIVE',
          prevSub?.prev_plan_code || null,
          cleanPlanCode,
          input.actorUserId || null,
          input.actorEmail || 'PLATFORM_ADMIN',
          input.reason || `Changed plan to ${cleanPlanCode}`,
          JSON.stringify({ billingCycle, customMaxEmployees: customMax, customPrice, customDurationDays }),
        ]
      );

      await client.query(
        `INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'CHANGE_COMPANY_PLAN', $3, 'company_subscriptions', $4, $5::jsonb, $6::jsonb, $7, $8)`,
        [
          input.actorUserId || null,
          input.actorEmail || 'PLATFORM_ADMIN',
          cleanCompanyId,
          subId,
          JSON.stringify({ planCode: prevSub?.prev_plan_code || null, maxEmployeesOverride: prevSub?.max_employees_override ?? null }),
          JSON.stringify({ planCode: cleanPlanCode, billingCycle, customMaxEmployees: customMax, customPrice, customDurationDays }),
          input.reason || `Changed company plan to ${cleanPlanCode}`,
          input.ipAddress || null,
        ]
      );
    });

    tenantRepository.invalidateEntitlementCache(cleanCompanyId);
  }
}

export const subscriptionPlanService = new SubscriptionPlanService();
