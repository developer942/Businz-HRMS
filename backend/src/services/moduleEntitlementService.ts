import { query, withTransaction } from '../config/database.js';
import { tenantRepository } from '../repositories/tenantRepository.js';
import { isOptInModule } from '../middleware/tenantContext.js';

export interface ModuleCatalogItem {
  moduleKey: string;
  displayName: string;
  category: string;
  description: string | null;
  isCore: boolean;
  dependsOn: string[];
  sortOrder: number;
}

export interface CompanyModuleState extends ModuleCatalogItem {
  isEnabled: boolean;
  source: 'PLAN' | 'OVERRIDE' | 'GRANDFATHERED' | 'NONE';
  reason: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

export class ModuleEntitlementService {
  async getCatalog(): Promise<ModuleCatalogItem[]> {
    const res = await query(
      `SELECT module_key, display_name, category, description, is_core, depends_on, sort_order
       FROM public.modules_catalog
       WHERE is_active = TRUE
       ORDER BY sort_order ASC, module_key ASC`
    );

    return res.rows.map((r: any) => ({
      moduleKey: String(r.module_key),
      displayName: String(r.display_name),
      category: String(r.category),
      description: r.description ? String(r.description) : null,
      isCore: Boolean(r.is_core),
      dependsOn: Array.isArray(r.depends_on) ? r.depends_on.map(String) : [],
      sortOrder: Number(r.sort_order ?? 100),
    }));
  }

  async getCompanyEffectiveModules(companyId: string): Promise<CompanyModuleState[]> {
    const cleanCompanyId = String(companyId || '').trim();
    const res = await query(
      `SELECT mc.module_key, mc.display_name, mc.category, mc.description, mc.is_core, mc.depends_on, mc.sort_order,
              c.is_grandfathered,
              cme.is_enabled, cme.source, cme.reason, cme.updated_by, cme.updated_at
       FROM public.modules_catalog mc
       CROSS JOIN public.companies c
       LEFT JOIN public.company_module_entitlements cme
         ON cme.company_id = c.id AND cme.module_key = mc.module_key
       WHERE c.id = $1 AND mc.is_active = TRUE
       ORDER BY mc.sort_order ASC, mc.module_key ASC`,
      [cleanCompanyId]
    );

    return res.rows.map((r: any) => {
      const moduleKey = String(r.module_key);
      const optIn = isOptInModule(moduleKey);
      return {
        moduleKey,
        displayName: String(r.display_name),
        category: String(r.category),
        description: r.description ? String(r.description) : null,
        isCore: Boolean(r.is_core),
        dependsOn: Array.isArray(r.depends_on) ? r.depends_on.map(String) : [],
        sortOrder: Number(r.sort_order ?? 100),
        isEnabled: optIn
          ? Boolean(r.is_enabled ?? false)
          : Boolean(r.is_grandfathered ? true : (r.is_enabled ?? false)),
        source: optIn
          ? (r.source || 'NONE')
          : (r.is_grandfathered ? 'GRANDFATHERED' : (r.source || 'NONE')),
        reason: r.reason ? String(r.reason) : null,
        updatedBy: r.updated_by ? String(r.updated_by) : null,
        updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
      };
    });
  }

  /**
   * Enables or disables a single module for a company as an explicit OVERRIDE.
   * Never deletes module data. Enforces core module protection & dependency integrity.
   */
  async setCompanyModule(
    companyId: string,
    moduleKey: string,
    isEnabled: boolean,
    actor: { userId?: string | null; email: string; reason?: string; autoEnableDependencies?: boolean; ipAddress?: string | null }
  ): Promise<CompanyModuleState[]> {
    const cleanCompanyId = String(companyId || '').trim();
    const cleanKey = String(moduleKey || '').trim();
    if (!cleanCompanyId || !cleanKey) {
      throw Object.assign(new Error('companyId and moduleKey are required.'), { statusCode: 400, code: 'INVALID_INPUT' });
    }

    await withTransaction(async (client) => {
      const compRes = await client.query(`SELECT id, is_grandfathered FROM public.companies WHERE id = $1 FOR UPDATE`, [cleanCompanyId]);
      if (!compRes.rows[0]) {
        throw Object.assign(new Error(`Company "${cleanCompanyId}" not found.`), { statusCode: 404, code: 'COMPANY_NOT_FOUND' });
      }
      if (compRes.rows[0].is_grandfathered && !isEnabled && !isOptInModule(cleanKey)) {
        throw Object.assign(
          new Error('Grandfathered VRM company modules cannot be disabled.'),
          { statusCode: 403, code: 'GRANDFATHERED_TENANT_PROTECTED' }
        );
      }

      const modRes = await client.query(
        `SELECT module_key, display_name, is_core, depends_on FROM public.modules_catalog WHERE module_key = $1 AND is_active = TRUE LIMIT 1`,
        [cleanKey]
      );
      if (!modRes.rows[0]) {
        throw Object.assign(new Error(`Module "${cleanKey}" does not exist in modules_catalog.`), { statusCode: 404, code: 'MODULE_NOT_FOUND' });
      }
      const mod = modRes.rows[0];

      if (!isEnabled && Boolean(mod.is_core)) {
        throw Object.assign(
          new Error(`Core module "${cleanKey}" cannot be disabled because application authentication/directory stability depends on it.`),
          { statusCode: 400, code: 'CORE_MODULE_PROTECTED' }
        );
      }

      if (!isEnabled) {
        // Prevent disabling a module required by currently enabled dependent modules
        const dependentsRes = await client.query(
          `SELECT mc.module_key, mc.display_name
           FROM public.modules_catalog mc
           JOIN public.company_module_entitlements cme
             ON cme.company_id = $1 AND cme.module_key = mc.module_key AND cme.is_enabled = TRUE
           WHERE $2 = ANY(mc.depends_on) AND mc.module_key <> $2`,
          [cleanCompanyId, cleanKey]
        );
        if (dependentsRes.rows.length > 0) {
          const names = dependentsRes.rows.map((d: any) => d.module_key).join(', ');
          throw Object.assign(
            new Error(`Cannot disable "${cleanKey}" while dependent modules (${names}) remain enabled. Disable dependent modules first.`),
            { statusCode: 409, code: 'MODULE_DEPENDENCY_CONFLICT' }
          );
        }
      } else {
        // Verify required dependencies are enabled (or auto-enable if explicitly requested)
        const deps: string[] = Array.isArray(mod.depends_on) ? mod.depends_on.map(String) : [];
        if (deps.length > 0) {
          const enabledDepsRes = await client.query(
            `SELECT module_key FROM public.company_module_entitlements
             WHERE company_id = $1 AND module_key = ANY($2::text[]) AND is_enabled = TRUE`,
            [cleanCompanyId, deps]
          );
          const enabledSet = new Set(enabledDepsRes.rows.map((r: any) => String(r.module_key)));
          const missingDeps = deps.filter((d) => {
            if (enabledSet.has(d)) return false;
            // On grandfathered VRM, non-opt-in legacy modules are always implicitly enabled
            if (compRes.rows[0].is_grandfathered && !isOptInModule(d)) return false;
            return true;
          });
          if (missingDeps.length > 0) {
            if (actor.autoEnableDependencies) {
              for (const depKey of missingDeps) {
                await client.query(
                  `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
                   VALUES ($1, $2, TRUE, 'OVERRIDE', $3, $4)
                   ON CONFLICT (company_id, module_key) DO UPDATE SET
                     is_enabled = TRUE, source = 'OVERRIDE', updated_by = EXCLUDED.updated_by, reason = EXCLUDED.reason, updated_at = NOW()`,
                  [cleanCompanyId, depKey, actor.email, `Auto-enabled dependency for ${cleanKey}`]
                );
              }
            } else {
              throw Object.assign(
                new Error(`Cannot enable "${cleanKey}" before required dependencies (${missingDeps.join(', ')}) are enabled.`),
                { statusCode: 409, code: 'MISSING_MODULE_DEPENDENCIES' }
              );
            }
          }
        }
      }

      const prevEntRes = await client.query(
        `SELECT is_enabled, source FROM public.company_module_entitlements WHERE company_id = $1 AND module_key = $2 LIMIT 1`,
        [cleanCompanyId, cleanKey]
      );
      const prevEnabled = prevEntRes.rows[0] ? Boolean(prevEntRes.rows[0].is_enabled) : false;

      await client.query(
        `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
         VALUES ($1, $2, $3, 'OVERRIDE', $4, $5)
         ON CONFLICT (company_id, module_key) DO UPDATE SET
           is_enabled = EXCLUDED.is_enabled,
           source = 'OVERRIDE',
           updated_by = EXCLUDED.updated_by,
           reason = EXCLUDED.reason,
           updated_at = NOW()`,
        [cleanCompanyId, cleanKey, isEnabled, actor.email, actor.reason || `${isEnabled ? 'Enabled' : 'Disabled'} via Super Admin override`]
      );

      await client.query(
        `INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           target_entity_id, old_values, new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, $3, $4, 'company_module_entitlements', $5, $6::jsonb, $7::jsonb, $8, $9)`,
        [
          actor.userId || null,
          actor.email,
          isEnabled ? 'ENABLE_COMPANY_MODULE' : 'DISABLE_COMPANY_MODULE',
          cleanCompanyId,
          cleanKey,
          JSON.stringify({ moduleKey: cleanKey, isEnabled: prevEnabled }),
          JSON.stringify({ moduleKey: cleanKey, isEnabled }),
          actor.reason || `${isEnabled ? 'Enabled' : 'Disabled'} module ${cleanKey}`,
          actor.ipAddress || null,
        ]
      );
    });

    tenantRepository.invalidateEntitlementCache(cleanCompanyId);
    return this.getCompanyEffectiveModules(cleanCompanyId);
  }

  async restorePlanDefaults(
    companyId: string,
    actor: { userId?: string | null; email: string; reason?: string; ipAddress?: string | null }
  ): Promise<CompanyModuleState[]> {
    const cleanCompanyId = String(companyId || '').trim();
    await withTransaction(async (client) => {
      const compRes = await client.query(`SELECT id, is_grandfathered FROM public.companies WHERE id = $1 FOR UPDATE`, [cleanCompanyId]);
      if (!compRes.rows[0]) {
        throw Object.assign(new Error(`Company "${cleanCompanyId}" not found.`), { statusCode: 404, code: 'COMPANY_NOT_FOUND' });
      }
      if (compRes.rows[0].is_grandfathered) {
        return;
      }

      const subRes = await client.query(
        `SELECT plan_id FROM public.company_subscriptions WHERE company_id = $1 LIMIT 1`,
        [cleanCompanyId]
      );
      if (!subRes.rows[0]?.plan_id) {
        throw Object.assign(new Error(`No subscription plan found for company "${cleanCompanyId}".`), { statusCode: 404, code: 'SUBSCRIPTION_NOT_FOUND' });
      }
      const planId = String(subRes.rows[0].plan_id);

      await client.query(`DELETE FROM public.company_module_entitlements WHERE company_id = $1`, [cleanCompanyId]);
      await client.query(
        `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, updated_by, reason)
         SELECT $1, pmm.module_key, pmm.is_enabled, 'PLAN', $3, $4
         FROM public.plan_module_mappings pmm
         WHERE pmm.plan_id = $2::uuid`,
        [cleanCompanyId, planId, actor.email, actor.reason || 'Restored plan default module entitlements']
      );

      await client.query(
        `INSERT INTO public.super_admin_audit_logs (
           actor_user_id, actor_email, action, target_company_id, target_entity_type,
           new_values, reason, ip_address
         )
         VALUES ($1::uuid, $2, 'RESTORE_PLAN_MODULE_DEFAULTS', $3, 'company_module_entitlements', $4::jsonb, $5, $6)`,
        [actor.userId || null, actor.email, cleanCompanyId, JSON.stringify({ restoredToPlanDefaults: true }), actor.reason || 'Restored plan defaults', actor.ipAddress || null]
      );
    });

    tenantRepository.invalidateEntitlementCache(cleanCompanyId);
    return this.getCompanyEffectiveModules(cleanCompanyId);
  }
}

export const moduleEntitlementService = new ModuleEntitlementService();
