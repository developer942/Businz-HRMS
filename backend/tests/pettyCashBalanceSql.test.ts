import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';

let pgliteDb: PGlite;

vi.mock('../src/config/database.js', async () => {
  const execQuery = async (text: string, params?: unknown[]) => {
    const res = await pgliteDb.query(text, params as any[]);
    return { rows: res.rows, rowCount: res.rows.length > 0 ? res.rows.length : (res.affectedRows ?? 0) };
  };
  return {
    query: vi.fn(execQuery),
    withTransaction: async <T>(fn: (client: { query: typeof execQuery }) => Promise<T>): Promise<T> => {
      await pgliteDb.query('BEGIN');
      try {
        const result = await fn({ query: execQuery });
        await pgliteDb.query('COMMIT');
        return result;
      } catch (err) {
        await pgliteDb.query('ROLLBACK');
        throw err;
      }
    },
  };
});

vi.mock('../src/config/supabase.js', () => ({
  isRealSupabaseConfigured: () => false,
  getSupabaseAdmin: () => {
    throw new Error('Supabase disabled in SQL unit test');
  },
}));

describe('PettyCashRepository - Authoritative PostgreSQL Balance & Pending Receipt Reconciliation', () => {
  const ceoId = '11111111-1111-4111-8111-111111111111';
  const prevCustId = '22222222-2222-4222-8222-222222222222';
  const activeCustId = '33333333-3333-4333-8333-333333333333';
  const acc1Id = '4a3e0d4f-fbaf-47ad-89f3-f1bcbfca5bbf';
  const acc2Id = '87da8a8e-b645-47a4-a196-73460a589326';
  const catId = '55555555-5555-4555-8555-555555555555';

  const req1Id = '011742cb-02c3-4e59-a1dc-bf519435c077';
  const req2Id = '4806239f-05d5-40c4-993d-d1168af419f1';
  const req3Id = '0665f069-2201-4459-b18d-34e68f85bb71';
  const req4Id = 'e5069cc7-e6ea-44be-ab74-1a6c47bee71d';
  const req5Id = 'a57867f2-a5ba-4901-b8e0-934df7aec856';

  const disb1Id = 'b93871c6-dbc2-4dd6-b049-d633f85ca130';
  const disb2Id = 'b13769d2-ea13-4349-aa1e-755dbe62773f';
  const disb3Id = '51320980-73eb-4a53-8263-6604dfdd3bd1';
  const disb4Id = 'a8dfee93-75a3-4185-ba26-0c8a4e369829';
  const disb5Id = '34eed465-f651-467b-87ab-f6fe1c804c8c';

  beforeAll(async () => {
    pgliteDb = new PGlite();

    await pgliteDb.exec(`
      CREATE TABLE public.employees (
        id UUID PRIMARY KEY,
        employee_id TEXT NOT NULL,
        company_id TEXT NOT NULL DEFAULT 'company-a'
      );
      INSERT INTO public.employees (id, employee_id, company_id) VALUES
        ('${ceoId}', 'VRM-001', 'company-a'),
        ('${prevCustId}', 'VRM-013', 'company-a'),
        ('${activeCustId}', 'VRM-032', 'company-a');
    `);

    const mig17 = fs.readFileSync(path.resolve(process.cwd(), 'migrations/017_petty_cash_module.sql'), 'utf8');
    const mig20 = fs.readFileSync(path.resolve(process.cwd(), 'migrations/020_petty_cash_disbursement_ledger.sql'), 'utf8');
    await pgliteDb.exec(mig17);
    await pgliteDb.exec(mig20);

    await pgliteDb.exec(`
      INSERT INTO public.petty_cash_categories (id, company_id, name, is_active)
      VALUES ('${catId}', 'company-a', 'Snacks', true)
      ON CONFLICT (company_id, name) DO NOTHING;

      -- Account 1 (TRANSFERRED): ₹35,000 legacy direct disbursement, ₹17,096.21 spent, ₹17,903.79 handed over
      INSERT INTO public.petty_cash_accounts (id, company_id, custodian_id, custodian_employee_id, custodian_name, assigned_by_id, assigned_by_name, assignment_date, status, current_balance, low_balance_threshold)
      VALUES
        ('${acc1Id}', 'company-a', '${prevCustId}', 'VRM-013', 'Prev Custodian', '${ceoId}', 'CEO', '2026-11-06', 'TRANSFERRED', 0.00, 1000.00),
        ('${acc2Id}', 'company-a', '${activeCustId}', 'VRM-032', 'Active Custodian', '${ceoId}', 'CEO', '2026-11-28', 'ACTIVE', 844.94, 1000.00);

      INSERT INTO public.petty_cash_requests (id, request_number, company_id, account_id, employee_id, employee_name, employee_code, requested_amount, approved_amount, request_date, purpose, status)
      VALUES
        ('${req1Id}', 'PCR-2026-0001', 'company-a', '${acc1Id}', '${prevCustId}', 'Prev Custodian', 'VRM-013', 35000.00, 35000.00, '2026-11-06', 'Initial fund', 'COMPLETED'),
        ('${req2Id}', 'PCR-2026-0002', 'company-a', '${acc2Id}', '${activeCustId}', 'Active Custodian', 'VRM-032', 50000.00, 50000.00, '2026-11-17', 'Nov replenishment', 'COMPLETED'),
        ('${req3Id}', 'PCR-2026-0005', 'company-a', '${acc2Id}', '${activeCustId}', 'Active Custodian', 'VRM-032', 30208.00, 30208.00, '2026-12-07', 'Customer payment', 'DISBURSED_PENDING_RECEIPT'),
        ('${req4Id}', 'PCR-2026-0004', 'company-a', '${acc2Id}', '${activeCustId}', 'Active Custodian', 'VRM-032', 26668.00, 26668.00, '2026-12-04', 'Vendor payment', 'DISBURSED_PENDING_RECEIPT'),
        ('${req5Id}', 'PCR-2026-0003', 'company-a', '${acc2Id}', '${activeCustId}', 'Active Custodian', 'VRM-032', 47679.00, 47679.00, '2026-12-05', 'Site payment', 'DISBURSED_PENDING_RECEIPT');

      INSERT INTO public.petty_cash_disbursements (id, disbursement_number, company_id, request_id, account_id, disbursed_by_id, disbursed_by_name, disbursed_amount, payment_mode, payment_date, payment_reference, status, created_at)
      VALUES
        ('${disb1Id}', 'PCD-2026-0001', 'company-a', '${req1Id}', '${acc1Id}', '${prevCustId}', 'Accounts', 35000.00, 'UPI', '2026-11-06', 'REF-1', 'DISBURSED', '2026-11-06T08:57:23Z'),
        ('${disb2Id}', 'PCD-2026-0002', 'company-a', '${req2Id}', '${acc2Id}', '${activeCustId}', 'Accounts', 50000.00, 'Bank Transfer', '2026-11-17', 'REF-2', 'CONFIRMED', '2026-12-10T12:26:24Z'),
        ('${disb3Id}', 'PCD-2026-0003', 'company-a', '${req3Id}', '${acc2Id}', '${activeCustId}', 'Accounts', 30208.00, 'Bank Transfer', '2026-12-18', 'REF-3', 'DISBURSED', '2026-12-18T09:41:01Z'),
        ('${disb4Id}', 'PCD-2026-0004', 'company-a', '${req4Id}', '${acc2Id}', '${activeCustId}', 'Accounts', 26668.00, 'Bank Transfer', '2026-12-18', 'REF-4', 'DISBURSED', '2026-12-18T09:41:10Z'),
        ('${disb5Id}', 'PCD-2026-0005', 'company-a', '${req5Id}', '${acc2Id}', '${activeCustId}', 'Accounts', 47679.00, 'Bank Transfer', '2026-12-18', 'REF-5', 'DISBURSED', '2026-12-18T09:41:16Z');

      INSERT INTO public.petty_cash_receipts (receipt_number, company_id, request_id, disbursement_id, account_id, custodian_id, status, amount_received, idempotency_key, confirmed_at)
      VALUES ('PCRCP-2026-0001', 'company-a', '${req2Id}', '${disb2Id}', '${acc2Id}', '${activeCustId}', 'CONFIRMED', 50000.00, 'IDEMP-OLD-2', '2026-12-10T12:26:46.301Z');

      INSERT INTO public.petty_cash_expenses (expense_number, company_id, account_id, custodian_id, custodian_name, category_id, category_name, amount, expense_date, reason, payment_mode, status, is_reversed)
      VALUES
        ('PCX-2026-0001', 'company-a', '${acc1Id}', '${prevCustId}', 'Prev Custodian', '${catId}', 'Snacks', 17096.21, '2026-11-15', 'Account 1 Nov expenses', 'Cash', 'RECORDED', false),
        ('PCX-2026-0002', 'company-a', '${acc2Id}', '${activeCustId}', 'Active Custodian', '${catId}', 'Snacks', 17903.79, '2026-11-29', 'Account 2 Nov expense', 'Cash', 'RECORDED', false),
        ('PCX-2026-0003', 'company-a', '${acc2Id}', '${activeCustId}', 'Active Custodian', '${catId}', 'Snacks', 49155.06, '2026-12-14', 'Account 2 Dec expenses', 'Cash', 'RECORDED', false);

      INSERT INTO public.petty_cash_ledger (company_id, account_id, transaction_type, reference_type, reference_id, amount, balance_before, balance_after, description, created_by_id, created_by_name, created_at)
      VALUES
        ('company-a', '${acc1Id}', 'CREDIT', 'DISBURSEMENT', '${disb1Id}', 35000.00, 0.00, 35000.00, 'Legacy direct credit', '${prevCustId}', 'Accounts', '2026-11-06T08:57:23Z'),
        ('company-a', '${acc1Id}', 'ADJUSTMENT', 'RECONCILIATION_ADJUSTMENT', '${acc1Id}', 17903.79, 17903.79, 0.00, 'Handover out', '${ceoId}', 'CEO', '2026-11-28T06:57:25Z'),
        ('company-a', '${acc2Id}', 'CREDIT', 'RECONCILIATION_ADJUSTMENT', '${acc2Id}', 17903.79, 0.00, 17903.79, 'Handover in', '${ceoId}', 'CEO', '2026-11-28T06:57:25Z'),
        ('company-a', '${acc2Id}', 'CREDIT', 'RECEIPT_CONFIRMATION', '${disb2Id}', 50000.00, 0.00, 50000.00, 'Confirmed receipt', '${activeCustId}', 'Active Custodian', '2026-12-10T12:26:46Z');
    `);
  });

  afterAll(async () => {
    await pgliteDb.close();
  });

  it('reconciles exact confirmed allocations, spent, balance and pending receipt totals without counting unconfirmed disbursements', async () => {
    const { PettyCashRepository } = await import('../src/repositories/pettyCashRepository.js');
    const repo = new PettyCashRepository();

    const active = await repo.getActiveAccount('company-a');
    expect(active).not.toBeNull();
    expect(active!.current_balance).toBe(844.94);
    expect(active!.total_cash_received).toBe(85000);
    expect(active!.total_spent).toBe(84155.06);
    expect(active!.pending_receipt_amount).toBe(104555);
    expect(active!.pending_receipt_count).toBe(3);
    expect(Number((active!.total_cash_received! - active!.total_spent!).toFixed(2))).toBe(844.94);

    const disbs = await repo.getDisbursements('company-a');
    const byNum = new Map(disbs.map((d) => [d.disbursement_number, d]));
    expect(byNum.get('PCD-2026-0001')?.is_credited).toBe(true);
    expect(byNum.get('PCD-2026-0002')?.is_credited).toBe(true);
    expect(byNum.get('PCD-2026-0002')?.confirmed_at).toMatch(/^2026-12-10/);
    expect(byNum.get('PCD-2026-0003')?.is_credited).toBe(false);
    expect(byNum.get('PCD-2026-0003')?.confirmed_at).toBeNull();
    expect(byNum.get('PCD-2026-0004')?.is_credited).toBe(false);
    expect(byNum.get('PCD-2026-0005')?.is_credited).toBe(false);
  });

  it('does NOT absorb unconfirmed DISBURSED rows when recording an expense, and credits each payout exactly once on receipt confirmation', async () => {
    const { PettyCashRepository } = await import('../src/repositories/pettyCashRepository.js');
    const repo = new PettyCashRepository();

    // 1. Record ₹100 expense while ₹1,04,555 is still DISBURSED (unconfirmed)
    const expRes = await repo.recordExpense({
      companyId: 'company-a',
      accountId: acc2Id,
      custodianId: activeCustId,
      custodianEmployeeCode: 'VRM-032',
      custodianName: 'Active Custodian',
      categoryId: catId,
      categoryName: 'Snacks',
      amount: 100,
      expenseDate: '2026-12-18',
      reason: 'Tea while 3 disbursements await confirmation',
      paymentMode: 'Cash',
    });
    // CRITICAL: Must be 744.94, NEVER 105,299.94!
    expect(expRes.newBalance).toBe(744.94);

    // 2. Confirm all 3 pending disbursements -> credits each EXACTLY ONCE
    const c1 = await repo.confirmReceipt({
      companyId: 'company-a',
      disbursementId: disb3Id,
      custodianId: activeCustId,
      custodianCode: 'VRM-032',
      custodianName: 'Active Custodian',
      action: 'CONFIRM',
      idempotencyKey: 'SQL-IDEMP-3',
    });
    expect(c1.newBalance).toBe(30952.94);

    const c2 = await repo.confirmReceipt({
      companyId: 'company-a',
      disbursementId: disb4Id,
      custodianId: activeCustId,
      custodianCode: 'VRM-032',
      custodianName: 'Active Custodian',
      action: 'CONFIRM',
      idempotencyKey: 'SQL-IDEMP-4',
    });
    expect(c2.newBalance).toBe(57620.94);

    const c3 = await repo.confirmReceipt({
      companyId: 'company-a',
      disbursementId: disb5Id,
      custodianId: activeCustId,
      custodianCode: 'VRM-032',
      custodianName: 'Active Custodian',
      action: 'CONFIRM',
      idempotencyKey: 'SQL-IDEMP-5',
    });
    expect(c3.newBalance).toBe(105299.94);

    // 3. Re-confirming an already confirmed disbursement with a fresh idempotency key is rejected (never double-credits)
    await expect(
      repo.confirmReceipt({
        companyId: 'company-a',
        disbursementId: disb5Id,
        custodianId: activeCustId,
        custodianCode: 'VRM-032',
        custodianName: 'Active Custodian',
        action: 'CONFIRM',
        idempotencyKey: 'SQL-IDEMP-5-RETRY-NEW-KEY',
      })
    ).rejects.toThrow(/already been confirmed/i);

    // 4. Reverse and resubmit the ₹100 expense -> stays 100% consistent with authoritative SQL balance
    const rev = await repo.reverseExpense({
      companyId: 'company-a',
      expenseId: expRes.expense.id,
      reversedById: ceoId,
      reversedByName: 'CEO',
      reversalReason: 'Test reversal',
    });
    expect(rev.newBalance).toBe(105399.94);

    const resub = await repo.resubmitExpense({
      companyId: 'company-a',
      expenseId: expRes.expense.id,
      resubmittedById: activeCustId,
      resubmittedByName: 'Active Custodian',
      reason: 'Updated verified bill reason',
    });
    expect(resub.newBalance).toBe(105299.94);

    // 5. Final check on getActiveAccount()
    const finalAcc = await repo.getActiveAccount('company-a');
    expect(finalAcc!.current_balance).toBe(105299.94);
    expect(finalAcc!.total_cash_received).toBe(189555);
    expect(finalAcc!.total_spent).toBe(84255.06);
    expect(finalAcc!.pending_receipt_amount).toBe(0);
    expect(finalAcc!.pending_receipt_count).toBe(0);
    expect(Number((finalAcc!.total_cash_received! - finalAcc!.total_spent!).toFixed(2))).toBe(
      finalAcc!.current_balance
    );
  });
});
