-- ============================================================================
-- Migration 054: BUSINZ HRMS Phase 4 — Subscription Lifecycle, Trials & Payments
-- Additive & idempotent; strictly preserves VRM Structures (company-a)
-- ============================================================================

BEGIN;

-- 1. Extend company_subscriptions status enum & lifecycle columns
DO $$
BEGIN
  IF to_regclass('public.company_subscriptions') IS NOT NULL THEN
    ALTER TABLE public.company_subscriptions
      DROP CONSTRAINT IF EXISTS company_subscriptions_status_check;

    ALTER TABLE public.company_subscriptions
      ADD CONSTRAINT company_subscriptions_status_check CHECK (
        status IN (
          'TRIAL_PENDING',
          'TRIAL_ACTIVE',
          'TRIAL_EXPIRING',
          'TRIAL_EXPIRED',
          'CONVERTED_TO_PAID',
          'ACTIVE',
          'EXPIRING',
          'GRACE_PERIOD',
          'PAYMENT_PENDING',
          'SUSPENDED',
          'REACTIVATION_PENDING',
          'CANCELLED'
        )
      );

    ALTER TABLE public.company_subscriptions
      ADD COLUMN IF NOT EXISTS custom_duration_days INTEGER CHECK (custom_duration_days IS NULL OR custom_duration_days > 0),
      ADD COLUMN IF NOT EXISTS trial_extension_count INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS last_reactivated_at TIMESTAMPTZ;
  END IF;
END $$;

-- 2. Extend subscription_payments for billing period & duration tracking
DO $$
BEGIN
  IF to_regclass('public.subscription_payments') IS NOT NULL THEN
    ALTER TABLE public.subscription_payments
      ADD COLUMN IF NOT EXISTS plan_code TEXT,
      ADD COLUMN IF NOT EXISTS billing_period TEXT NOT NULL DEFAULT 'MONTHLY',
      ADD COLUMN IF NOT EXISTS duration_days INTEGER CHECK (duration_days IS NULL OR duration_days > 0);
  END IF;
END $$;

-- 3. Seed configurable CUSTOM plan template alongside BASIC, STANDARD, ADVANCED
INSERT INTO public.subscription_plans (
  id, code, name, description, max_employees, monthly_price, annual_price,
  default_trial_days, default_grace_days, is_custom, is_system, is_active, sort_order
)
VALUES (
  '00000000-0000-4000-8000-000000000004'::uuid,
  'CUSTOM',
  'Custom Enterprise Plan',
  'Tailored employee limits, custom pricing, custom duration, and per-company module entitlements',
  NULL,
  0.00,
  0.00,
  3,
  7,
  TRUE,
  TRUE,
  TRUE,
  40
)
ON CONFLICT (code) DO NOTHING;

-- Default CUSTOM plan mappings to core modules (Super Admin configures per-company overrides)
INSERT INTO public.plan_module_mappings (plan_id, module_key, is_enabled)
SELECT p.id, m.module_key, TRUE
FROM public.subscription_plans p
JOIN public.modules_catalog m ON m.is_core = TRUE
WHERE p.code = 'CUSTOM'
ON CONFLICT (plan_id, module_key) DO NOTHING;

-- 4. Ensure VRM Structures ('company-a') stays grandfathered and never enters trial
UPDATE public.company_subscriptions
SET
  status = 'ACTIVE',
  is_grandfathered = TRUE,
  auto_suspend_exempt = TRUE,
  trial_days = 0,
  trial_start_at = NULL,
  trial_end_at = NULL,
  current_period_end = NULL,
  billing_cycle = 'GRANDFATHERED',
  updated_at = NOW()
WHERE company_id = 'company-a';

COMMIT;
