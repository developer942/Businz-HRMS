-- ============================================================================
-- Migration 055: Canonical BUSINZ HRMS Modules (23) & Exact Enterprise Integrations (8)
-- ============================================================================
-- Aligns modules_catalog strictly to the actual BUSINZ HRMS sidebar modules
-- and the 8 real enterprise integrations configured in Settings -> Integrations.
-- Deactivates non-HRMS filler keys (is_active = FALSE) without dropping rows
-- so all existing foreign keys and VRM records remain 100% preserved.
-- Safe and idempotent on both PostgreSQL 16 and PGlite.
-- ============================================================================

BEGIN;

-- 1. Upsert the 23 exact BUSINZ HRMS modules (matching Sidebar.tsx labels)
INSERT INTO public.modules_catalog (module_key, display_name, category, description, is_core, depends_on, sort_order, is_active)
VALUES
  -- Organization
  ('dashboard',        'Dashboard',                 'Organization',       'Executive and employee overview dashboard',             TRUE,  '{}',                         10, TRUE),
  ('employees',        'Employee Directory',        'Organization',       'Employee profiles, onboarding, and directory',          TRUE,  '{}',                         20, TRUE),

  -- Time & Attendance
  ('face_attendance',  'Live Face Attendance',      'Time & Attendance',  'Biometric face scan check-in and check-out',            FALSE, ARRAY['employees'],           30, TRUE),
  ('attendance_log',   'Attendance Log',            'Time & Attendance',  'Daily punch logs and manual attendance corrections',    FALSE, ARRAY['employees'],           32, TRUE),
  ('attendance',       'Attendance Report',         'Time & Attendance',  'Monthly muster roll and attendance reporting',          FALSE, ARRAY['employees'],           34, TRUE),
  ('leave',            'Leave Management',          'Time & Attendance',  'Leave applications, balances, and approvals',           FALSE, ARRAY['employees'],           36, TRUE),
  ('shift',            'Shift Management',          'Time & Attendance',  'Work shifts, rosters, and shift change requests',       FALSE, ARRAY['employees'],           38, TRUE),
  ('overtime',         'Overtime Management',       'Time & Attendance',  'Overtime policies, logs, and approvals',                FALSE, ARRAY['employees','attendance'], 40, TRUE),

  -- Workflow & Ops
  ('tasks',            'Tasks',                     'Workflow & Ops',     'Task assignment, status workflow, and tracking',        FALSE, ARRAY['employees'],           50, TRUE),
  ('tracking',         'Tracking',                  'Workflow & Ops',     'Live GPS field duty tracking and verified routes',      FALSE, ARRAY['employees'],           52, TRUE),
  ('customer_data',    'Contact Card Scanner',      'Workflow & Ops',     'Two-sided business card scanner and contact directory', FALSE, ARRAY['employees'],           54, TRUE),
  ('whatsapp_crm',     'WhatsApp CRM',              'Workflow & Ops',     'WhatsApp inbox, templates, broadcasts, and leads',      FALSE, ARRAY['employees'],           56, TRUE),
  ('performance',      'Performance',               'Workflow & Ops',     'Employee appraisals, KPIs, and performance history',    FALSE, ARRAY['employees'],           58, TRUE),
  ('recruitment',      'Recruitment',               'Workflow & Ops',     'Job openings, candidates, and referral pipeline',       FALSE, ARRAY['employees'],           60, TRUE),

  -- Finance & Payroll
  ('accounts_payment', 'Payment Disbursement',      'Finance & Payroll',  'Accounts disbursement register and settlement queue',   FALSE, ARRAY['employees'],           70, TRUE),
  ('finance_claims',   'Finance and Claims',        'Finance & Payroll',  'Field visit advances, daily expenses, and claims',      FALSE, ARRAY['employees'],           72, TRUE),
  ('payroll',          'Payroll',                   'Finance & Payroll',  'Monthly payroll runs, statutory compliance & payslips', FALSE, ARRAY['employees','attendance'], 74, TRUE),
  ('advance_salary',   'Advance Salary Management', 'Finance & Payroll',  'Salary advances, disbursements, and EMI repayments',    FALSE, ARRAY['employees','payroll'], 76, TRUE),
  ('petty_cash',       'Petty Cash',                'Finance & Payroll',  'Petty cash accounts, fund requests, and ledger',        FALSE, ARRAY['employees'],           78, TRUE),

  -- Workspace & Reports
  ('assets',           'Asset Management',          'Workspace & Reports','Company hardware, asset assignment, and audit trail',   FALSE, ARRAY['employees'],           80, TRUE),

  -- AI & Assistant
  ('ai_chatbot',       'BUSINZ Chat Bot',           'AI & Assistant',     'AI executive assistant and conversational HRMS queries',FALSE, ARRAY['employees'],           90, TRUE),

  -- System & Config
  ('notifications',    'Notifications',             'System & Config',    'In-app notification center and alerts',                 TRUE,  '{}',                        100, TRUE),
  ('settings',         'Settings',                  'System & Config',    'Company configuration, RBAC, and policies',             TRUE,  '{}',                        110, TRUE),

  -- The 8 Exact Enterprise Integrations (matching IntegrationsSettings.tsx)
  ('integration_whatsapp',         'WhatsApp Business Cloud API (Meta)',             'Integrations', 'Official Meta Cloud API for WhatsApp CRM & alerts',      FALSE, ARRAY['settings'], 201, TRUE),
  ('integration_meta_ads',         'Meta Ads (Facebook & Instagram Lead Sync)',      'Integrations', 'Auto-sync Facebook & Instagram lead forms into CRM',     FALSE, ARRAY['settings'], 202, TRUE),
  ('integration_gemini_ai',        'Google Gemini AI & BUSINZ Chat Bot',             'Integrations', 'Gemini AI key & model configuration for Chat Bot & OCR', FALSE, ARRAY['settings'], 203, TRUE),
  ('integration_google_workspace', 'Google Workspace / Gmail SMTP & Calendar',       'Integrations', 'Company SMTP email delivery for payslips & OTPs',        FALSE, ARRAY['settings'], 204, TRUE),
  ('integration_tally_zoho',       'Tally Prime & Zoho Books Accounting Sync',       'Integrations', 'Automated payroll & expense ledger accounting sync',     FALSE, ARRAY['settings'], 205, TRUE),
  ('integration_biometrics',       'Biometric Attendance Hardware Gateway',          'Integrations', 'LAN biometric fingerprint / face machine punch sync',    FALSE, ARRAY['settings'], 206, TRUE),
  ('integration_google_maps',      'Google Maps Platform & Live GPS Field Tracking', 'Integrations', 'Geofencing, route maps, and reverse geocoding',          FALSE, ARRAY['settings'], 207, TRUE),
  ('integration_sms_otp_gateway',  'Indian DLT SMS OTP Gateway (Mobile Login)',      'Integrations', 'TRAI DLT SMS OTP delivery for mobile login',             FALSE, ARRAY['settings'], 208, TRUE)
ON CONFLICT (module_key) DO UPDATE SET
  display_name = EXCLUDED.display_name,
  category     = EXCLUDED.category,
  description  = EXCLUDED.description,
  is_core      = EXCLUDED.is_core,
  depends_on   = EXCLUDED.depends_on,
  sort_order   = EXCLUDED.sort_order,
  is_active    = TRUE;

-- 2. Deactivate legacy non-HRMS filler entries (keep rows intact for FK compatibility)
UPDATE public.modules_catalog
SET is_active = FALSE
WHERE module_key IN (
  'profile',
  'holidays',
  'payroll_advanced',
  'expenses',
  'documents',
  'site_visit',
  'charts_advanced',
  'reports',
  'reports_advanced',
  'integrations'
);

-- 3. Refresh canonical plan_module_mappings cleanly for active modules & integrations
DELETE FROM public.plan_module_mappings
WHERE plan_id IN (
  SELECT id FROM public.subscription_plans
  WHERE code IN ('BASIC', 'STANDARD', 'ADVANCED', 'CUSTOM', 'GRANDFATHERED_VRM')
);

-- BASIC: Core HRMS + Attendance + Leave + Shift + Tasks + Payroll (No extra paid integrations by default)
INSERT INTO public.plan_module_mappings (plan_id, module_key, is_enabled)
SELECT p.id, m.module_key, TRUE
FROM public.subscription_plans p
JOIN public.modules_catalog m ON m.is_active = TRUE AND m.module_key IN (
  'dashboard', 'employees', 'face_attendance', 'attendance_log', 'attendance',
  'leave', 'shift', 'tasks', 'payroll', 'notifications', 'settings',
  'integration_google_workspace'
)
WHERE p.code = 'BASIC'
ON CONFLICT (plan_id, module_key) DO UPDATE SET is_enabled = TRUE;

-- STANDARD: BASIC + Overtime + Tracking + Performance + Recruitment + BUSINZ Chat Bot + 3 Integrations
INSERT INTO public.plan_module_mappings (plan_id, module_key, is_enabled)
SELECT p.id, m.module_key, TRUE
FROM public.subscription_plans p
JOIN public.modules_catalog m ON m.is_active = TRUE AND m.module_key IN (
  'dashboard', 'employees', 'face_attendance', 'attendance_log', 'attendance',
  'leave', 'shift', 'overtime', 'tasks', 'tracking', 'performance', 'recruitment',
  'payroll', 'ai_chatbot', 'notifications', 'settings',
  'integration_google_workspace', 'integration_gemini_ai', 'integration_google_maps'
)
WHERE p.code = 'STANDARD'
ON CONFLICT (plan_id, module_key) DO UPDATE SET is_enabled = TRUE;

-- ADVANCED & GRANDFATHERED_VRM: All 23 active HRMS Modules + All 8 Enterprise Integrations
INSERT INTO public.plan_module_mappings (plan_id, module_key, is_enabled)
SELECT p.id, m.module_key, TRUE
FROM public.subscription_plans p
JOIN public.modules_catalog m ON m.is_active = TRUE
WHERE p.code IN ('ADVANCED', 'GRANDFATHERED_VRM')
ON CONFLICT (plan_id, module_key) DO UPDATE SET is_enabled = TRUE;

-- CUSTOM: Starts with 4 core HRMS modules (Super Admin chooses exact modules & integrations)
INSERT INTO public.plan_module_mappings (plan_id, module_key, is_enabled)
SELECT p.id, m.module_key, TRUE
FROM public.subscription_plans p
JOIN public.modules_catalog m ON m.is_active = TRUE AND m.is_core = TRUE
WHERE p.code = 'CUSTOM'
ON CONFLICT (plan_id, module_key) DO UPDATE SET is_enabled = TRUE;

-- 4. Ensure grandfathered VRM (company-a) has all 23 HRMS modules + all 8 Integrations enabled
INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source, reason)
SELECT 'company-a', m.module_key, TRUE, 'GRANDFATHERED', 'Preserve all VRM HRMS modules and integrations'
FROM public.modules_catalog m
WHERE m.is_active = TRUE
ON CONFLICT (company_id, module_key) DO UPDATE SET is_enabled = TRUE;

INSERT INTO public.schema_migrations (version, name)
VALUES ('055', '055_saas_canonical_hrms_modules_and_integrations.sql')
ON CONFLICT (version) DO NOTHING;

COMMIT;
