-- ============================================================================
-- Migration 053: Complete Child/Secondary Table Tenant Backfill, Scoped
-- Uniqueness Constraints & Tenant Performance Indexes (Phase 3)
--
-- Strictly additive & idempotent:
-- * Backfills company_id across all remaining child & module tables (CRM,
--   Petty Cash, Finance & Claims audit logs, Advance Salary children, Payroll
--   revisions, Field Tracking segments/stops, Customer consent & WA templates).
-- * Replaces remaining global unique constraints that would collide across
--   tenants (petty_cash request/receipt numbers, crm_tags, crm_ai_configs).
-- * Adds hot-path composite tenant indexes without duplicating 047/051 indexes.
-- * Does NOT activate RLS in production (remains gated by Migration 052).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Customer, WhatsApp & CRM Child/Secondary Tables Backfill
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  rec RECORD;
BEGIN
  -- Ensure base tables referenced below have company_id NOT NULL
  IF to_regclass('public.customer_consent_records') IS NOT NULL THEN
    ALTER TABLE public.customer_consent_records ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.customer_contacts') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'customer_consent_records' AND column_name = 'customer_contact_id'
       ) THEN
      UPDATE public.customer_consent_records r
         SET company_id = c.company_id
        FROM public.customer_contacts c
       WHERE r.customer_contact_id = c.id
         AND (r.company_id IS NULL OR r.company_id IS DISTINCT FROM c.company_id);
    END IF;
    UPDATE public.customer_consent_records SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.customer_consent_records ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.customer_consent_records ALTER COLUMN company_id SET NOT NULL;
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'customer_consent_records' AND column_name = 'timestamp'
    ) THEN
      CREATE INDEX IF NOT EXISTS idx_customer_consent_company ON public.customer_consent_records (company_id, timestamp DESC);
    ELSE
      CREATE INDEX IF NOT EXISTS idx_customer_consent_company ON public.customer_consent_records (company_id);
    END IF;
  END IF;

  IF to_regclass('public.whatsapp_templates') IS NOT NULL THEN
    ALTER TABLE public.whatsapp_templates ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.whatsapp_templates SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.whatsapp_templates ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.whatsapp_templates ALTER COLUMN company_id SET NOT NULL;
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'whatsapp_templates' AND column_name = 'template_name'
    ) THEN
      CREATE INDEX IF NOT EXISTS idx_whatsapp_templates_company ON public.whatsapp_templates (company_id, template_name);
    ELSE
      CREATE INDEX IF NOT EXISTS idx_whatsapp_templates_company ON public.whatsapp_templates (company_id);
    END IF;
  END IF;

  IF to_regclass('public.crm_tags') IS NOT NULL THEN
    ALTER TABLE public.crm_tags ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.crm_tags SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.crm_tags ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.crm_tags ALTER COLUMN company_id SET NOT NULL;
    FOR rec IN
      SELECT conname FROM pg_constraint
       WHERE conrelid = 'public.crm_tags'::regclass AND contype = 'u' AND conname LIKE '%name%'
    LOOP
      EXECUTE format('ALTER TABLE public.crm_tags DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_tags_company_name
      ON public.crm_tags (company_id, LOWER(TRIM(name)));
  END IF;

  IF to_regclass('public.crm_contact_tags') IS NOT NULL THEN
    ALTER TABLE public.crm_contact_tags ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.crm_contacts') IS NOT NULL THEN
      UPDATE public.crm_contact_tags ct
         SET company_id = c.company_id
        FROM public.crm_contacts c
       WHERE ct.contact_id = c.id
         AND (ct.company_id IS NULL OR ct.company_id IS DISTINCT FROM c.company_id);
    END IF;
    UPDATE public.crm_contact_tags SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.crm_contact_tags ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.crm_contact_tags ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_crm_contact_tags_company ON public.crm_contact_tags (company_id, contact_id);
  END IF;

  IF to_regclass('public.crm_broadcasts') IS NOT NULL THEN
    ALTER TABLE public.crm_broadcasts ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.crm_broadcasts SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.crm_broadcasts ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.crm_broadcasts ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_crm_broadcasts_company ON public.crm_broadcasts (company_id, created_at DESC);
  END IF;

  IF to_regclass('public.crm_broadcast_recipients') IS NOT NULL THEN
    ALTER TABLE public.crm_broadcast_recipients ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.crm_broadcasts') IS NOT NULL THEN
      UPDATE public.crm_broadcast_recipients br
         SET company_id = b.company_id
        FROM public.crm_broadcasts b
       WHERE br.broadcast_id = b.id
         AND (br.company_id IS NULL OR br.company_id IS DISTINCT FROM b.company_id);
    END IF;
    UPDATE public.crm_broadcast_recipients SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.crm_broadcast_recipients ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.crm_broadcast_recipients ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.crm_automations') IS NOT NULL THEN
    ALTER TABLE public.crm_automations ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.crm_automations SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.crm_automations ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.crm_automations ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.crm_automation_steps') IS NOT NULL THEN
    ALTER TABLE public.crm_automation_steps ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.crm_automations') IS NOT NULL THEN
      UPDATE public.crm_automation_steps s
         SET company_id = a.company_id
        FROM public.crm_automations a
       WHERE s.automation_id = a.id
         AND (s.company_id IS NULL OR s.company_id IS DISTINCT FROM a.company_id);
    END IF;
    UPDATE public.crm_automation_steps SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.crm_automation_steps ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.crm_automation_steps ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.crm_automation_logs') IS NOT NULL THEN
    ALTER TABLE public.crm_automation_logs ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.crm_automations') IS NOT NULL THEN
      UPDATE public.crm_automation_logs l
         SET company_id = a.company_id
        FROM public.crm_automations a
       WHERE l.automation_id = a.id
         AND (l.company_id IS NULL OR l.company_id IS DISTINCT FROM a.company_id);
    END IF;
    UPDATE public.crm_automation_logs SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.crm_automation_logs ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.crm_automation_logs ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.crm_automation_pending_executions') IS NOT NULL THEN
    ALTER TABLE public.crm_automation_pending_executions ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.crm_automations') IS NOT NULL THEN
      UPDATE public.crm_automation_pending_executions p
         SET company_id = a.company_id
        FROM public.crm_automations a
       WHERE p.automation_id = a.id
         AND (p.company_id IS NULL OR p.company_id IS DISTINCT FROM a.company_id);
    END IF;
    UPDATE public.crm_automation_pending_executions SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.crm_automation_pending_executions ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.crm_automation_pending_executions ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.crm_ai_configs') IS NOT NULL THEN
    ALTER TABLE public.crm_ai_configs ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.crm_ai_configs SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.crm_ai_configs ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.crm_ai_configs ALTER COLUMN company_id SET NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_ai_configs_company ON public.crm_ai_configs (company_id);
  END IF;

  IF to_regclass('public.crm_deleted_templates') IS NOT NULL THEN
    ALTER TABLE public.crm_deleted_templates ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.crm_deleted_templates SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.crm_deleted_templates ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.crm_deleted_templates ALTER COLUMN company_id SET NOT NULL;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Petty Cash Module Tables Backfill & Scoped Uniqueness
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  rec RECORD;
BEGIN
  IF to_regclass('public.petty_cash_requests') IS NOT NULL THEN
    ALTER TABLE public.petty_cash_requests ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.petty_cash_accounts') IS NOT NULL THEN
      UPDATE public.petty_cash_requests r
         SET company_id = a.company_id
        FROM public.petty_cash_accounts a
       WHERE r.account_id = a.id
         AND (r.company_id IS NULL OR r.company_id IS DISTINCT FROM a.company_id);
    END IF;
    UPDATE public.petty_cash_requests SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.petty_cash_requests ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.petty_cash_requests ALTER COLUMN company_id SET NOT NULL;

    FOR rec IN
      SELECT conname FROM pg_constraint
       WHERE conrelid = 'public.petty_cash_requests'::regclass AND contype = 'u' AND conname LIKE '%request_number%'
    LOOP
      EXECUTE format('ALTER TABLE public.petty_cash_requests DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_petty_cash_requests_company_number
      ON public.petty_cash_requests (company_id, request_number);
    CREATE INDEX IF NOT EXISTS idx_petty_cash_requests_company_status
      ON public.petty_cash_requests (company_id, status, created_at DESC);
  END IF;

  IF to_regclass('public.petty_cash_disbursements') IS NOT NULL THEN
    ALTER TABLE public.petty_cash_disbursements ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.petty_cash_requests') IS NOT NULL THEN
      UPDATE public.petty_cash_disbursements d
         SET company_id = r.company_id
        FROM public.petty_cash_requests r
       WHERE d.request_id = r.id
         AND (d.company_id IS NULL OR d.company_id IS DISTINCT FROM r.company_id);
    END IF;
    UPDATE public.petty_cash_disbursements SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.petty_cash_disbursements ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.petty_cash_disbursements ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.petty_cash_receipts') IS NOT NULL THEN
    ALTER TABLE public.petty_cash_receipts ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.petty_cash_disbursements') IS NOT NULL THEN
      UPDATE public.petty_cash_receipts rec_row
         SET company_id = d.company_id
        FROM public.petty_cash_disbursements d
       WHERE rec_row.disbursement_id = d.id
         AND (rec_row.company_id IS NULL OR rec_row.company_id IS DISTINCT FROM d.company_id);
    END IF;
    UPDATE public.petty_cash_receipts SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.petty_cash_receipts ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.petty_cash_receipts ALTER COLUMN company_id SET NOT NULL;

    FOR rec IN
      SELECT conname FROM pg_constraint
       WHERE conrelid = 'public.petty_cash_receipts'::regclass AND contype = 'u' AND conname LIKE '%receipt_number%'
    LOOP
      EXECUTE format('ALTER TABLE public.petty_cash_receipts DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_petty_cash_receipts_company_number
      ON public.petty_cash_receipts (company_id, receipt_number);
  END IF;

  IF to_regclass('public.petty_cash_expenses') IS NOT NULL THEN
    ALTER TABLE public.petty_cash_expenses ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.petty_cash_accounts') IS NOT NULL THEN
      UPDATE public.petty_cash_expenses e
         SET company_id = a.company_id
        FROM public.petty_cash_accounts a
       WHERE e.account_id = a.id
         AND (e.company_id IS NULL OR e.company_id IS DISTINCT FROM a.company_id);
    END IF;
    UPDATE public.petty_cash_expenses SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.petty_cash_expenses ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.petty_cash_expenses ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_petty_cash_expenses_company_date
      ON public.petty_cash_expenses (company_id, expense_date DESC);
  END IF;

  IF to_regclass('public.petty_cash_ledger') IS NOT NULL THEN
    ALTER TABLE public.petty_cash_ledger ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.petty_cash_accounts') IS NOT NULL THEN
      UPDATE public.petty_cash_ledger l
         SET company_id = a.company_id
        FROM public.petty_cash_accounts a
       WHERE l.account_id = a.id
         AND (l.company_id IS NULL OR l.company_id IS DISTINCT FROM a.company_id);
    END IF;
    UPDATE public.petty_cash_ledger SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.petty_cash_ledger ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.petty_cash_ledger ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.petty_cash_attachments') IS NOT NULL THEN
    ALTER TABLE public.petty_cash_attachments ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.petty_cash_attachments SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.petty_cash_attachments ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.petty_cash_attachments ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.petty_cash_audit_logs') IS NOT NULL THEN
    ALTER TABLE public.petty_cash_audit_logs ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.petty_cash_audit_logs SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.petty_cash_audit_logs ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.petty_cash_audit_logs ALTER COLUMN company_id SET NOT NULL;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Finance & Claims, Advance Salary, Payroll Revision & Field Tracking Children
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.field_allowance_audit_logs') IS NOT NULL THEN
    ALTER TABLE public.field_allowance_audit_logs ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.field_allowance_requests') IS NOT NULL THEN
      UPDATE public.field_allowance_audit_logs l
         SET company_id = r.company_id
        FROM public.field_allowance_requests r
       WHERE l.request_id = r.id
         AND (l.company_id IS NULL OR l.company_id IS DISTINCT FROM r.company_id);
    END IF;
    UPDATE public.field_allowance_audit_logs SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.field_allowance_audit_logs ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.field_allowance_audit_logs ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.payroll_revision_audit_logs') IS NOT NULL THEN
    ALTER TABLE public.payroll_revision_audit_logs ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.payroll_runs') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'payroll_revision_audit_logs' AND column_name = 'payroll_run_id'
       ) THEN
      UPDATE public.payroll_revision_audit_logs l
         SET company_id = pr.company_id
        FROM public.payroll_runs pr
       WHERE l.payroll_run_id = pr.id::text
         AND (l.company_id IS NULL OR l.company_id IS DISTINCT FROM pr.company_id);
    END IF;
    UPDATE public.payroll_revision_audit_logs SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.payroll_revision_audit_logs ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.payroll_revision_audit_logs ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.advance_salary_repayments') IS NOT NULL THEN
    ALTER TABLE public.advance_salary_repayments ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.advance_salary_requests') IS NOT NULL THEN
      UPDATE public.advance_salary_repayments rep
         SET company_id = req.company_id
        FROM public.advance_salary_requests req
       WHERE rep.advance_id = req.id
         AND (rep.company_id IS NULL OR rep.company_id IS DISTINCT FROM req.company_id);
    END IF;
    UPDATE public.advance_salary_repayments SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.advance_salary_repayments ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.advance_salary_repayments ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.advance_salary_audit_logs') IS NOT NULL THEN
    ALTER TABLE public.advance_salary_audit_logs ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.advance_salary_requests') IS NOT NULL THEN
      UPDATE public.advance_salary_audit_logs log_row
         SET company_id = req.company_id
        FROM public.advance_salary_requests req
       WHERE log_row.advance_id = req.id
         AND (log_row.company_id IS NULL OR log_row.company_id IS DISTINCT FROM req.company_id);
    END IF;
    UPDATE public.advance_salary_audit_logs SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.advance_salary_audit_logs ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.advance_salary_audit_logs ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.field_visit_distance_segments') IS NOT NULL THEN
    ALTER TABLE public.field_visit_distance_segments ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.field_trip_sessions') IS NOT NULL THEN
      UPDATE public.field_visit_distance_segments s
         SET company_id = t.company_id
        FROM public.field_trip_sessions t
       WHERE s.trip_id = t.id
         AND (s.company_id IS NULL OR s.company_id IS DISTINCT FROM t.company_id);
    END IF;
    UPDATE public.field_visit_distance_segments SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.field_visit_distance_segments ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.field_visit_distance_segments ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.field_visit_stops') IS NOT NULL THEN
    ALTER TABLE public.field_visit_stops ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.field_trip_sessions') IS NOT NULL THEN
      UPDATE public.field_visit_stops s
         SET company_id = t.company_id
        FROM public.field_trip_sessions t
       WHERE s.trip_id = t.id
         AND (s.company_id IS NULL OR s.company_id IS DISTINCT FROM t.company_id);
    END IF;
    UPDATE public.field_visit_stops SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.field_visit_stops ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.field_visit_stops ALTER COLUMN company_id SET NOT NULL;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 4. Composite Tenant Query Performance Indexes (Non-Duplicate)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.attendance_records') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_att_records_company_emp_date
      ON public.attendance_records (company_id, employee_id, date DESC);
  END IF;
  IF to_regclass('public.field_location_points') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_field_points_company_emp_recorded
      ON public.field_location_points (company_id, employee_id, recorded_at DESC);
  END IF;
  IF to_regclass('public.payroll_records') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'payroll_records' AND column_name = 'payroll_year'
    ) THEN
      CREATE INDEX IF NOT EXISTS idx_payroll_records_company_period_emp
        ON public.payroll_records (company_id, payroll_year DESC, payroll_month DESC, employee_id);
    ELSIF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'payroll_records' AND column_name = 'pay_period'
    ) THEN
      CREATE INDEX IF NOT EXISTS idx_payroll_records_company_pay_period_emp
        ON public.payroll_records (company_id, pay_period, employee_id);
    END IF;
  END IF;
  IF to_regclass('public.field_allowance_requests') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_field_allowance_req_company_status
      ON public.field_allowance_requests (company_id, status, created_at DESC);
  END IF;
  IF to_regclass('public.advance_salary_requests') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_advance_salary_req_company_status
      ON public.advance_salary_requests (company_id, status, created_at DESC);
  END IF;
  IF to_regclass('public.expenses') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_expenses_company_emp_date
      ON public.expenses (company_id, employee_id, date DESC);
  END IF;
END $$;

INSERT INTO public.schema_migrations (version, name)
VALUES ('053', '053_saas_child_tenant_isolation_and_rls')
ON CONFLICT (version) DO NOTHING;

COMMIT;
