-- ============================================================================
-- Migration 050: BUSINZ HRMS SaaS Multi-Company Foundation (Phase 1)
-- Strictly additive & idempotent.
-- Preserves VRM Structures India Private Limited (company_id = 'company-a')
-- as a grandfathered, active company with all existing modules, users, password
-- hashes, IDs, and historical records untouched.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_by TEXT NOT NULL DEFAULT current_user
);

-- ----------------------------------------------------------------------------
-- 1. Company Registry (Immutable company_id per Tenant)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.companies (
  id TEXT PRIMARY KEY,
  company_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  legal_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'TRIAL_ACTIVE' CHECK (
    status IN (
      'TRIAL_PENDING',
      'TRIAL_ACTIVE',
      'TRIAL_EXPIRING',
      'TRIAL_EXPIRED',
      'ACTIVE',
      'GRACE_PERIOD',
      'SUSPENDED',
      'ARCHIVED'
    )
  ),
  is_grandfathered BOOLEAN NOT NULL DEFAULT FALSE,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  currency TEXT NOT NULL DEFAULT 'INR',
  country_code TEXT NOT NULL DEFAULT 'IN',
  billing_email TEXT,
  billing_phone TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ
);

-- Seed VRM Structures as existing grandfathered tenant ('company-a')
INSERT INTO public.companies (
  id,
  company_code,
  name,
  legal_name,
  display_name,
  status,
  is_grandfathered,
  timezone,
  currency,
  country_code,
  metadata
)
VALUES (
  'company-a',
  'VRM',
  'VRM Structures',
  'VRM STRUCTURES INDIA PRIVATE LIMITED',
  'VRM Structures India Pvt Ltd',
  'ACTIVE',
  TRUE,
  'Asia/Kolkata',
  'INR',
  'IN',
  '{"grandfathered": true, "tenantOrigin": "pre-saas-vrm"}'::jsonb
)
ON CONFLICT (id) DO UPDATE
SET
  is_grandfathered = TRUE,
  status = CASE WHEN public.companies.status = 'ARCHIVED' THEN public.companies.status ELSE 'ACTIVE' END;

-- ----------------------------------------------------------------------------
-- 2. Unified Platform User Identity (One Identity, Multiple Memberships)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  phone TEXT,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL DEFAULT '',
  legacy_plain_password TEXT,
  is_platform_super_admin BOOLEAN NOT NULL DEFAULT FALSE,
  platform_role TEXT CHECK (platform_role IS NULL OR platform_role IN ('PLATFORM_SUPER_ADMIN')),
  mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  mfa_secret_encrypted TEXT,
  account_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (
    account_status IN ('ACTIVE', 'LOCKED', 'DISABLED', 'DEACTIVATED')
  ),
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  token_version INTEGER NOT NULL DEFAULT 1,
  last_login_at TIMESTAMPTZ,
  password_changed_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower
  ON public.users (LOWER(TRIM(email)));

CREATE INDEX IF NOT EXISTS idx_users_phone
  ON public.users (phone)
  WHERE phone IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_platform_super_admin
  ON public.users (is_platform_super_admin)
  WHERE is_platform_super_admin = TRUE;

-- ----------------------------------------------------------------------------
-- 3. Authorized Company Memberships
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  employee_record_id UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  employee_code TEXT,
  role_key TEXT NOT NULL DEFAULT 'employee',
  role_label TEXT NOT NULL DEFAULT 'Employee',
  department_access TEXT,
  branch_access TEXT,
  permissions_override JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (
    status IN ('ACTIVE', 'SUSPENDED', 'REVOKED')
  ),
  is_billing_admin BOOLEAN NOT NULL DEFAULT FALSE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  revoked_by TEXT,
  CONSTRAINT uq_company_memberships_user_company UNIQUE (user_id, company_id)
);

CREATE INDEX IF NOT EXISTS idx_company_memberships_company_status
  ON public.company_memberships (company_id, status);

CREATE INDEX IF NOT EXISTS idx_company_memberships_emp_record
  ON public.company_memberships (employee_record_id)
  WHERE employee_record_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_company_memberships_emp_code
  ON public.company_memberships (company_id, LOWER(TRIM(employee_code)))
  WHERE employee_code IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 4. Configurable Subscription Plans & Dynamic Module Catalog
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subscription_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  max_employees INTEGER CHECK (max_employees IS NULL OR max_employees > 0),
  monthly_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (monthly_price >= 0),
  annual_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (annual_price >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  default_trial_days INTEGER NOT NULL DEFAULT 3 CHECK (default_trial_days >= 0),
  default_grace_days INTEGER NOT NULL DEFAULT 7 CHECK (default_grace_days >= 0),
  is_custom BOOLEAN NOT NULL DEFAULT FALSE,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.modules_catalog (
  module_key TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT,
  is_core BOOLEAN NOT NULL DEFAULT FALSE,
  depends_on TEXT[] NOT NULL DEFAULT '{}'::text[],
  sort_order INTEGER NOT NULL DEFAULT 100,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.plan_module_mappings (
  plan_id UUID NOT NULL REFERENCES public.subscription_plans(id) ON DELETE CASCADE,
  module_key TEXT NOT NULL REFERENCES public.modules_catalog(module_key) ON DELETE CASCADE,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (plan_id, module_key)
);

-- Seed canonical modules catalog
INSERT INTO public.modules_catalog (module_key, display_name, category, is_core, depends_on, sort_order)
VALUES
  ('dashboard',        'Dashboard',                 'Executive',         TRUE,  '{}',                         10),
  ('profile',          'My Profile',                'System',            TRUE,  '{}',                         15),
  ('employees',        'Employee Directory',        'HR Core',           TRUE,  '{}',                         20),
  ('attendance',       'Attendance & Shifts',       'Time & Attendance', FALSE, ARRAY['employees'],           30),
  ('face_attendance',  'Face Attendance',           'Time & Attendance', FALSE, ARRAY['employees','attendance'], 32),
  ('shift',            'Shift Management',          'Time & Attendance', FALSE, ARRAY['employees','attendance'], 34),
  ('leave',            'Leave Management',          'Time & Attendance', FALSE, ARRAY['employees'],           40),
  ('holidays',         'Holiday Calendar',          'Time & Attendance', FALSE, ARRAY['employees'],           42),
  ('overtime',         'Overtime Policies',         'Time & Attendance', FALSE, ARRAY['employees','attendance'], 44),
  ('tasks',            'Task Management',           'Operations',        FALSE, ARRAY['employees'],           50),
  ('payroll',          'Payroll & Payslips',        'Finance',           FALSE, ARRAY['employees','attendance'], 60),
  ('payroll_advanced', 'Advanced Payroll & Formulations', 'Finance',     FALSE, ARRAY['employees','payroll'], 62),
  ('advance_salary',   'Advance Salary & Loans',    'Finance',           FALSE, ARRAY['employees','payroll'], 64),
  ('finance_claims',   'Finance and Claims',        'Finance',           FALSE, ARRAY['employees'],           66),
  ('petty_cash',       'Petty Cash',                'Finance',           FALSE, ARRAY['employees'],           68),
  ('accounts_payment', 'Accounts Payment Register', 'Finance',           FALSE, ARRAY['employees'],           70),
  ('expenses',         'Expenses',                  'Finance',           FALSE, ARRAY['employees'],           72),
  ('assets',           'Asset Management',          'HR Core',           FALSE, ARRAY['employees'],           80),
  ('performance',      'Performance Management',    'HR Core',           FALSE, ARRAY['employees'],           82),
  ('recruitment',      'Recruitment & Hiring',      'HR Core',           FALSE, ARRAY['employees'],           84),
  ('documents',        'Employee Documents',        'HR Core',           FALSE, ARRAY['employees'],           86),
  ('tracking',         'Live GPS Tracking',         'Field Force',       FALSE, ARRAY['employees','attendance'], 90),
  ('site_visit',       'Field Duty & Site Visits',  'Field Force',       FALSE, ARRAY['employees'],           92),
  ('customer_data',    'Contact Card Scanner & CRM', 'Operations',       FALSE, ARRAY['employees'],           100),
  ('whatsapp_crm',     'WhatsApp CRM',              'Operations',        FALSE, ARRAY['employees'],           102),
  ('ai_chatbot',       'AI Assistant & OCR',        'AI & Analytics',    FALSE, ARRAY['employees'],           110),
  ('charts_advanced',  'Advanced Charts & BI',      'AI & Analytics',    FALSE, ARRAY['dashboard'],           112),
  ('reports',          'Standard Reports',          'Executive',         FALSE, ARRAY['employees'],           120),
  ('reports_advanced', 'Advanced MIS Reports',      'Executive',         FALSE, ARRAY['reports'],             122),
  ('notifications',    'Notifications',             'System',            TRUE,  '{}',                         130),
  ('integrations',     'Integrations',              'System',            FALSE, ARRAY['settings'],            135),
  ('settings',         'Company Settings & RBAC',   'System',            TRUE,  '{}',                         140)
ON CONFLICT (module_key) DO NOTHING;

-- Seed initial configurable plans (prices & modules remain Super Admin editable)
INSERT INTO public.subscription_plans (
  id, code, name, description, max_employees, monthly_price, annual_price,
  default_trial_days, default_grace_days, is_custom, is_system, is_active, sort_order
)
VALUES
  ('00000000-0000-4000-8000-000000000001'::uuid, 'BASIC', 'Basic Plan', 'Core HRMS for up to 50 employees', 50, 0.00, 0.00, 3, 7, FALSE, TRUE, TRUE, 10),
  ('00000000-0000-4000-8000-000000000002'::uuid, 'STANDARD', 'Standard Plan', 'Growth HRMS with tracking, AI assistant & advanced charts for up to 100 employees', 100, 0.00, 0.00, 3, 7, FALSE, TRUE, TRUE, 20),
  ('00000000-0000-4000-8000-000000000003'::uuid, 'ADVANCED', 'Advanced Plan', 'Full enterprise HRMS suite for up to 200 employees', 200, 0.00, 0.00, 3, 7, FALSE, TRUE, TRUE, 30),
  ('00000000-0000-4000-8000-000000000099'::uuid, 'GRANDFATHERED_VRM', 'VRM Legacy Enterprise', 'Grandfathered plan preserving VRM Structures full production access', NULL, 0.00, 0.00, 0, 0, TRUE, TRUE, TRUE, 999)
ON CONFLICT (code) DO NOTHING;

-- Seed configurable BASIC module mappings
INSERT INTO public.plan_module_mappings (plan_id, module_key, is_enabled)
SELECT p.id, m.module_key, TRUE
FROM public.subscription_plans p
JOIN public.modules_catalog m ON m.module_key IN (
  'dashboard', 'profile', 'employees', 'attendance', 'face_attendance', 'shift',
  'leave', 'holidays', 'tasks', 'payroll', 'reports', 'documents', 'notifications', 'settings'
)
WHERE p.code = 'BASIC'
ON CONFLICT (plan_id, module_key) DO NOTHING;

-- Seed configurable STANDARD module mappings
INSERT INTO public.plan_module_mappings (plan_id, module_key, is_enabled)
SELECT p.id, m.module_key, TRUE
FROM public.subscription_plans p
JOIN public.modules_catalog m ON m.module_key IN (
  'dashboard', 'profile', 'employees', 'attendance', 'face_attendance', 'shift',
  'leave', 'holidays', 'overtime', 'tasks', 'payroll', 'reports', 'reports_advanced',
  'charts_advanced', 'ai_chatbot', 'tracking', 'site_visit', 'performance',
  'recruitment', 'documents', 'notifications', 'integrations', 'settings'
)
WHERE p.code = 'STANDARD'
ON CONFLICT (plan_id, module_key) DO NOTHING;

-- Seed configurable ADVANCED & GRANDFATHERED_VRM module mappings (all catalog modules)
INSERT INTO public.plan_module_mappings (plan_id, module_key, is_enabled)
SELECT p.id, m.module_key, TRUE
FROM public.subscription_plans p
CROSS JOIN public.modules_catalog m
WHERE p.code IN ('ADVANCED', 'GRANDFATHERED_VRM')
ON CONFLICT (plan_id, module_key) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 5. Company Subscriptions & Dynamic Per-Company Module Entitlements
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id TEXT NOT NULL UNIQUE REFERENCES public.companies(id) ON DELETE RESTRICT,
  plan_id UUID NOT NULL REFERENCES public.subscription_plans(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'TRIAL_ACTIVE' CHECK (
    status IN (
      'TRIAL_PENDING',
      'TRIAL_ACTIVE',
      'TRIAL_EXPIRING',
      'TRIAL_EXPIRED',
      'CONVERTED_TO_PAID',
      'ACTIVE',
      'EXPIRING',
      'GRACE_PERIOD',
      'SUSPENDED',
      'REACTIVATION_PENDING',
      'CANCELLED'
    )
  ),
  is_grandfathered BOOLEAN NOT NULL DEFAULT FALSE,
  auto_suspend_exempt BOOLEAN NOT NULL DEFAULT FALSE,
  trial_days INTEGER DEFAULT 3 CHECK (trial_days IS NULL OR trial_days >= 0),
  trial_start_at TIMESTAMPTZ,
  trial_end_at TIMESTAMPTZ,
  current_period_start TIMESTAMPTZ,
  current_period_end TIMESTAMPTZ,
  grace_period_days INTEGER NOT NULL DEFAULT 7 CHECK (grace_period_days >= 0),
  grace_end_at TIMESTAMPTZ,
  max_employees_override INTEGER CHECK (max_employees_override IS NULL OR max_employees_override > 0),
  override_expires_at TIMESTAMPTZ,
  override_reason TEXT,
  billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY' CHECK (
    billing_cycle IN ('MONTHLY', 'ANNUAL', 'CUSTOM', 'GRANDFATHERED')
  ),
  custom_price NUMERIC(12, 2),
  currency TEXT NOT NULL DEFAULT 'INR',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.company_module_entitlements (
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  module_key TEXT NOT NULL REFERENCES public.modules_catalog(module_key) ON DELETE CASCADE,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  source TEXT NOT NULL DEFAULT 'PLAN' CHECK (source IN ('PLAN', 'OVERRIDE', 'GRANDFATHERED')),
  updated_by TEXT,
  reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (company_id, module_key)
);

-- Seed VRM Structures grandfathered subscription (never enters trial, exempt from expiry/limits)
INSERT INTO public.company_subscriptions (
  company_id,
  plan_id,
  status,
  is_grandfathered,
  auto_suspend_exempt,
  trial_days,
  trial_start_at,
  trial_end_at,
  current_period_start,
  current_period_end,
  grace_period_days,
  billing_cycle,
  notes
)
SELECT
  'company-a',
  p.id,
  'ACTIVE',
  TRUE,
  TRUE,
  0,
  NULL,
  NULL,
  NOW(),
  NULL,
  0,
  'GRANDFATHERED',
  'Grandfathered production tenant: VRM Structures India Private Limited'
FROM public.subscription_plans p
WHERE p.code = 'GRANDFATHERED_VRM'
ON CONFLICT (company_id) DO UPDATE
SET
  is_grandfathered = TRUE,
  auto_suspend_exempt = TRUE;

-- Enable all catalog modules for VRM Structures
INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, reason)
SELECT 'company-a', m.module_key, TRUE, 'GRANDFATHERED', 'Preserve all existing VRM modules'
FROM public.modules_catalog m
ON CONFLICT (company_id, module_key) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 6. Subscription Payments, Renewal Alerts, Audit & Support Access Tables
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subscription_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  subscription_id UUID NOT NULL REFERENCES public.company_subscriptions(id) ON DELETE RESTRICT,
  plan_id UUID REFERENCES public.subscription_plans(id) ON DELETE SET NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  payment_method TEXT NOT NULL,
  payment_reference TEXT,
  payment_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'PAYMENT_PENDING' CHECK (
    status IN ('PAYMENT_PENDING', 'PAYMENT_VERIFIED', 'PAYMENT_REJECTED', 'RENEWAL_APPROVED')
  ),
  submitted_by TEXT,
  verified_by TEXT,
  verified_at TIMESTAMPTZ,
  rejection_reason TEXT,
  idempotency_key TEXT UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_subscription_payments_company_status
  ON public.subscription_payments (company_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.subscription_alert_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  milestone_days INTEGER NOT NULL UNIQUE CHECK (milestone_days >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  channels TEXT[] NOT NULL DEFAULT ARRAY['IN_APP', 'EMAIL']::text[],
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.subscription_alert_rules (milestone_days, is_active, channels)
VALUES
  (30, TRUE, ARRAY['IN_APP', 'EMAIL']),
  (15, TRUE, ARRAY['IN_APP', 'EMAIL']),
  (7,  TRUE, ARRAY['IN_APP', 'EMAIL']),
  (3,  TRUE, ARRAY['IN_APP', 'EMAIL']),
  (1,  TRUE, ARRAY['IN_APP', 'EMAIL']),
  (0,  TRUE, ARRAY['IN_APP', 'EMAIL'])
ON CONFLICT (milestone_days) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.subscription_renewal_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  subscription_id UUID NOT NULL REFERENCES public.company_subscriptions(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL,
  milestone_days INTEGER NOT NULL,
  recipient_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  recipient_email TEXT,
  channel TEXT NOT NULL DEFAULT 'IN_APP',
  scheduled_date DATE NOT NULL,
  sent_at TIMESTAMPTZ,
  delivery_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    delivery_status IN ('PENDING', 'SENT', 'FAILED', 'SKIPPED')
  ),
  retry_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_renewal_notif_dedup UNIQUE (subscription_id, milestone_days, channel, recipient_user_id, scheduled_date)
);

CREATE TABLE IF NOT EXISTS public.subscription_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  subscription_id UUID REFERENCES public.company_subscriptions(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  previous_status TEXT,
  new_status TEXT,
  previous_plan_code TEXT,
  new_plan_code TEXT,
  actor_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  actor_email TEXT,
  reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_subscription_history_company_created
  ON public.subscription_history (company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.super_admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target_company_id TEXT,
  target_entity_type TEXT,
  target_entity_id TEXT,
  old_values JSONB,
  new_values JSONB,
  reason TEXT,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_super_admin_audit_created
  ON public.super_admin_audit_logs (created_at DESC);

CREATE TABLE IF NOT EXISTS public.support_access_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  granted_to_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  granted_by TEXT NOT NULL,
  reason TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.platform_settings (
  setting_key TEXT PRIMARY KEY,
  setting_val JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 7. Non-Destructive Backfill: Existing Employees -> Users + Memberships
--    * Never modifies employees.id, employee_id, password, or status
--    * Preserves exact password hashes cleanly
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_has_emp_company_id BOOLEAN;
  v_has_profile_data BOOLEAN;
BEGIN
  IF to_regclass('public.employees') IS NULL THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'employees' AND column_name = 'company_id'
  ) INTO v_has_emp_company_id;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'employees' AND column_name = 'profile_data'
  ) INTO v_has_profile_data;

  -- Ensure any secondary company_id already present on employees has a matching companies row
  IF v_has_emp_company_id THEN
    INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
    SELECT DISTINCT
      COALESCE(NULLIF(TRIM(e.company_id), ''), 'company-a'),
      UPPER(REGEXP_REPLACE(COALESCE(NULLIF(TRIM(e.company_id), ''), 'company-a'), '[^a-zA-Z0-9]+', '_', 'g')),
      INITCAP(REPLACE(COALESCE(NULLIF(TRIM(e.company_id), ''), 'company-a'), '-', ' ')),
      INITCAP(REPLACE(COALESCE(NULLIF(TRIM(e.company_id), ''), 'company-a'), '-', ' ')),
      INITCAP(REPLACE(COALESCE(NULLIF(TRIM(e.company_id), ''), 'company-a'), '-', ' ')),
      'ACTIVE',
      FALSE
    FROM public.employees e
    WHERE COALESCE(NULLIF(TRIM(e.company_id), ''), 'company-a') <> 'company-a'
    ON CONFLICT (id) DO NOTHING;
  END IF;

  -- Create unified platform users from distinct valid employee emails (preserving exact password hashes)
  INSERT INTO public.users (
    email,
    phone,
    full_name,
    password_hash,
    legacy_plain_password,
    is_platform_super_admin,
    platform_role,
    account_status,
    must_change_password,
    last_login_at
  )
  SELECT DISTINCT ON (LOWER(TRIM(e.email)))
    LOWER(TRIM(e.email)) AS email,
    NULLIF(TRIM(e.phone), ''),
    COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', e.first_name, e.last_name)), ''), 'Staff'),
    CASE WHEN COALESCE(e.password, '') LIKE '$2%' THEN e.password ELSE '' END,
    CASE WHEN COALESCE(e.password, '') <> '' AND COALESCE(e.password, '') NOT LIKE '$2%' THEN e.password ELSE NULL END,
    FALSE,
    NULL,
    COALESCE(
      NULLIF(UPPER(TRIM(e.account_status)), ''),
      CASE WHEN e.status::text = 'Active' THEN 'ACTIVE' ELSE 'DEACTIVATED' END
    ),
    COALESCE(e.must_change_password, FALSE),
    e.last_login_at
  FROM public.employees e
  WHERE e.email IS NOT NULL AND TRIM(e.email) <> ''
  ORDER BY LOWER(TRIM(e.email)), e.created_at ASC NULLS LAST, e.id ASC
  ON CONFLICT ((LOWER(TRIM(email)))) DO NOTHING;

  -- Link each existing employee record to its company membership (idempotent)
  INSERT INTO public.company_memberships (
    user_id,
    company_id,
    employee_record_id,
    employee_code,
    role_key,
    role_label,
    department_access,
    status,
    is_billing_admin,
    is_default
  )
  SELECT
    u.id,
    CASE
      WHEN v_has_emp_company_id THEN COALESCE(NULLIF(TRIM(e.company_id), ''), 'company-a')
      ELSE 'company-a'
    END AS target_company_id,
    e.id,
    e.employee_id,
    CASE LOWER(COALESCE(r.key, 'employee'))
      WHEN 'super_admin' THEN 'ceo' -- Company rows are never auto-promoted to platform_super_admin
      ELSE LOWER(COALESCE(r.key, 'employee'))
    END,
    CASE LOWER(COALESCE(r.key, 'employee'))
      WHEN 'ceo' THEN 'CEO'
      WHEN 'super_admin' THEN 'CEO'
      WHEN 'hr_admin' THEN 'HR Manager'
      WHEN 'finance_manager' THEN 'Finance Manager'
      WHEN 'dept_manager' THEN 'Department Manager'
      ELSE COALESCE(r.name, 'Employee')
    END,
    d.name,
    CASE
      WHEN COALESCE(UPPER(e.account_status), 'ACTIVE') IN ('DEACTIVATED', 'DISABLED')
        OR e.status::text <> 'Active'
      THEN 'SUSPENDED'
      ELSE 'ACTIVE'
    END,
    CASE WHEN LOWER(COALESCE(r.key, '')) IN ('ceo', 'hr_admin') THEN TRUE ELSE FALSE END,
    TRUE
  FROM public.employees e
  JOIN public.users u ON LOWER(TRIM(u.email)) = LOWER(TRIM(e.email))
  LEFT JOIN public.roles r ON r.id = e.role_id
  LEFT JOIN public.departments d ON d.id = e.department_id
  ON CONFLICT (user_id, company_id) DO UPDATE
  SET
    employee_record_id = COALESCE(public.company_memberships.employee_record_id, EXCLUDED.employee_record_id),
    employee_code = COALESCE(public.company_memberships.employee_code, EXCLUDED.employee_code);
END $$;

INSERT INTO public.schema_migrations (version, name)
VALUES ('050', '050_saas_multi_company_foundation')
ON CONFLICT (version) DO NOTHING;

COMMIT;
