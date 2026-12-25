-- ============================================================================
-- Rollback SQL for Migration 060 (Call Tracking Module)
--
-- Removes ONLY the 6 new Call Tracking tables, the 'call_tracking' module
-- catalog/plan/entitlement rows, and migration '060' marker.
-- ZERO impact on any existing HRMS tables, CRM leads, tasks, notifications,
-- employees, attendance, leave, or payroll records.
-- ============================================================================

BEGIN;

DROP TABLE IF EXISTS public.call_export_logs;
DROP TABLE IF EXISTS public.call_notes;
DROP TABLE IF EXISTS public.call_logs;
DROP TABLE IF EXISTS public.call_consents;
DROP TABLE IF EXISTS public.call_devices;
DROP TABLE IF EXISTS public.call_settings;

DO $$
BEGIN
  IF to_regclass('public.company_module_entitlements') IS NOT NULL THEN
    DELETE FROM public.company_module_entitlements WHERE module_key = 'call_tracking';
  END IF;
  IF to_regclass('public.plan_module_mappings') IS NOT NULL THEN
    DELETE FROM public.plan_module_mappings WHERE module_key = 'call_tracking';
  END IF;
  IF to_regclass('public.modules_catalog') IS NOT NULL THEN
    DELETE FROM public.modules_catalog WHERE module_key = 'call_tracking';
  END IF;
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '060';
  END IF;
END $$;

COMMIT;
