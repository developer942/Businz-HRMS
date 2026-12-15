-- ============================================================================
-- Migration 052: Staged PostgreSQL Row Level Security (RLS) for SaaS tenants
--
-- SAFETY: This migration ONLY DEFINES functions. It does NOT enable RLS on any
-- table. Applying this file to production changes no data and no access paths.
--
-- Activation is a separate, explicit, two-step operator action (Phase 4/5):
--     SET app.allow_rls_activation = 'on';
--     SELECT * FROM public.apply_saas_tenant_rls(p_dry_run => false);
-- Without the session guard, apply_saas_tenant_rls(false) raises an exception.
--
-- Policies use public.saas_rls_company_check(company_id) from migration 051,
-- which reads the transaction-local GUCs set by withTenantTransaction():
--     app.current_company_id, app.is_platform_super_admin
--
-- NOTE: The table owner bypasses RLS unless FORCE is used. p_force => true
-- enables FORCE ROW LEVEL SECURITY so the backend owner role is also bound.
-- Only use p_force once every request path sets the tenant GUCs.
-- ============================================================================

BEGIN;

-- Platform-owned / cross-tenant tables that must never get tenant RLS
CREATE OR REPLACE FUNCTION public.saas_rls_excluded_tables()
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT ARRAY[
    'companies',
    'company_memberships',
    'users',
    'schema_migrations',
    'subscription_plans',
    'plan_modules',
    'platform_audit_logs',
    'platform_super_admins',
    'modules'
  ]::TEXT[];
$$;

-- Every public base table that carries a company_id column and is tenant-owned
CREATE OR REPLACE FUNCTION public.saas_rls_tenant_tables()
RETURNS SETOF TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT c.relname::TEXT
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'company_id' AND NOT a.attisdropped
   WHERE n.nspname = 'public'
     AND c.relkind IN ('r', 'p')
     AND c.relname <> ALL (public.saas_rls_excluded_tables())
   ORDER BY c.relname;
$$;

CREATE OR REPLACE FUNCTION public.apply_saas_tenant_rls(
  p_dry_run BOOLEAN DEFAULT TRUE,
  p_force BOOLEAN DEFAULT FALSE
)
RETURNS TABLE (table_name TEXT, action TEXT)
LANGUAGE plpgsql
AS $$
DECLARE
  v_tbl TEXT;
BEGIN
  IF NOT p_dry_run
     AND COALESCE(NULLIF(current_setting('app.allow_rls_activation', true), ''), 'off') <> 'on' THEN
    RAISE EXCEPTION 'RLS activation blocked: SET app.allow_rls_activation = ''on'' in this session first.';
  END IF;

  FOR v_tbl IN SELECT * FROM public.saas_rls_tenant_tables() LOOP
    table_name := v_tbl;
    IF p_dry_run THEN
      action := 'WOULD_ENABLE' || CASE WHEN p_force THEN '+FORCE' ELSE '' END;
      RETURN NEXT;
      CONTINUE;
    END IF;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);
    IF p_force THEN
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_tbl);
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS saas_tenant_isolation ON public.%I', v_tbl);
    EXECUTE format(
      'CREATE POLICY saas_tenant_isolation ON public.%I AS PERMISSIVE FOR ALL '
      'USING (public.saas_rls_company_check(company_id)) '
      'WITH CHECK (public.saas_rls_company_check(company_id))',
      v_tbl
    );
    action := 'ENABLED' || CASE WHEN p_force THEN '+FORCE' ELSE '' END;
    RETURN NEXT;
  END LOOP;
END;
$$;

-- Emergency rollback: removes the tenant policy and disables RLS (data untouched)
CREATE OR REPLACE FUNCTION public.revert_saas_tenant_rls()
RETURNS TABLE (table_name TEXT, action TEXT)
LANGUAGE plpgsql
AS $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOR v_tbl IN SELECT * FROM public.saas_rls_tenant_tables() LOOP
    EXECUTE format('DROP POLICY IF EXISTS saas_tenant_isolation ON public.%I', v_tbl);
    EXECUTE format('ALTER TABLE public.%I NO FORCE ROW LEVEL SECURITY', v_tbl);
    EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', v_tbl);
    table_name := v_tbl;
    action := 'REVERTED';
    RETURN NEXT;
  END LOOP;
END;
$$;

-- Read-only coverage report
CREATE OR REPLACE FUNCTION public.verify_saas_rls_coverage()
RETURNS TABLE (
  table_name TEXT,
  rls_enabled BOOLEAN,
  rls_forced BOOLEAN,
  policy_present BOOLEAN,
  company_id_not_null BOOLEAN
)
LANGUAGE sql
STABLE
AS $$
  SELECT t.tbl,
         c.relrowsecurity,
         c.relforcerowsecurity,
         EXISTS (
           SELECT 1 FROM pg_policy p
            WHERE p.polrelid = c.oid AND p.polname = 'saas_tenant_isolation'
         ),
         a.attnotnull
    FROM public.saas_rls_tenant_tables() AS t(tbl)
    JOIN pg_class c ON c.relname = t.tbl
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'company_id';
$$;

INSERT INTO public.schema_migrations (version, name)
VALUES ('052', '052_saas_staged_rls_policies')
ON CONFLICT (version) DO NOTHING;

COMMIT;
