import { Decimal } from 'decimal.js';
import { getSupabaseAdmin, isRealSupabaseConfigured } from '../config/supabase.js';
import { query, withTransaction } from '../config/database.js';
// Standardized Petty Cash expense categories (ordered for clean UX)
const STANDARD_CATEGORY_ORDER = [
    'Inward Transport',
    'Transport',
    'Food',
    'Snacks',
    'Material Purchase',
    'Recharge',
    'Birthday Gift',
    'Repair & Maintenance',
    'Advance',
    'Toll Charge',
];
const DEFAULT_CATEGORIES = [
    { id: 'cat-001', company_id: 'company-a', name: 'Inward Transport', description: 'Inward freight, porter, and incoming material transport charges', is_active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: 'cat-002', company_id: 'company-a', name: 'Transport', description: 'Local transit, auto, taxi, and dispatch transport expenses', is_active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: 'cat-003', company_id: 'company-a', name: 'Food', description: 'Staff meals, lunch, dinner, and official hospitality food', is_active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: 'cat-004', company_id: 'company-a', name: 'Snacks', description: 'Tea, coffee, biscuits, and office refreshments', is_active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: 'cat-005', company_id: 'company-a', name: 'Material Purchase', description: 'Consumables, hardware, tools, and petty material purchases', is_active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: 'cat-006', company_id: 'company-a', name: 'Recharge', description: 'Mobile, data card, DTH, and utility recharges', is_active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: 'cat-007', company_id: 'company-a', name: 'Birthday Gift', description: 'Employee birthday cakes, gifts, and celebrations', is_active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: 'cat-008', company_id: 'company-a', name: 'Repair & Maintenance', description: 'Equipment repair, electrical, plumbing, and office maintenance', is_active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: 'cat-009', company_id: 'company-a', name: 'Advance', description: 'Short-term petty cash employee or vendor advances', is_active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: 'cat-010', company_id: 'company-a', name: 'Toll Charge', description: 'Highway toll, FASTag, and parking toll charges', is_active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
];
// Authoritative SQL predicates for confirmed vs pending disbursements and wallet balance.
// A disbursement is credited into the wallet ONLY when status = 'CONFIRMED', or for legacy
// pre-confirmation rows that already have a CREDIT / DISBURSEMENT entry in petty_cash_ledger.
const CREDITED_DISBURSEMENT_CONDITION_SQL = `(
  d.status = 'CONFIRMED'
  OR (
    d.status = 'DISBURSED'
    AND EXISTS (
      SELECT 1
      FROM public.petty_cash_ledger l
      WHERE l.reference_id = d.id
        AND l.transaction_type = 'CREDIT'
        AND l.reference_type = 'DISBURSEMENT'
    )
  )
)`;
const PENDING_RECEIPT_DISBURSEMENT_CONDITION_SQL = `(
  d.status = 'DISBURSED'
  AND NOT EXISTS (
    SELECT 1
    FROM public.petty_cash_ledger l
    WHERE l.reference_id = d.id
      AND l.transaction_type = 'CREDIT'
      AND l.reference_type = 'DISBURSEMENT'
  )
)`;
// Single source of truth for an account's wallet balance:
// Handover-In credits + Confirmed disbursements + Legacy direct-credited disbursements
// - Handover-Out adjustments - Active (non-reversed) daily expenses.
// Never includes unconfirmed DISBURSED rows awaiting custodian receipt confirmation.
const AUTHORITATIVE_ACCOUNT_BALANCE_SQL = `(
  COALESCE((
    SELECT SUM(l.amount)
    FROM public.petty_cash_ledger l
    WHERE l.account_id = a.id
      AND l.transaction_type = 'CREDIT'
      AND l.reference_type = 'RECONCILIATION_ADJUSTMENT'
  ), 0)
  +
  COALESCE((
    SELECT SUM(d.disbursed_amount)
    FROM public.petty_cash_disbursements d
    WHERE d.account_id = a.id
      AND d.status = 'CONFIRMED'
  ), 0)
  +
  COALESCE((
    SELECT SUM(l.amount)
    FROM public.petty_cash_ledger l
    WHERE l.account_id = a.id
      AND l.transaction_type = 'CREDIT'
      AND l.reference_type = 'DISBURSEMENT'
      AND NOT EXISTS (
        SELECT 1
        FROM public.petty_cash_disbursements d2
        WHERE d2.id = l.reference_id
          AND d2.status = 'CONFIRMED'
      )
  ), 0)
  -
  COALESCE((
    SELECT SUM(l.amount)
    FROM public.petty_cash_ledger l
    WHERE l.account_id = a.id
      AND l.transaction_type = 'ADJUSTMENT'
      AND l.reference_type = 'RECONCILIATION_ADJUSTMENT'
  ), 0)
  -
  COALESCE((
    SELECT SUM(e.amount)
    FROM public.petty_cash_expenses e
    WHERE e.account_id = a.id
      AND e.is_reversed = false
  ), 0)
)`;
export class PettyCashRepository {
    // In-memory synchronized store for offline and test environments
    accounts = new Map();
    categories = new Map();
    requests = new Map();
    disbursements = new Map();
    receipts = new Map();
    expenses = new Map();
    ledger = [];
    attachments = new Map();
    auditLogs = [];
    // Mutex lock for atomic balance calculations and concurrency
    lockPromise = Promise.resolve();
    constructor() {
        // Seed default categories
        DEFAULT_CATEGORIES.forEach(c => this.categories.set(c.id, { ...c }));
    }
    async acquireLock(work) {
        let release;
        const waitPromise = new Promise((resolve) => {
            release = resolve;
        });
        const currentLock = this.lockPromise;
        this.lockPromise = this.lockPromise.then(() => waitPromise);
        await currentLock;
        try {
            return await work();
        }
        finally {
            release();
        }
    }
    isDbUnavailableError(err) {
        const e = err;
        const code = String(e?.code || '');
        const msg = String(e?.message || '');
        if ([
            'ECONNREFUSED',
            'ENOTFOUND',
            'ECONNRESET',
            'ETIMEDOUT',
            'EAI_AGAIN',
            '57P01',
            '57P03',
            '3D000',
            '28P01',
            '28000',
            '42P01',
        ].includes(code)) {
            return true;
        }
        if (Array.isArray(e?.errors) &&
            e.errors.some((sub) => ['ECONNREFUSED', 'ENOTFOUND'].includes(String(sub?.code || '')))) {
            return true;
        }
        return (/ECONNREFUSED|ENOTFOUND|connection terminated|timeout expired|connect ECONN|role .* does not exist|database .* does not exist/i.test(msg) && !/violates/i.test(msg));
    }
    async resolveEmployeeUuid(client, rawId, rawCode) {
        const cleanId = String(rawId || '').trim();
        const cleanCode = String(rawCode || '').trim();
        if (!cleanId && !cleanCode)
            return null;
        const res = await client.query(`SELECT id FROM public.employees
       WHERE ($1 <> '' AND id::text = $1)
          OR ($2 <> '' AND LOWER(employee_id) = LOWER($2))
          OR ($1 <> '' AND LOWER(employee_id) = LOWER($1))
       LIMIT 1`, [cleanId, cleanCode]);
        return res.rows[0]?.id ? String(res.rows[0].id) : null;
    }
    isDisbursementCreditedInMemory(d) {
        if (d.status === 'CONFIRMED' || d.is_credited === true)
            return true;
        if (d.status !== 'DISBURSED')
            return false;
        return this.ledger.some((l) => l.reference_id === d.id &&
            l.transaction_type === 'CREDIT' &&
            l.reference_type === 'DISBURSEMENT');
    }
    enrichAccountFromMemory(acc, scope) {
        let totalCashReceived = new Decimal(0);
        let totalSpent = new Decimal(0);
        let pendingReceiptAmount = new Decimal(0);
        let pendingReceiptCount = 0;
        for (const d of this.disbursements.values()) {
            const inScope = scope === 'company' ? d.company_id === acc.company_id : d.account_id === acc.id;
            const credited = this.isDisbursementCreditedInMemory(d);
            if (inScope && credited) {
                totalCashReceived = totalCashReceived.plus(d.disbursed_amount || 0);
            }
            if (d.account_id === acc.id && d.status === 'DISBURSED' && !credited) {
                pendingReceiptAmount = pendingReceiptAmount.plus(d.disbursed_amount || 0);
                pendingReceiptCount += 1;
            }
        }
        for (const e of this.expenses.values()) {
            const inScope = scope === 'company' ? e.company_id === acc.company_id : e.account_id === acc.id;
            if (inScope && !e.is_reversed && e.status !== 'REVERSED') {
                totalSpent = totalSpent.plus(e.amount || 0);
            }
        }
        return {
            ...acc,
            total_cash_received: totalCashReceived.toDecimalPlaces(2).toNumber(),
            total_spent: totalSpent.toDecimalPlaces(2).toNumber(),
            pending_receipt_amount: pendingReceiptAmount.toDecimalPlaces(2).toNumber(),
            pending_receipt_count: pendingReceiptCount,
        };
    }
    // ============================================================
    // 1. CUSTODIAN ACCOUNT MANAGEMENT
    // ============================================================
    async getActiveAccount(companyId) {
        try {
            const res = await query(`SELECT 
           a.*,
           COALESCE((
             SELECT SUM(d.disbursed_amount)
             FROM public.petty_cash_disbursements d
             WHERE d.company_id = a.company_id
               AND ${CREDITED_DISBURSEMENT_CONDITION_SQL}
           ), 0) AS total_cash_received,
           COALESCE((
             SELECT SUM(e.amount)
             FROM public.petty_cash_expenses e
             WHERE e.company_id = a.company_id
               AND e.is_reversed = false
           ), 0) AS total_spent,
           COALESCE((
             SELECT SUM(d.disbursed_amount)
             FROM public.petty_cash_disbursements d
             WHERE d.account_id = a.id
               AND ${PENDING_RECEIPT_DISBURSEMENT_CONDITION_SQL}
           ), 0) AS pending_receipt_amount,
           COALESCE((
             SELECT COUNT(*)::int
             FROM public.petty_cash_disbursements d
             WHERE d.account_id = a.id
               AND ${PENDING_RECEIPT_DISBURSEMENT_CONDITION_SQL}
           ), 0) AS pending_receipt_count
         FROM public.petty_cash_accounts a 
         WHERE a.company_id = $1 AND a.status = 'ACTIVE' LIMIT 1`, [companyId || 'company-a']);
            if (res && res.rows && res.rows[0]) {
                const data = res.rows[0];
                const acc = {
                    id: data.id,
                    company_id: data.company_id,
                    custodian_id: data.custodian_id,
                    custodian_employee_id: data.custodian_employee_id,
                    custodian_name: data.custodian_name,
                    assigned_by_id: data.assigned_by_id,
                    assigned_by_name: data.assigned_by_name,
                    assignment_date: data.assignment_date instanceof Date ? data.assignment_date.toISOString().slice(0, 10) : String(data.assignment_date || ''),
                    status: data.status,
                    current_balance: Number(data.current_balance),
                    total_cash_received: Number(data.total_cash_received || 0),
                    total_spent: Number(data.total_spent || 0),
                    pending_receipt_amount: Number(data.pending_receipt_amount || 0),
                    pending_receipt_count: Number(data.pending_receipt_count || 0),
                    low_balance_threshold: Number(data.low_balance_threshold),
                    reconciliation_status: data.reconciliation_status || 'NONE',
                    reconciliation_notes: data.reconciliation_notes,
                    created_at: data.created_at ? new Date(data.created_at).toISOString() : new Date().toISOString(),
                    updated_at: data.updated_at ? new Date(data.updated_at).toISOString() : new Date().toISOString(),
                };
                this.accounts.set(acc.id, acc);
                return acc;
            }
        }
        catch (err) {
            console.warn('[PettyCashRepository] getActiveAccount direct DB fallback:', err);
        }
        if (isRealSupabaseConfigured()) {
            try {
                const supabase = getSupabaseAdmin();
                const { data, error } = await supabase
                    .from('petty_cash_accounts')
                    .select('*')
                    .eq('company_id', companyId || 'company-a')
                    .eq('status', 'ACTIVE')
                    .maybeSingle();
                if (!error && data) {
                    const acc = {
                        id: data.id,
                        company_id: data.company_id,
                        custodian_id: data.custodian_id,
                        custodian_employee_id: data.custodian_employee_id,
                        custodian_name: data.custodian_name,
                        assigned_by_id: data.assigned_by_id,
                        assigned_by_name: data.assigned_by_name,
                        assignment_date: data.assignment_date,
                        status: data.status,
                        current_balance: Number(data.current_balance),
                        low_balance_threshold: Number(data.low_balance_threshold),
                        reconciliation_status: data.reconciliation_status || 'NONE',
                        reconciliation_notes: data.reconciliation_notes,
                        created_at: data.created_at,
                        updated_at: data.updated_at,
                    };
                    this.accounts.set(acc.id, acc);
                    return acc;
                }
            }
            catch (err) {
                console.warn('[PettyCashRepository] getActiveAccount fallback to memory:', err);
            }
        }
        for (const acc of this.accounts.values()) {
            if (acc.company_id === (companyId || 'company-a') && acc.status === 'ACTIVE') {
                return this.enrichAccountFromMemory(acc, 'company');
            }
        }
        return null;
    }
    async getAccountById(accountId) {
        try {
            const res = await query(`SELECT 
           a.*,
           COALESCE((
             SELECT SUM(d.disbursed_amount)
             FROM public.petty_cash_disbursements d
             WHERE d.account_id = a.id
               AND ${CREDITED_DISBURSEMENT_CONDITION_SQL}
           ), 0) AS total_cash_received,
           COALESCE((
             SELECT SUM(e.amount)
             FROM public.petty_cash_expenses e
             WHERE e.account_id = a.id
               AND e.is_reversed = false
           ), 0) AS total_spent,
           COALESCE((
             SELECT SUM(d.disbursed_amount)
             FROM public.petty_cash_disbursements d
             WHERE d.account_id = a.id
               AND ${PENDING_RECEIPT_DISBURSEMENT_CONDITION_SQL}
           ), 0) AS pending_receipt_amount,
           COALESCE((
             SELECT COUNT(*)::int
             FROM public.petty_cash_disbursements d
             WHERE d.account_id = a.id
               AND ${PENDING_RECEIPT_DISBURSEMENT_CONDITION_SQL}
           ), 0) AS pending_receipt_count
         FROM public.petty_cash_accounts a 
         WHERE a.id = $1 LIMIT 1`, [accountId]);
            if (res && res.rows && res.rows[0]) {
                const data = res.rows[0];
                const mapped = {
                    id: data.id,
                    company_id: data.company_id,
                    custodian_id: data.custodian_id,
                    custodian_employee_id: data.custodian_employee_id,
                    custodian_name: data.custodian_name,
                    assigned_by_id: data.assigned_by_id,
                    assigned_by_name: data.assigned_by_name,
                    assignment_date: data.assignment_date instanceof Date ? data.assignment_date.toISOString().slice(0, 10) : String(data.assignment_date || ''),
                    status: data.status,
                    current_balance: Number(data.current_balance),
                    total_cash_received: Number(data.total_cash_received || 0),
                    total_spent: Number(data.total_spent || 0),
                    pending_receipt_amount: Number(data.pending_receipt_amount || 0),
                    pending_receipt_count: Number(data.pending_receipt_count || 0),
                    low_balance_threshold: Number(data.low_balance_threshold),
                    reconciliation_status: data.reconciliation_status || 'NONE',
                    reconciliation_notes: data.reconciliation_notes,
                    created_at: data.created_at ? new Date(data.created_at).toISOString() : new Date().toISOString(),
                    updated_at: data.updated_at ? new Date(data.updated_at).toISOString() : new Date().toISOString(),
                };
                this.accounts.set(mapped.id, mapped);
                return mapped;
            }
        }
        catch (err) {
            console.warn('[PettyCashRepository] getAccountById direct DB fallback:', err);
        }
        const acc = this.accounts.get(accountId);
        if (acc)
            return this.enrichAccountFromMemory(acc, 'account');
        if (isRealSupabaseConfigured()) {
            try {
                const supabase = getSupabaseAdmin();
                const { data, error } = await supabase
                    .from('petty_cash_accounts')
                    .select('*')
                    .eq('id', accountId)
                    .maybeSingle();
                if (!error && data) {
                    const mapped = {
                        id: data.id,
                        company_id: data.company_id,
                        custodian_id: data.custodian_id,
                        custodian_employee_id: data.custodian_employee_id,
                        custodian_name: data.custodian_name,
                        assigned_by_id: data.assigned_by_id,
                        assigned_by_name: data.assigned_by_name,
                        assignment_date: data.assignment_date,
                        status: data.status,
                        current_balance: Number(data.current_balance),
                        low_balance_threshold: Number(data.low_balance_threshold),
                        reconciliation_status: data.reconciliation_status || 'NONE',
                        reconciliation_notes: data.reconciliation_notes,
                        created_at: data.created_at,
                        updated_at: data.updated_at,
                    };
                    this.accounts.set(mapped.id, mapped);
                    return mapped;
                }
            }
            catch (err) {
                console.warn('[PettyCashRepository] getAccountById error:', err);
            }
        }
        return null;
    }
    async getAccountHistory(companyId) {
        const cid = companyId || 'company-a';
        try {
            const res = await query(`SELECT * FROM public.petty_cash_accounts WHERE company_id = $1 ORDER BY created_at DESC`, [cid]);
            if (res && res.rows) {
                return res.rows.map((data) => ({
                    id: data.id,
                    company_id: data.company_id,
                    custodian_id: data.custodian_id,
                    custodian_employee_id: data.custodian_employee_id,
                    custodian_name: data.custodian_name,
                    assigned_by_id: data.assigned_by_id,
                    assigned_by_name: data.assigned_by_name,
                    assignment_date: data.assignment_date instanceof Date
                        ? data.assignment_date.toISOString().slice(0, 10)
                        : String(data.assignment_date || ''),
                    status: data.status,
                    current_balance: Number(data.current_balance),
                    low_balance_threshold: Number(data.low_balance_threshold),
                    reconciliation_status: data.reconciliation_status || 'NONE',
                    reconciliation_notes: data.reconciliation_notes,
                    created_at: data.created_at ? new Date(data.created_at).toISOString() : new Date().toISOString(),
                    updated_at: data.updated_at ? new Date(data.updated_at).toISOString() : new Date().toISOString(),
                }));
            }
        }
        catch (err) {
            if (!this.isDbUnavailableError(err)) {
                console.warn('[PettyCashRepository] getAccountHistory DB error:', err);
            }
        }
        return Array.from(this.accounts.values())
            .filter((a) => a.company_id === cid)
            .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    }
    async assignCustodian(params) {
        return this.acquireLock(async () => {
            const { companyId, custodianId, custodianEmployeeId, custodianName, assignedById, assignedByEmployeeCode, assignedByName, assignmentDate = new Date().toISOString().split('T')[0], lowBalanceThreshold = 1000, } = params;
            // Check if an active account already exists
            const existing = await this.getActiveAccount(companyId);
            if (existing) {
                throw new Error(`Company already has an active Petty Cash Custodian (${existing.custodian_name} - ${existing.custodian_employee_id}). Please use the safe Custodian Reassignment workflow.`);
            }
            const id = crypto.randomUUID();
            const nowIso = new Date().toISOString();
            const account = {
                id,
                company_id: companyId || 'company-a',
                custodian_id: custodianId,
                custodian_employee_id: custodianEmployeeId,
                custodian_name: custodianName,
                assigned_by_id: assignedById,
                assigned_by_name: assignedByName,
                assignment_date: assignmentDate,
                status: 'ACTIVE',
                current_balance: 0.0,
                low_balance_threshold: lowBalanceThreshold,
                reconciliation_status: 'NONE',
                created_at: nowIso,
                updated_at: nowIso,
            };
            try {
                await withTransaction(async (client) => {
                    const resolvedCustodianId = (await this.resolveEmployeeUuid(client, custodianId, custodianEmployeeId)) || custodianId;
                    let resolvedAssignedById = (await this.resolveEmployeeUuid(client, assignedById, assignedByEmployeeCode)) || assignedById;
                    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resolvedAssignedById)) {
                        resolvedAssignedById = resolvedCustodianId;
                    }
                    await client.query(`INSERT INTO public.petty_cash_accounts (
              id, company_id, custodian_id, custodian_employee_id, custodian_name,
              assigned_by_id, assigned_by_name, assignment_date, status,
              current_balance, low_balance_threshold, reconciliation_status, created_at, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',0.00,$9,'NONE',NOW(),NOW())`, [
                        account.id,
                        account.company_id,
                        resolvedCustodianId,
                        account.custodian_employee_id,
                        account.custodian_name,
                        resolvedAssignedById,
                        account.assigned_by_name,
                        account.assignment_date,
                        account.low_balance_threshold,
                    ]);
                    account.custodian_id = resolvedCustodianId;
                    account.assigned_by_id = resolvedAssignedById;
                });
            }
            catch (err) {
                if (!this.isDbUnavailableError(err)) {
                    throw err;
                }
                console.warn('[PettyCashRepository] DB insert account fallback (offline/test mode):', err);
            }
            if (isRealSupabaseConfigured()) {
                try {
                    const supabase = getSupabaseAdmin();
                    await supabase.from('petty_cash_accounts').insert({
                        id: account.id,
                        company_id: account.company_id,
                        custodian_id: account.custodian_id,
                        custodian_employee_id: account.custodian_employee_id,
                        custodian_name: account.custodian_name,
                        assigned_by_id: account.assigned_by_id,
                        assigned_by_name: account.assigned_by_name,
                        assignment_date: account.assignment_date,
                        status: account.status,
                        current_balance: 0.0,
                        low_balance_threshold: account.low_balance_threshold,
                    });
                }
                catch (err) {
                    console.warn('[PettyCashRepository] Supabase insert account fallback:', err);
                }
            }
            this.accounts.set(account.id, account);
            return account;
        });
    }
    async reassignCustodian(params) {
        return this.acquireLock(async () => {
            const prevAccount = await this.getAccountById(params.previousAccountId);
            if (!prevAccount) {
                throw new Error('Previous petty cash account not found');
            }
            if (prevAccount.status !== 'ACTIVE') {
                throw new Error('Only an ACTIVE petty cash custodian account can be handed over.');
            }
            const currentLedgerBalance = new Decimal(prevAccount.current_balance).toDecimalPlaces(2);
            const physicalCash = new Decimal(params.physicalCashCounted).toDecimalPlaces(2);
            // Verify physical cash reconciliation
            const diff = physicalCash.minus(currentLedgerBalance);
            const isReconciled = diff.isZero();
            const reconciliationStatus = isReconciled
                ? 'RECONCILED'
                : 'DISCREPANCY';
            const reconciliationSummary = `Reconciliation: Expected ₹${currentLedgerBalance.toFixed(2)}, Counted ₹${physicalCash.toFixed(2)}. ${params.reconciliationNotes}. Reassigned by ${params.assignedByName}.`;
            const nowIso = new Date().toISOString();
            const todayDate = nowIso.split('T')[0];
            const newId = crypto.randomUUID();
            const initialBalance = params.transferRemainingBalance ? physicalCash.toNumber() : 0;
            const prevFinalBalance = params.transferRemainingBalance && initialBalance > 0 ? 0.0 : currentLedgerBalance.toNumber();
            const updatedPrev = {
                ...prevAccount,
                status: 'TRANSFERRED',
                current_balance: prevFinalBalance,
                reconciliation_status: reconciliationStatus,
                reconciliation_notes: reconciliationSummary,
                updated_at: nowIso,
            };
            const newAccount = {
                id: newId,
                company_id: prevAccount.company_id || params.companyId || 'company-a',
                custodian_id: params.newEmployeeId,
                custodian_employee_id: params.newEmployeeCode,
                custodian_name: params.newEmployeeName,
                assigned_by_id: params.assignedById,
                assigned_by_name: params.assignedByName,
                assignment_date: todayDate,
                status: 'ACTIVE',
                current_balance: initialBalance,
                total_cash_received: prevAccount.total_cash_received,
                total_spent: prevAccount.total_spent,
                low_balance_threshold: prevAccount.low_balance_threshold,
                reconciliation_status: 'NONE',
                reconciliation_notes: `Handover received from ${prevAccount.custodian_name} (${prevAccount.custodian_employee_id}). ${params.reconciliationNotes}`,
                created_at: nowIso,
                updated_at: nowIso,
            };
            const transferEntries = [];
            if (params.transferRemainingBalance && initialBalance > 0) {
                transferEntries.push({
                    id: crypto.randomUUID(),
                    company_id: updatedPrev.company_id,
                    account_id: updatedPrev.id,
                    transaction_type: 'ADJUSTMENT',
                    reference_type: 'RECONCILIATION_ADJUSTMENT',
                    reference_id: updatedPrev.id,
                    amount: initialBalance,
                    balance_before: currentLedgerBalance.toNumber(),
                    balance_after: 0.0,
                    description: `Balance transferred to new custodian ${params.newEmployeeName} (${params.newEmployeeCode})`,
                    idempotency_key: `HANDOVER-OUT-${updatedPrev.id}-${newId}`,
                    created_by_id: params.assignedById,
                    created_by_name: params.assignedByName,
                    created_at: nowIso,
                });
                transferEntries.push({
                    id: crypto.randomUUID(),
                    company_id: newAccount.company_id,
                    account_id: newAccount.id,
                    transaction_type: 'CREDIT',
                    reference_type: 'RECONCILIATION_ADJUSTMENT',
                    reference_id: newAccount.id,
                    amount: initialBalance,
                    balance_before: 0.0,
                    balance_after: initialBalance,
                    description: `Transferred balance received from previous custodian ${prevAccount.custodian_name} (${prevAccount.custodian_employee_id})`,
                    idempotency_key: `HANDOVER-IN-${newId}`,
                    created_by_id: params.assignedById,
                    created_by_name: params.assignedByName,
                    created_at: nowIso,
                });
            }
            try {
                await withTransaction(async (client) => {
                    const locked = await client.query(`SELECT * FROM public.petty_cash_accounts WHERE id = $1 FOR UPDATE`, [prevAccount.id]);
                    if (locked.rows.length === 0) {
                        throw new Error('Previous petty cash account not found');
                    }
                    const dbPrev = locked.rows[0];
                    if (dbPrev.status !== 'ACTIVE') {
                        throw new Error('Only an ACTIVE petty cash custodian account can be handed over.');
                    }
                    const resolvedNewCustodianId = await this.resolveEmployeeUuid(client, params.newEmployeeId, params.newEmployeeCode);
                    if (!resolvedNewCustodianId) {
                        throw new Error(`Selected new custodian (${params.newEmployeeName}) could not be matched to an employee record.`);
                    }
                    const resolvedAssignedById = (await this.resolveEmployeeUuid(client, params.assignedById, params.assignedByEmployeeCode)) ||
                        String(dbPrev.assigned_by_id);
                    // Step 1: Mark previous ACTIVE account as TRANSFERRED FIRST to satisfy unique active index
                    await client.query(`UPDATE public.petty_cash_accounts
             SET status = 'TRANSFERRED',
                 current_balance = $2,
                 reconciliation_status = $3,
                 reconciliation_notes = $4,
                 updated_at = NOW()
             WHERE id = $1`, [
                        prevAccount.id,
                        prevFinalBalance,
                        reconciliationStatus,
                        reconciliationSummary,
                    ]);
                    // Step 2: Insert new ACTIVE custodian account with reconciled transferred balance
                    await client.query(`INSERT INTO public.petty_cash_accounts (
              id, company_id, custodian_id, custodian_employee_id, custodian_name,
              assigned_by_id, assigned_by_name, assignment_date, status,
              current_balance, low_balance_threshold, reconciliation_status,
              reconciliation_notes, created_at, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',$9,$10,'NONE',$11,NOW(),NOW())`, [
                        newAccount.id,
                        newAccount.company_id,
                        resolvedNewCustodianId,
                        newAccount.custodian_employee_id,
                        newAccount.custodian_name,
                        resolvedAssignedById,
                        newAccount.assigned_by_name,
                        newAccount.assignment_date,
                        newAccount.current_balance,
                        newAccount.low_balance_threshold,
                        newAccount.reconciliation_notes || null,
                    ]);
                    newAccount.custodian_id = resolvedNewCustodianId;
                    newAccount.assigned_by_id = resolvedAssignedById;
                    // Step 3: Persist immutable reconciliation balance-transfer ledger entries
                    for (const entry of transferEntries) {
                        entry.created_by_id = resolvedAssignedById;
                        await client.query(`INSERT INTO public.petty_cash_ledger (
                id, company_id, account_id, transaction_type, reference_type,
                reference_id, amount, balance_before, balance_after, description,
                idempotency_key, created_by_id, created_by_name, created_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`, [
                            entry.id,
                            entry.company_id,
                            entry.account_id,
                            entry.transaction_type,
                            entry.reference_type,
                            entry.reference_id,
                            entry.amount,
                            entry.balance_before,
                            entry.balance_after,
                            entry.description,
                            entry.idempotency_key || null,
                            resolvedAssignedById,
                            entry.created_by_name,
                            entry.created_at,
                        ]);
                    }
                });
            }
            catch (err) {
                if (!this.isDbUnavailableError(err)) {
                    throw err;
                }
                console.warn('[PettyCashRepository] DB reassignCustodian fallback (offline/test mode):', err);
            }
            for (const entry of transferEntries) {
                this.ledger.unshift(entry);
            }
            this.accounts.set(updatedPrev.id, updatedPrev);
            this.accounts.set(newAccount.id, newAccount);
            return { previousAccount: updatedPrev, newAccount };
        });
    }
    async nextSequenceNumber(table, column, prefix, fallbackCount) {
        const year = new Date().getFullYear();
        const fullPrefix = `${prefix}-${year}-`;
        try {
            const res = await query(`SELECT COALESCE(
           MAX(CAST(NULLIF(regexp_replace(${column}, '^.*-', ''), '') AS INTEGER)),
           0
         ) AS max_num
         FROM public.${table}
         WHERE ${column} LIKE $1`, [`${fullPrefix}%`]);
            const maxNum = parseInt(String(res?.rows?.[0]?.max_num ?? '0'), 10);
            const nextNum = (Number.isFinite(maxNum) ? maxNum : 0) + 1;
            return `${fullPrefix}${String(nextNum).padStart(4, '0')}`;
        }
        catch {
            return `${fullPrefix}${String(fallbackCount + 1).padStart(4, '0')}`;
        }
    }
    // ============================================================
    // 2. PETTY CASH REQUESTS (Custodian & CEO)
    // ============================================================
    async createRequest(params) {
        const id = crypto.randomUUID();
        const requestNumber = await this.nextSequenceNumber('petty_cash_requests', 'request_number', 'PCR', this.requests.size);
        const activeAccount = await this.getAccountById(params.accountId);
        const resolvedEmployeeId = activeAccount?.custodian_id || params.employeeId;
        const request = {
            id,
            request_number: requestNumber,
            company_id: params.companyId || 'company-a',
            account_id: params.accountId,
            employee_id: resolvedEmployeeId,
            employee_name: params.employeeName,
            employee_code: params.employeeCode,
            requested_amount: new Decimal(params.requestedAmount).toDecimalPlaces(2).toNumber(),
            request_date: params.requestDate || new Date().toISOString().split('T')[0],
            purpose: params.purpose,
            status: 'PENDING_CEO_APPROVAL',
            supporting_document_url: params.supportingDocumentUrl,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
        };
        try {
            await query(`INSERT INTO public.petty_cash_requests (
          id, request_number, company_id, account_id, employee_id, employee_name,
          employee_code, requested_amount, request_date, purpose, status,
          supporting_document_url, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())`, [
                request.id, request.request_number, request.company_id, request.account_id,
                request.employee_id, request.employee_name, request.employee_code,
                request.requested_amount, request.request_date, request.purpose,
                request.status, request.supporting_document_url || null
            ]);
        }
        catch (dbErr) {
            if (!this.isDbUnavailableError(dbErr)) {
                throw dbErr;
            }
            console.warn('[PettyCashRepository] DB insert request fallback:', dbErr);
        }
        this.requests.set(id, request);
        return request;
    }
    async getRequests(companyId, filters) {
        try {
            const res = await query(`SELECT * FROM public.petty_cash_requests WHERE company_id = $1 ORDER BY created_at DESC`, [companyId || 'company-a']);
            if (res && res.rows) {
                for (const row of res.rows) {
                    const r = {
                        id: row.id,
                        request_number: row.request_number,
                        company_id: row.company_id,
                        account_id: row.account_id,
                        employee_id: row.employee_id,
                        employee_name: row.employee_name,
                        employee_code: row.employee_code,
                        custodian_name: row.employee_name,
                        custodian_employee_id: row.employee_code,
                        requested_amount: Number(row.requested_amount),
                        approved_amount: row.approved_amount ? Number(row.approved_amount) : undefined,
                        request_date: row.request_date instanceof Date ? row.request_date.toISOString().slice(0, 10) : String(row.request_date || ''),
                        purpose: row.purpose,
                        status: row.status,
                        ceo_id: row.ceo_id,
                        ceo_name: row.ceo_name,
                        ceo_action_at: row.ceo_action_at ? new Date(row.ceo_action_at).toISOString() : undefined,
                        ceo_remarks: row.ceo_remarks,
                        supporting_document_url: row.supporting_document_url,
                        created_at: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
                        updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
                    };
                    this.requests.set(r.id, r);
                }
            }
        }
        catch (dbErr) {
            console.warn('[PettyCashRepository] DB getRequests fallback:', dbErr);
        }
        const result = [];
        for (const req of this.requests.values()) {
            if (req.company_id === (companyId || 'company-a')) {
                if (filters?.status && req.status !== filters.status)
                    continue;
                if (filters?.employeeId && req.employee_id !== filters.employeeId)
                    continue;
                result.push(req);
            }
        }
        return result.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    }
    async getRequestById(id, companyId) {
        let req = this.requests.get(id);
        if (req) {
            if (companyId && req.company_id !== companyId)
                return null;
            return req;
        }
        try {
            const sql = companyId
                ? `SELECT * FROM public.petty_cash_requests WHERE id = $1 AND company_id = $2 LIMIT 1`
                : `SELECT * FROM public.petty_cash_requests WHERE id = $1 LIMIT 1`;
            const res = await query(sql, companyId ? [id, companyId] : [id]);
            if (res && res.rows && res.rows.length > 0) {
                const row = res.rows[0];
                const r = {
                    id: row.id,
                    request_number: row.request_number,
                    company_id: row.company_id,
                    account_id: row.account_id,
                    employee_id: row.employee_id,
                    employee_name: row.employee_name,
                    employee_code: row.employee_code,
                    custodian_name: row.employee_name,
                    custodian_employee_id: row.employee_code,
                    requested_amount: Number(row.requested_amount),
                    approved_amount: row.approved_amount ? Number(row.approved_amount) : undefined,
                    request_date: row.request_date instanceof Date ? row.request_date.toISOString().slice(0, 10) : String(row.request_date || ''),
                    purpose: row.purpose,
                    status: row.status,
                    ceo_id: row.ceo_id,
                    ceo_name: row.ceo_name,
                    ceo_action_at: row.ceo_action_at ? new Date(row.ceo_action_at).toISOString() : undefined,
                    ceo_remarks: row.ceo_remarks,
                    supporting_document_url: row.supporting_document_url,
                    created_at: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
                    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
                };
                this.requests.set(r.id, r);
                return r;
            }
        }
        catch (err) {
            console.warn('[PettyCashRepository] DB getRequestById fallback:', err);
        }
        return null;
    }
    async approveRequest(params) {
        const req = await this.getRequestById(params.requestId, params.companyId);
        if (!req)
            throw new Error('Petty cash request not found');
        if (req.status !== 'PENDING_CEO_APPROVAL') {
            throw new Error(`Cannot approve request in ${req.status} state`);
        }
        req.status = 'APPROVED_BY_CEO';
        req.approved_amount = new Decimal(params.approvedAmount).toDecimalPlaces(2).toNumber();
        req.ceo_id = params.ceoId;
        req.ceo_name = params.ceoName;
        req.ceo_remarks = params.remarks || '';
        req.ceo_action_at = new Date().toISOString();
        req.updated_at = new Date().toISOString();
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const ceoDbId = isUuid.test(req.ceo_id || '') ? req.ceo_id : null;
        try {
            await query(`UPDATE public.petty_cash_requests 
         SET status = 'APPROVED_BY_CEO', approved_amount = $1, ceo_id = $2, ceo_name = $3, 
             ceo_remarks = $4, ceo_action_at = NOW(), updated_at = NOW() 
         WHERE id = $5`, [req.approved_amount, ceoDbId, req.ceo_name, req.ceo_remarks, req.id]);
        }
        catch (dbErr) {
            console.warn('[PettyCashRepository] DB approveRequest fallback:', dbErr);
        }
        this.requests.set(req.id, req);
        return req;
    }
    async rejectRequest(params) {
        const req = await this.getRequestById(params.requestId, params.companyId);
        if (!req)
            throw new Error('Petty cash request not found');
        if (req.status !== 'PENDING_CEO_APPROVAL') {
            throw new Error(`Cannot reject request in ${req.status} state`);
        }
        req.status = 'REJECTED_BY_CEO';
        req.ceo_id = params.ceoId;
        req.ceo_name = params.ceoName;
        req.ceo_remarks = params.remarks || 'Rejected by CEO';
        req.ceo_action_at = new Date().toISOString();
        req.updated_at = new Date().toISOString();
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const ceoDbId = isUuid.test(req.ceo_id || '') ? req.ceo_id : null;
        try {
            await query(`UPDATE public.petty_cash_requests 
         SET status = 'REJECTED_BY_CEO', ceo_id = $1, ceo_name = $2, 
             ceo_remarks = $3, ceo_action_at = NOW(), updated_at = NOW() 
         WHERE id = $4`, [ceoDbId, req.ceo_name, req.ceo_remarks, req.id]);
        }
        catch (dbErr) {
            console.warn('[PettyCashRepository] DB rejectRequest fallback:', dbErr);
        }
        this.requests.set(req.id, req);
        return req;
    }
    // ============================================================
    // 3. ACCOUNTS DISBURSEMENTS
    // ============================================================
    async createDisbursement(params) {
        return this.acquireLock(async () => {
            const request = await this.getRequestById(params.requestId, params.companyId);
            if (!request)
                throw new Error('Petty cash request not found');
            if (request.status !== 'APPROVED_BY_CEO') {
                throw new Error('Only CEO-approved requests can be disbursed');
            }
            const approved = new Decimal(request.approved_amount || request.requested_amount);
            const disbursed = new Decimal(params.disbursedAmount);
            // Rule: Full approved amount must be disbursed; no silent partial disbursement
            if (!disbursed.equals(approved)) {
                throw new Error(`Disbursement amount (₹${disbursed.toFixed(2)}) must exactly match the full CEO-approved amount (₹${approved.toFixed(2)})`);
            }
            // Check for duplicate disbursement on same request (in-memory & DB)
            for (const d of this.disbursements.values()) {
                if (d.request_id === request.id) {
                    throw new Error('This request has already been disbursed');
                }
            }
            try {
                const existingDisb = await query(`SELECT id FROM public.petty_cash_disbursements WHERE request_id = $1 LIMIT 1`, [request.id]);
                if (existingDisb && existingDisb.rows && existingDisb.rows.length > 0) {
                    throw new Error('This request has already been disbursed');
                }
            }
            catch (dbErr) {
                if (!this.isDbUnavailableError(dbErr)) {
                    throw dbErr;
                }
            }
            const id = crypto.randomUUID();
            const disbursementNumber = await this.nextSequenceNumber('petty_cash_disbursements', 'disbursement_number', 'PCD', this.disbursements.size);
            const disbursement = {
                id,
                disbursement_number: disbursementNumber,
                company_id: request.company_id,
                request_id: request.id,
                account_id: request.account_id,
                disbursed_by_id: params.disbursedById,
                disbursed_by_name: params.disbursedByName,
                disbursed_amount: disbursed.toNumber(),
                payment_mode: params.paymentMode,
                payment_date: params.paymentDate,
                payment_reference: params.paymentReference,
                remarks: params.remarks,
                payment_proof_url: params.paymentProofUrl,
                status: 'DISBURSED',
                confirmed_at: null,
                is_credited: false,
                created_at: new Date().toISOString(),
            };
            // Accounts recording a disbursement is not proof that the custodian has
            // received the cash. Credit the wallet exactly once only after the
            // custodian confirms receipt below.
            request.status = 'DISBURSED_PENDING_RECEIPT';
            request.updated_at = new Date().toISOString();
            try {
                await query(`UPDATE public.petty_cash_requests 
           SET status = 'DISBURSED_PENDING_RECEIPT', updated_at = NOW() 
           WHERE id = $1`, [request.id]);
            }
            catch (dbErr) {
                console.warn('[PettyCashRepository] DB update request status fallback:', dbErr);
            }
            try {
                await query(`INSERT INTO public.petty_cash_disbursements (
            id, disbursement_number, company_id, request_id, account_id,
            disbursed_by_id, disbursed_by_name, disbursed_amount, payment_mode,
            payment_date, payment_reference, remarks, payment_proof_url, status, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'DISBURSED', NOW())`, [
                    disbursement.id, disbursement.disbursement_number, disbursement.company_id,
                    disbursement.request_id, disbursement.account_id, disbursement.disbursed_by_id,
                    disbursement.disbursed_by_name, disbursement.disbursed_amount, disbursement.payment_mode,
                    disbursement.payment_date, disbursement.payment_reference, disbursement.remarks,
                    disbursement.payment_proof_url
                ]);
            }
            catch (dbErr) {
                console.warn('[PettyCashRepository] DB insert disbursement fallback:', dbErr);
            }
            this.disbursements.set(id, disbursement);
            this.requests.set(request.id, request);
            return disbursement;
        });
    }
    async getDisbursements(companyId, filters) {
        try {
            const res = await query(`SELECT
           d.*,
           COALESCE(
             (
               SELECT MAX(r.confirmed_at)
               FROM public.petty_cash_receipts r
               WHERE r.disbursement_id = d.id AND r.status = 'CONFIRMED'
             ),
             (
               SELECT MAX(l.created_at)
               FROM public.petty_cash_ledger l
               WHERE l.reference_id = d.id
                 AND l.transaction_type = 'CREDIT'
                 AND l.reference_type = 'DISBURSEMENT'
             )
           ) AS confirmed_at,
           (${CREDITED_DISBURSEMENT_CONDITION_SQL}) AS is_credited
         FROM public.petty_cash_disbursements d
         WHERE d.company_id = $1
         ORDER BY d.created_at DESC`, [companyId || 'company-a']);
            if (res && res.rows) {
                for (const row of res.rows) {
                    const d = {
                        id: row.id,
                        disbursement_number: row.disbursement_number,
                        company_id: row.company_id,
                        request_id: row.request_id,
                        account_id: row.account_id,
                        disbursed_by_id: row.disbursed_by_id,
                        disbursed_by_name: row.disbursed_by_name,
                        disbursed_amount: Number(row.disbursed_amount),
                        payment_mode: row.payment_mode,
                        payment_date: row.payment_date instanceof Date ? row.payment_date.toISOString().slice(0, 10) : String(row.payment_date || ''),
                        payment_reference: row.payment_reference,
                        remarks: row.remarks,
                        payment_proof_url: row.payment_proof_url,
                        status: row.status,
                        confirmed_at: row.confirmed_at ? new Date(row.confirmed_at).toISOString() : null,
                        is_credited: Boolean(row.is_credited),
                        created_at: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
                    };
                    this.disbursements.set(d.id, d);
                }
            }
        }
        catch (dbErr) {
            console.warn('[PettyCashRepository] DB getDisbursements fallback:', dbErr);
        }
        const list = [];
        for (const d of this.disbursements.values()) {
            if (d.company_id === (companyId || 'company-a')) {
                if (filters?.status && d.status !== filters.status)
                    continue;
                const credited = this.isDisbursementCreditedInMemory(d);
                let confirmedAt = d.confirmed_at ?? null;
                if (!confirmedAt && credited) {
                    for (const r of this.receipts.values()) {
                        if (r.disbursement_id === d.id && r.status === 'CONFIRMED') {
                            confirmedAt = r.confirmed_at;
                            break;
                        }
                    }
                }
                list.push({
                    ...d,
                    is_credited: credited,
                    confirmed_at: confirmedAt,
                });
            }
        }
        return list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    }
    async getDisbursementById(id) {
        try {
            const result = await query(`SELECT
           d.*,
           COALESCE(
             (
               SELECT MAX(r.confirmed_at)
               FROM public.petty_cash_receipts r
               WHERE r.disbursement_id = d.id AND r.status = 'CONFIRMED'
             ),
             (
               SELECT MAX(l.created_at)
               FROM public.petty_cash_ledger l
               WHERE l.reference_id = d.id
                 AND l.transaction_type = 'CREDIT'
                 AND l.reference_type = 'DISBURSEMENT'
             )
           ) AS confirmed_at,
           (${CREDITED_DISBURSEMENT_CONDITION_SQL}) AS is_credited
         FROM public.petty_cash_disbursements d
         WHERE d.id = $1
         LIMIT 1`, [id]);
            const row = result.rows[0];
            if (row) {
                const disbursement = {
                    id: row.id,
                    disbursement_number: row.disbursement_number,
                    company_id: row.company_id,
                    request_id: row.request_id,
                    account_id: row.account_id,
                    disbursed_by_id: row.disbursed_by_id,
                    disbursed_by_name: row.disbursed_by_name,
                    disbursed_amount: Number(row.disbursed_amount),
                    payment_mode: row.payment_mode,
                    payment_date: row.payment_date instanceof Date
                        ? row.payment_date.toISOString().slice(0, 10)
                        : String(row.payment_date || ''),
                    payment_reference: row.payment_reference,
                    remarks: row.remarks,
                    payment_proof_url: row.payment_proof_url,
                    status: row.status,
                    confirmed_at: row.confirmed_at ? new Date(row.confirmed_at).toISOString() : null,
                    is_credited: Boolean(row.is_credited),
                    created_at: row.created_at
                        ? new Date(row.created_at).toISOString()
                        : new Date().toISOString(),
                };
                this.disbursements.set(disbursement.id, disbursement);
                return disbursement;
            }
        }
        catch (error) {
            console.warn('[PettyCashRepository] DB getDisbursementById fallback:', error);
        }
        const cached = this.disbursements.get(id);
        if (cached) {
            return {
                ...cached,
                is_credited: this.isDisbursementCreditedInMemory(cached),
            };
        }
        return null;
    }
    // ============================================================
    // 4. EMPLOYEE RECEIPT CONFIRMATION (Atomic Credit)
    // ============================================================
    async confirmReceipt(params) {
        return this.acquireLock(async () => {
            // Check idempotency (in-memory & DB)
            for (const r of this.receipts.values()) {
                if (r.idempotency_key === params.idempotencyKey) {
                    if (params.companyId && r.company_id !== params.companyId)
                        continue;
                    const acc = await this.getAccountById(r.account_id);
                    return { receipt: r, newBalance: acc ? acc.current_balance : 0 };
                }
            }
            try {
                const existingRec = await query(`SELECT * FROM public.petty_cash_receipts WHERE idempotency_key = $1 LIMIT 1`, [params.idempotencyKey]);
                if (existingRec && existingRec.rows && existingRec.rows[0]) {
                    const row = existingRec.rows[0];
                    if (!params.companyId || row.company_id === params.companyId) {
                        const receipt = {
                            id: row.id,
                            receipt_number: row.receipt_number,
                            company_id: row.company_id,
                            request_id: row.request_id,
                            disbursement_id: row.disbursement_id,
                            account_id: row.account_id,
                            custodian_id: row.custodian_id,
                            status: row.status,
                            amount_received: row.amount_received != null ? Number(row.amount_received) : undefined,
                            discrepancy_reason: row.discrepancy_reason,
                            idempotency_key: row.idempotency_key,
                            confirmed_at: row.confirmed_at ? new Date(row.confirmed_at).toISOString() : new Date().toISOString(),
                        };
                        this.receipts.set(receipt.id, receipt);
                        const acc = await this.getAccountById(receipt.account_id);
                        return { receipt, newBalance: acc ? acc.current_balance : 0 };
                    }
                }
            }
            catch (dbErr) {
                if (!this.isDbUnavailableError(dbErr)) {
                    throw dbErr;
                }
            }
            const disbursement = await this.getDisbursementById(params.disbursementId);
            if (!disbursement || (params.companyId && disbursement.company_id !== params.companyId)) {
                throw new Error('Disbursement record not found');
            }
            if (disbursement.status === 'CONFIRMED' || disbursement.is_credited) {
                throw new Error('Receipt has already been confirmed for this disbursement');
            }
            const request = await this.getRequestById(disbursement.request_id, params.companyId);
            if (!request)
                throw new Error('Associated request not found');
            if (request.status === 'COMPLETED') {
                throw new Error('Receipt has already been confirmed for this disbursement');
            }
            const account = await this.getAccountById(disbursement.account_id);
            if (!account)
                throw new Error('Petty cash account not found');
            // Verify the confirming employee is the assigned custodian
            const isCustodianConfirm = account.custodian_id === params.custodianId ||
                account.custodian_employee_id === params.custodianId ||
                (params.custodianCode && account.custodian_employee_id.toLowerCase() === params.custodianCode.toLowerCase());
            if (!isCustodianConfirm) {
                throw new Error('Unauthorized: Only the assigned Petty Cash Custodian can confirm or dispute cash receipt');
            }
            const receiptId = crypto.randomUUID();
            const receiptNumber = await this.nextSequenceNumber('petty_cash_receipts', 'receipt_number', 'PCRCP', this.receipts.size);
            if (params.action === 'DISPUTE') {
                // Discrepancy reported: Do not credit balance
                disbursement.status = 'DISPUTED';
                request.status = 'DISPUTED_RECEIPT';
                request.updated_at = new Date().toISOString();
                const receipt = {
                    id: receiptId,
                    receipt_number: receiptNumber,
                    company_id: account.company_id,
                    request_id: request.id,
                    disbursement_id: disbursement.id,
                    account_id: account.id,
                    custodian_id: params.custodianId,
                    status: 'DISPUTED',
                    amount_received: params.amountReceived,
                    discrepancy_reason: params.discrepancyReason,
                    idempotency_key: params.idempotencyKey,
                    confirmed_at: new Date().toISOString(),
                };
                try {
                    await withTransaction(async (client) => {
                        await client.query(`INSERT INTO public.petty_cash_receipts (
                id, receipt_number, company_id, request_id, disbursement_id,
                account_id, custodian_id, status, amount_received,
                discrepancy_reason, idempotency_key, confirmed_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,'DISPUTED',$8,$9,$10,$11)
              ON CONFLICT (idempotency_key) DO NOTHING`, [
                            receipt.id, receipt.receipt_number, receipt.company_id,
                            receipt.request_id, receipt.disbursement_id, receipt.account_id,
                            receipt.custodian_id, receipt.amount_received ?? null,
                            receipt.discrepancy_reason ?? null, receipt.idempotency_key,
                            receipt.confirmed_at,
                        ]);
                        await client.query(`UPDATE public.petty_cash_disbursements SET status = 'DISPUTED' WHERE id = $1`, [disbursement.id]);
                        await client.query(`UPDATE public.petty_cash_requests
               SET status = 'DISPUTED_RECEIPT', updated_at = NOW() WHERE id = $1`, [request.id]);
                    });
                }
                catch (error) {
                    console.warn('[PettyCashRepository] DB dispute receipt fallback:', error);
                }
                this.receipts.set(receiptId, receipt);
                this.disbursements.set(disbursement.id, disbursement);
                this.requests.set(request.id, request);
                return { receipt, newBalance: account.current_balance };
            }
            // CONFIRMED: Decimal safe atomic ledger credit
            const disbursedAmount = new Decimal(disbursement.disbursed_amount);
            const balanceBefore = new Decimal(account.current_balance);
            const balanceAfter = balanceBefore.plus(disbursedAmount);
            account.current_balance = balanceAfter.toNumber();
            account.updated_at = new Date().toISOString();
            disbursement.status = 'CONFIRMED';
            disbursement.is_credited = true;
            request.status = 'COMPLETED';
            request.updated_at = new Date().toISOString();
            const confirmedAtIso = new Date().toISOString();
            disbursement.confirmed_at = confirmedAtIso;
            const receipt = {
                id: receiptId,
                receipt_number: receiptNumber,
                company_id: account.company_id,
                request_id: request.id,
                disbursement_id: disbursement.id,
                account_id: account.id,
                custodian_id: account.custodian_id,
                status: 'CONFIRMED',
                amount_received: disbursedAmount.toNumber(),
                idempotency_key: params.idempotencyKey,
                confirmed_at: confirmedAtIso,
            };
            // Create immutable credit ledger entry
            const ledgerEntry = {
                id: crypto.randomUUID(),
                company_id: account.company_id,
                account_id: account.id,
                transaction_type: 'CREDIT',
                reference_type: 'RECEIPT_CONFIRMATION',
                reference_id: receiptId,
                amount: disbursedAmount.toNumber(),
                balance_before: balanceBefore.toNumber(),
                balance_after: balanceAfter.toNumber(),
                description: `Confirmed cash receipt from Accounts (${disbursement.payment_mode} - Ref: ${disbursement.payment_reference})`,
                idempotency_key: `LEDGER-CR-${params.idempotencyKey}`,
                created_by_id: account.custodian_id,
                created_by_name: params.custodianName,
                created_at: confirmedAtIso,
            };
            try {
                await withTransaction(async (client) => {
                    // Lock account row first so balance_before/balance_after are computed from fresh DB state
                    const lockedAccount = await client.query(`SELECT current_balance FROM public.petty_cash_accounts WHERE id = $1 FOR UPDATE`, [account.id]);
                    if (!lockedAccount.rows || lockedAccount.rows.length !== 1) {
                        throw new Error('Petty cash account disappeared during receipt confirmation');
                    }
                    const lockedDisb = await client.query(`SELECT status FROM public.petty_cash_disbursements WHERE id = $1 FOR UPDATE`, [disbursement.id]);
                    if (lockedDisb.rows && lockedDisb.rows.length === 1 && lockedDisb.rows[0].status === 'CONFIRMED') {
                        throw new Error('Receipt has already been confirmed for this disbursement');
                    }
                    const inserted = await client.query(`INSERT INTO public.petty_cash_receipts (
              id, receipt_number, company_id, request_id, disbursement_id,
              account_id, custodian_id, status, amount_received,
              idempotency_key, confirmed_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,'CONFIRMED',$8,$9,$10)
            ON CONFLICT (idempotency_key) DO NOTHING
            RETURNING id`, [
                        receipt.id, receipt.receipt_number, receipt.company_id,
                        receipt.request_id, receipt.disbursement_id, receipt.account_id,
                        receipt.custodian_id, receipt.amount_received,
                        receipt.idempotency_key, receipt.confirmed_at,
                    ]);
                    if (!inserted.rows || inserted.rows.length === 0)
                        return;
                    await client.query(`UPDATE public.petty_cash_disbursements SET status = 'CONFIRMED' WHERE id = $1`, [disbursement.id]);
                    await client.query(`UPDATE public.petty_cash_requests
             SET status = 'COMPLETED', updated_at = NOW() WHERE id = $1`, [request.id]);
                    // Recompute authoritative balance in DB (never double-credits and never includes unconfirmed disbursements)
                    const updatedAccount = await client.query(`UPDATE public.petty_cash_accounts a
             SET current_balance = ROUND(${AUTHORITATIVE_ACCOUNT_BALANCE_SQL}::numeric, 2),
                 updated_at = NOW()
             WHERE a.id = $1
             RETURNING current_balance`, [account.id]);
                    if (!updatedAccount.rows || updatedAccount.rows.length !== 1) {
                        throw new Error('Petty cash account disappeared during receipt confirmation');
                    }
                    const persistedBalance = new Decimal(updatedAccount.rows[0].current_balance).toDecimalPlaces(2);
                    const ledgerBalanceBefore = persistedBalance.minus(disbursedAmount).toDecimalPlaces(2);
                    account.current_balance = persistedBalance.toNumber();
                    ledgerEntry.balance_before = ledgerBalanceBefore.toNumber();
                    ledgerEntry.balance_after = persistedBalance.toNumber();
                    await client.query(`INSERT INTO public.petty_cash_ledger (
              id, company_id, account_id, transaction_type, reference_type,
              reference_id, amount, balance_before, balance_after, description,
              idempotency_key, created_by_id, created_by_name, created_at
            ) VALUES ($1,$2,$3,'CREDIT','RECEIPT_CONFIRMATION',$4,$5,$6,$7,$8,$9,$10,$11,$12)
            ON CONFLICT (idempotency_key) DO NOTHING`, [
                        ledgerEntry.id, ledgerEntry.company_id, ledgerEntry.account_id,
                        ledgerEntry.reference_id, ledgerEntry.amount,
                        ledgerEntry.balance_before, ledgerEntry.balance_after,
                        ledgerEntry.description, ledgerEntry.idempotency_key,
                        ledgerEntry.created_by_id, ledgerEntry.created_by_name,
                        ledgerEntry.created_at,
                    ]);
                });
            }
            catch (error) {
                if (!this.isDbUnavailableError(error)) {
                    throw error;
                }
                console.warn('[PettyCashRepository] DB confirm receipt fallback:', error);
            }
            this.receipts.set(receiptId, receipt);
            this.disbursements.set(disbursement.id, disbursement);
            this.requests.set(request.id, request);
            this.accounts.set(account.id, account);
            this.ledger.unshift(ledgerEntry);
            return { receipt, newBalance: account.current_balance };
        });
    }
    // ============================================================
    // 5. DAILY EXPENSES (Atomic Debit & No Negative Balance)
    // ============================================================
    async recordExpense(params) {
        return this.acquireLock(async () => {
            // Idempotency check
            if (params.idempotencyKey) {
                for (const e of this.expenses.values()) {
                    if (e.id === params.idempotencyKey) {
                        const acc = await this.getAccountById(e.account_id);
                        return { expense: e, newBalance: acc ? acc.current_balance : 0 };
                    }
                }
            }
            const account = await this.getAccountById(params.accountId);
            if (!account)
                throw new Error('Petty cash account not found');
            if (account.status !== 'ACTIVE') {
                throw new Error(`Cannot record expense: Account is ${account.status}`);
            }
            const isCustodianExpense = account.custodian_id === params.custodianId ||
                account.custodian_employee_id === params.custodianId ||
                (params.custodianEmployeeCode && account.custodian_employee_id.toLowerCase() === params.custodianEmployeeCode.toLowerCase());
            if (!isCustodianExpense) {
                throw new Error('Unauthorized: Only the assigned Petty Cash Custodian can record expenses');
            }
            const expenseAmount = new Decimal(params.amount).toDecimalPlaces(2);
            if (expenseAmount.lte(0)) {
                throw new Error('Expense amount must be strictly greater than zero');
            }
            const currentBalance = new Decimal(account.current_balance);
            if (currentBalance.lt(expenseAmount)) {
                throw new Error(`Insufficient petty cash balance! Available: ₹${currentBalance.toFixed(2)}, Requested: ₹${expenseAmount.toFixed(2)}. Expense rejected.`);
            }
            const balanceAfter = currentBalance.minus(expenseAmount);
            account.current_balance = balanceAfter.toNumber();
            account.updated_at = new Date().toISOString();
            const expenseNumber = await this.nextSequenceNumber('petty_cash_expenses', 'expense_number', 'PCX', this.expenses.size);
            const isUuid = (str) => Boolean(str && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str));
            const expenseId = (params.idempotencyKey && isUuid(params.idempotencyKey)) ? params.idempotencyKey : crypto.randomUUID();
            let finalCatId = params.categoryId;
            if (!isUuid(finalCatId)) {
                try {
                    const catRes = await query(`SELECT id FROM public.petty_cash_categories WHERE company_id = $1 AND name ILIKE $2 LIMIT 1`, [account.company_id, params.categoryName || 'Other']);
                    if (catRes && catRes.rows && catRes.rows[0]) {
                        finalCatId = catRes.rows[0].id;
                    }
                    else {
                        const firstCatRes = await query(`SELECT id FROM public.petty_cash_categories WHERE company_id = $1 LIMIT 1`, [account.company_id]);
                        if (firstCatRes && firstCatRes.rows && firstCatRes.rows[0]) {
                            finalCatId = firstCatRes.rows[0].id;
                        }
                    }
                }
                catch (catErr) {
                    console.warn('[PettyCashRepository] category resolution error:', catErr);
                }
            }
            const expense = {
                id: expenseId,
                expense_number: expenseNumber,
                company_id: account.company_id,
                account_id: account.id,
                custodian_id: account.custodian_id,
                custodian_name: params.custodianName,
                category_id: finalCatId,
                category_name: params.categoryName,
                amount: expenseAmount.toNumber(),
                expense_date: params.expenseDate,
                reason: params.reason,
                payment_mode: params.paymentMode || 'Cash',
                bill_attachment_url: params.billAttachmentUrl,
                status: 'RECORDED',
                is_reversed: false,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            };
            // Create immutable debit ledger entry
            const ledgerEntry = {
                id: crypto.randomUUID(),
                company_id: account.company_id,
                account_id: account.id,
                transaction_type: 'DEBIT',
                reference_type: 'EXPENSE_RECORD',
                reference_id: expenseId,
                amount: expenseAmount.toNumber(),
                balance_before: currentBalance.toNumber(),
                balance_after: balanceAfter.toNumber(),
                description: `Daily expense: ${params.categoryName} - ${params.reason}`,
                idempotency_key: params.idempotencyKey ? `LEDGER-DR-${params.idempotencyKey}` : `LEDGER-DR-${expenseId}`,
                created_by_id: account.custodian_id,
                created_by_name: params.custodianName,
                created_at: new Date().toISOString(),
            };
            this.expenses.set(expenseId, expense);
            this.accounts.set(account.id, account);
            this.ledger.unshift(ledgerEntry);
            // Persist expense to DB
            try {
                await query(`INSERT INTO public.petty_cash_expenses (
            id, expense_number, company_id, account_id, custodian_id, custodian_name,
            category_id, category_name, amount, expense_date, reason, payment_mode,
            bill_attachment_url, status, is_reversed, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW(), NOW())
          ON CONFLICT (id) DO UPDATE SET updated_at = NOW()`, [
                    expense.id,
                    expense.expense_number,
                    expense.company_id,
                    expense.account_id,
                    account.custodian_id,
                    expense.custodian_name,
                    finalCatId,
                    expense.category_name,
                    expense.amount,
                    expense.expense_date,
                    expense.reason,
                    expense.payment_mode,
                    expense.bill_attachment_url || null,
                    expense.status,
                    expense.is_reversed,
                ]);
            }
            catch (dbErr) {
                console.warn('[PettyCashRepository] DB insert expense fallback:', dbErr);
            }
            // Persist debit ledger entry to DB
            try {
                await query(`INSERT INTO public.petty_cash_ledger (
            id, company_id, account_id, transaction_type, reference_type,
            reference_id, amount, balance_before, balance_after,
            description, idempotency_key, created_by_id, created_by_name, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
          ON CONFLICT (idempotency_key) DO NOTHING`, [
                    ledgerEntry.id,
                    ledgerEntry.company_id,
                    ledgerEntry.account_id,
                    ledgerEntry.transaction_type,
                    ledgerEntry.reference_type,
                    expenseId,
                    ledgerEntry.amount,
                    ledgerEntry.balance_before,
                    ledgerEntry.balance_after,
                    ledgerEntry.description,
                    ledgerEntry.idempotency_key,
                    account.custodian_id,
                    ledgerEntry.created_by_name,
                ]);
            }
            catch (dbErr) {
                console.warn('[PettyCashRepository] DB insert ledger debit fallback:', dbErr);
            }
            // Recalculate true balance in DB (opening handover + CONFIRMED/credited disbursements - active expenses).
            // Strictly excludes unconfirmed DISBURSED rows awaiting custodian receipt confirmation.
            try {
                const balRes = await query(`UPDATE public.petty_cash_accounts a
           SET current_balance = ROUND(${AUTHORITATIVE_ACCOUNT_BALANCE_SQL}::numeric, 2),
               updated_at = NOW()
           WHERE a.id = $1
           RETURNING current_balance`, [account.id]);
                if (balRes && balRes.rows && balRes.rows[0]) {
                    account.current_balance = Number(balRes.rows[0].current_balance);
                    this.accounts.set(account.id, account);
                }
            }
            catch (dbErr) {
                if (!this.isDbUnavailableError(dbErr)) {
                    throw dbErr;
                }
                console.warn('[PettyCashRepository] DB update account balance fallback:', dbErr);
            }
            return { expense, newBalance: account.current_balance };
        });
    }
    async getExpenses(companyId, filters) {
        try {
            let q = `SELECT * FROM public.petty_cash_expenses WHERE company_id = $1`;
            const params = [companyId || 'company-a'];
            let paramIdx = 2;
            if (filters?.accountId) {
                q += ` AND account_id = $${paramIdx++}`;
                params.push(filters.accountId);
            }
            if (filters?.categoryId) {
                q += ` AND category_id = $${paramIdx++}`;
                params.push(filters.categoryId);
            }
            if (filters?.status) {
                q += ` AND status = $${paramIdx++}`;
                params.push(filters.status);
            }
            if (filters?.startDate) {
                q += ` AND expense_date >= $${paramIdx++}`;
                params.push(filters.startDate);
            }
            if (filters?.endDate) {
                q += ` AND expense_date <= $${paramIdx++}`;
                params.push(filters.endDate);
            }
            q += ` ORDER BY expense_date DESC, created_at DESC`;
            const res = await query(q, params);
            if (res && res.rows && res.rows.length > 0) {
                const rows = res.rows.map((row) => {
                    const exp = {
                        id: row.id,
                        expense_number: row.expense_number,
                        company_id: row.company_id,
                        account_id: row.account_id,
                        custodian_id: row.custodian_id,
                        custodian_name: row.custodian_name,
                        category_id: row.category_id,
                        category_name: row.category_name,
                        amount: Number(row.amount),
                        expense_date: row.expense_date instanceof Date ? row.expense_date.toISOString().slice(0, 10) : String(row.expense_date || ''),
                        reason: row.reason,
                        payment_mode: row.payment_mode,
                        bill_attachment_url: row.bill_attachment_url,
                        status: row.status,
                        flag_reason: row.flag_reason,
                        flagged_by_id: row.flagged_by_id,
                        flagged_by_name: row.flagged_by_name,
                        flagged_at: row.flagged_at ? new Date(row.flagged_at).toISOString() : undefined,
                        is_reversed: Boolean(row.is_reversed),
                        reversed_at: row.reversed_at ? new Date(row.reversed_at).toISOString() : undefined,
                        reversed_by_id: row.reversed_by_id,
                        reversed_by_name: row.reversed_by_name,
                        reversal_reason: row.reversal_reason,
                        created_at: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
                        updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
                    };
                    this.expenses.set(exp.id, exp);
                    return exp;
                });
                return rows;
            }
        }
        catch (err) {
            console.warn('[PettyCashRepository] getExpenses DB query fallback:', err);
        }
        const list = [];
        for (const exp of this.expenses.values()) {
            if (exp.company_id === (companyId || 'company-a')) {
                if (filters?.accountId && exp.account_id !== filters.accountId)
                    continue;
                if (filters?.categoryId && exp.category_id !== filters.categoryId)
                    continue;
                if (filters?.status && exp.status !== filters.status)
                    continue;
                if (filters?.startDate && exp.expense_date < filters.startDate)
                    continue;
                if (filters?.endDate && exp.expense_date > filters.endDate)
                    continue;
                list.push(exp);
            }
        }
        return list.sort((a, b) => new Date(b.expense_date).getTime() - new Date(a.expense_date).getTime());
    }
    async getExpenseById(id, companyId) {
        const mem = this.expenses.get(id);
        if (mem) {
            if (companyId && mem.company_id !== companyId)
                return null;
            return mem;
        }
        try {
            const sql = companyId
                ? `SELECT * FROM public.petty_cash_expenses WHERE id = $1 AND company_id = $2 LIMIT 1`
                : `SELECT * FROM public.petty_cash_expenses WHERE id = $1 LIMIT 1`;
            const res = await query(sql, companyId ? [id, companyId] : [id]);
            if (res && res.rows && res.rows[0]) {
                const row = res.rows[0];
                const exp = {
                    id: row.id,
                    expense_number: row.expense_number,
                    company_id: row.company_id,
                    account_id: row.account_id,
                    custodian_id: row.custodian_id,
                    custodian_name: row.custodian_name,
                    category_id: row.category_id,
                    category_name: row.category_name,
                    amount: Number(row.amount),
                    expense_date: row.expense_date instanceof Date ? row.expense_date.toISOString().slice(0, 10) : String(row.expense_date || ''),
                    reason: row.reason,
                    payment_mode: row.payment_mode,
                    bill_attachment_url: row.bill_attachment_url,
                    status: row.status,
                    flag_reason: row.flag_reason,
                    flagged_by_id: row.flagged_by_id,
                    flagged_by_name: row.flagged_by_name,
                    flagged_at: row.flagged_at ? new Date(row.flagged_at).toISOString() : undefined,
                    is_reversed: Boolean(row.is_reversed),
                    reversed_at: row.reversed_at ? new Date(row.reversed_at).toISOString() : undefined,
                    reversed_by_id: row.reversed_by_id,
                    reversed_by_name: row.reversed_by_name,
                    reversal_reason: row.reversal_reason,
                    created_at: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
                    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
                };
                this.expenses.set(exp.id, exp);
                return exp;
            }
        }
        catch (err) {
            console.warn('[PettyCashRepository] getExpenseById DB query fallback:', err);
        }
        return null;
    }
    async reverseExpense(params) {
        return this.acquireLock(async () => {
            const expense = await this.getExpenseById(params.expenseId, params.companyId);
            if (!expense)
                throw new Error('Expense record not found');
            if (expense.is_reversed) {
                throw new Error('Expense has already been reversed');
            }
            const account = await this.getAccountById(expense.account_id);
            if (!account)
                throw new Error('Associated petty cash account not found');
            const reversalAmount = new Decimal(expense.amount);
            const balanceBefore = new Decimal(account.current_balance);
            const balanceAfter = balanceBefore.plus(reversalAmount);
            account.current_balance = balanceAfter.toNumber();
            account.updated_at = new Date().toISOString();
            expense.is_reversed = true;
            expense.status = 'REVERSED';
            expense.reversed_at = new Date().toISOString();
            expense.reversed_by_id = params.reversedById;
            expense.reversed_by_name = params.reversedByName;
            expense.reversal_reason = params.reversalReason;
            expense.updated_at = new Date().toISOString();
            // Create immutable reversal ledger entry
            const ledgerEntry = {
                id: crypto.randomUUID(),
                company_id: account.company_id,
                account_id: account.id,
                transaction_type: 'REVERSAL',
                reference_type: 'EXPENSE_REVERSAL',
                reference_id: expense.id,
                amount: reversalAmount.toNumber(),
                balance_before: balanceBefore.toNumber(),
                balance_after: balanceAfter.toNumber(),
                description: `Reversal of expense ${expense.expense_number} (${expense.category_name}): ${params.reversalReason}`,
                created_by_id: account.custodian_id,
                created_by_name: params.reversedByName,
                created_at: new Date().toISOString(),
            };
            this.expenses.set(expense.id, expense);
            this.accounts.set(account.id, account);
            this.ledger.unshift(ledgerEntry);
            // Persist to PostgreSQL: mark expense reversed first, then recompute authoritative wallet balance
            try {
                const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
                const revUuid = isUuid(params.reversedById) ? params.reversedById : (isUuid(account.custodian_id) ? account.custodian_id : null);
                await query(`UPDATE public.petty_cash_expenses 
           SET is_reversed = true, status = 'REVERSED', reversed_at = NOW(), 
               reversed_by_id = $1, reversed_by_name = $2, reversal_reason = $3, updated_at = NOW() 
           WHERE id = $4`, [revUuid, params.reversedByName, params.reversalReason, expense.id]);
            }
            catch (dbErr) {
                console.warn('[PettyCashRepository] DB update reversed expense fallback:', dbErr);
            }
            try {
                const balRes = await query(`UPDATE public.petty_cash_accounts a
           SET current_balance = ROUND(${AUTHORITATIVE_ACCOUNT_BALANCE_SQL}::numeric, 2),
               updated_at = NOW()
           WHERE a.id = $1
           RETURNING current_balance`, [account.id]);
                if (balRes && balRes.rows && balRes.rows[0]) {
                    account.current_balance = Number(balRes.rows[0].current_balance);
                    ledgerEntry.balance_after = account.current_balance;
                    ledgerEntry.balance_before = new Decimal(account.current_balance).minus(reversalAmount).toDecimalPlaces(2).toNumber();
                    this.accounts.set(account.id, account);
                }
            }
            catch (dbErr) {
                console.warn('[PettyCashRepository] DB reverse balance fallback:', dbErr);
            }
            try {
                await query(`INSERT INTO public.petty_cash_ledger (
            id, company_id, account_id, transaction_type, reference_type,
            reference_id, amount, balance_before, balance_after,
            description, idempotency_key, created_by_id, created_by_name, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
          ON CONFLICT DO NOTHING`, [
                    ledgerEntry.id,
                    ledgerEntry.company_id,
                    ledgerEntry.account_id,
                    ledgerEntry.transaction_type,
                    ledgerEntry.reference_type,
                    ledgerEntry.reference_id,
                    ledgerEntry.amount,
                    ledgerEntry.balance_before,
                    ledgerEntry.balance_after,
                    ledgerEntry.description,
                    `LEDGER-REV-${expense.id}`,
                    account.custodian_id,
                    params.reversedByName,
                ]);
            }
            catch (dbErr) {
                console.warn('[PettyCashRepository] DB insert reversal ledger fallback:', dbErr);
            }
            return { expense, newBalance: account.current_balance };
        });
    }
    async flagExpense(params) {
        const expense = await this.getExpenseById(params.expenseId, params.companyId);
        if (!expense)
            throw new Error('Expense record not found');
        expense.status = 'FLAGGED';
        expense.flag_reason = params.flagReason;
        expense.flagged_by_id = params.flaggedById;
        expense.flagged_by_name = params.flaggedByName;
        expense.flagged_at = new Date().toISOString();
        expense.updated_at = new Date().toISOString();
        this.expenses.set(expense.id, expense);
        try {
            await query(`UPDATE public.petty_cash_expenses 
         SET status = 'FLAGGED', flag_reason = $1, flagged_by_id = $2, 
             flagged_by_name = $3, flagged_at = NOW(), updated_at = NOW() 
         WHERE id = $4`, [params.flagReason, params.flaggedById, params.flaggedByName, expense.id]);
        }
        catch (dbErr) {
            console.warn('[PettyCashRepository] DB flag expense fallback:', dbErr);
        }
        return expense;
    }
    async resubmitExpense(params) {
        return this.acquireLock(async () => {
            const expense = await this.getExpenseById(params.expenseId);
            if (!expense)
                throw new Error('Expense record not found');
            if (!expense.is_reversed && expense.status !== 'REVERSED') {
                throw new Error('Only reversed petty cash expenses can be resubmitted.');
            }
            const account = await this.getAccountById(expense.account_id);
            if (!account)
                throw new Error('Associated petty cash account not found');
            const expenseAmount = new Decimal(expense.amount);
            const balanceBefore = new Decimal(account.current_balance);
            if (balanceBefore.lessThan(expenseAmount)) {
                throw new Error(`Insufficient available balance (₹${balanceBefore.toFixed(2)}) to resubmit expense of ₹${expenseAmount.toFixed(2)}`);
            }
            const balanceAfter = balanceBefore.minus(expenseAmount);
            account.current_balance = balanceAfter.toNumber();
            account.updated_at = new Date().toISOString();
            const oldReason = expense.reason;
            expense.reason = params.reason;
            expense.is_reversed = false;
            expense.status = 'RECORDED';
            if (params.billAttachmentUrl) {
                expense.bill_attachment_url = params.billAttachmentUrl;
            }
            if (params.paymentMode) {
                expense.payment_mode = params.paymentMode;
            }
            expense.updated_at = new Date().toISOString();
            // Create ledger debit entry
            const ledgerEntry = {
                id: crypto.randomUUID(),
                company_id: account.company_id,
                account_id: account.id,
                transaction_type: 'DEBIT',
                reference_type: 'EXPENSE_RECORD',
                reference_id: expense.id,
                amount: expenseAmount.toNumber(),
                balance_before: balanceBefore.toNumber(),
                balance_after: balanceAfter.toNumber(),
                description: `Expense ${expense.expense_number} resubmitted with updated reason (${expense.category_name}): ${params.reason}`,
                created_by_id: params.resubmittedById,
                created_by_name: params.resubmittedByName,
                created_at: new Date().toISOString(),
            };
            this.expenses.set(expense.id, expense);
            this.accounts.set(account.id, account);
            this.ledger.unshift(ledgerEntry);
            // Persist to PostgreSQL: re-activate expense first, then recompute authoritative wallet balance
            try {
                await query(`UPDATE public.petty_cash_expenses 
           SET is_reversed = false, status = 'RECORDED', reason = $1, 
               bill_attachment_url = COALESCE($2, bill_attachment_url),
               payment_mode = COALESCE($3, payment_mode),
               updated_at = NOW() 
           WHERE id = $4`, [params.reason, params.billAttachmentUrl || null, params.paymentMode || null, expense.id]);
            }
            catch (dbErr) {
                console.warn('[PettyCashRepository] DB expense update on resubmit fallback:', dbErr);
            }
            try {
                const balRes = await query(`UPDATE public.petty_cash_accounts a
           SET current_balance = ROUND(${AUTHORITATIVE_ACCOUNT_BALANCE_SQL}::numeric, 2),
               updated_at = NOW()
           WHERE a.id = $1
           RETURNING current_balance`, [account.id]);
                if (balRes && balRes.rows && balRes.rows[0]) {
                    account.current_balance = Number(balRes.rows[0].current_balance);
                    ledgerEntry.balance_after = account.current_balance;
                    ledgerEntry.balance_before = new Decimal(account.current_balance).plus(expenseAmount).toDecimalPlaces(2).toNumber();
                    this.accounts.set(account.id, account);
                }
            }
            catch (dbErr) {
                console.warn('[PettyCashRepository] DB balance update on resubmit fallback:', dbErr);
            }
            try {
                await query(`INSERT INTO public.petty_cash_ledger (
            id, company_id, account_id, transaction_type, reference_type,
            reference_id, amount, balance_before, balance_after,
            description, idempotency_key, created_by_id, created_by_name, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
          ON CONFLICT DO NOTHING`, [
                    ledgerEntry.id,
                    ledgerEntry.company_id,
                    ledgerEntry.account_id,
                    ledgerEntry.transaction_type,
                    ledgerEntry.reference_type,
                    ledgerEntry.reference_id,
                    ledgerEntry.amount,
                    ledgerEntry.balance_before,
                    ledgerEntry.balance_after,
                    ledgerEntry.description,
                    null,
                    ledgerEntry.created_by_id,
                    ledgerEntry.created_by_name,
                ]);
            }
            catch (dbErr) {
                console.warn('[PettyCashRepository] DB ledger insert on resubmit fallback:', dbErr);
            }
            return { expense, newBalance: account.current_balance, oldReason };
        });
    }
    // ============================================================
    // 6. LEDGER TRANSACTIONS & AUDIT TRAIL
    // ============================================================
    async getLedger(companyId, accountId, limit = 100) {
        try {
            const res = await query(`SELECT * FROM public.petty_cash_ledger WHERE company_id = $1 ORDER BY created_at DESC LIMIT $2`, [companyId || 'company-a', limit]);
            if (res && res.rows && res.rows.length > 0) {
                return res.rows.map(row => ({
                    id: row.id,
                    company_id: row.company_id,
                    account_id: row.account_id,
                    transaction_type: row.transaction_type,
                    reference_type: row.reference_type,
                    reference_id: row.reference_id,
                    amount: Number(row.amount),
                    balance_before: Number(row.balance_before),
                    balance_after: Number(row.balance_after),
                    description: row.description,
                    idempotency_key: row.idempotency_key,
                    created_by_id: row.created_by_id,
                    created_by_name: row.created_by_name,
                    created_at: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
                }));
            }
        }
        catch (dbErr) {
            console.warn('[PettyCashRepository] DB getLedger fallback:', dbErr);
        }
        let list = this.ledger.filter(l => l.company_id === (companyId || 'company-a'));
        if (accountId) {
            list = list.filter(l => l.account_id === accountId);
        }
        return list.slice(0, limit);
    }
    async createAuditLog(params) {
        const log = {
            id: crypto.randomUUID(),
            company_id: params.companyId || 'company-a',
            account_id: params.accountId,
            action: params.action,
            performed_by_id: params.performedById,
            performed_by_name: params.performedByName,
            performed_by_role: params.performedByRole,
            entity_type: params.entityType,
            entity_id: params.entityId,
            details: params.details,
            ip_address: params.ipAddress,
            created_at: new Date().toISOString(),
        };
        try {
            await query(`INSERT INTO public.petty_cash_audit_logs (
          id, company_id, account_id, action, performed_by_id,
          performed_by_name, performed_by_role, entity_type, entity_id,
          details, ip_address, created_at
        )
        SELECT $1, $2, $3, $4, emp.id, $6, $7, $8, $9, $10::jsonb, $11, NOW()
        FROM public.employees emp
        WHERE emp.id::text = $5
        LIMIT 1`, [
                log.id,
                log.company_id,
                log.account_id || null,
                log.action,
                log.performed_by_id,
                log.performed_by_name,
                log.performed_by_role,
                log.entity_type,
                log.entity_id,
                JSON.stringify(log.details || {}),
                log.ip_address || null,
            ]);
        }
        catch {
            // Best-effort DB audit persistence; never block operation in offline/test mode
        }
        this.auditLogs.unshift(log);
        return log;
    }
    async getAuditLogs(companyId, limit = 50) {
        return this.auditLogs.filter(l => l.company_id === (companyId || 'company-a')).slice(0, limit);
    }
    // ============================================================
    // 7. CATEGORIES
    // ============================================================
    sortCategories(list) {
        const rank = (name) => {
            const idx = STANDARD_CATEGORY_ORDER.findIndex((std) => std.toLowerCase() === name.trim().toLowerCase());
            return idx >= 0 ? idx : STANDARD_CATEGORY_ORDER.length;
        };
        return [...list].sort((a, b) => {
            const ra = rank(a.name);
            const rb = rank(b.name);
            if (ra !== rb)
                return ra - rb;
            return a.name.localeCompare(b.name);
        });
    }
    async getCategories(companyId) {
        try {
            const res = await query(`SELECT id, company_id, name, description, is_active, created_at, updated_at 
         FROM public.petty_cash_categories 
         WHERE company_id = $1 AND is_active = true 
         ORDER BY name ASC`, [companyId || 'company-a']);
            if (res && res.rows && res.rows.length > 0) {
                return this.sortCategories(res.rows.map(r => ({
                    id: r.id,
                    company_id: r.company_id,
                    name: r.name,
                    category_name: r.name,
                    description: r.description,
                    is_active: r.is_active,
                    created_at: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
                    updated_at: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
                })));
            }
        }
        catch (err) {
            console.warn('[PettyCashRepository] DB getCategories fallback:', err);
        }
        const list = [];
        for (const c of this.categories.values()) {
            if (c.company_id === (companyId || 'company-a') && c.is_active) {
                list.push({ ...c, category_name: c.name });
            }
        }
        return this.sortCategories(list);
    }
    async createCategory(companyId, name, description) {
        const trimmedName = name.trim();
        try {
            const res = await query(`INSERT INTO public.petty_cash_categories (company_id, name, description, is_active)
         VALUES ($1, $2, $3, true)
         ON CONFLICT (company_id, name) DO UPDATE SET is_active = true, updated_at = NOW()
         RETURNING id, company_id, name, description, is_active, created_at, updated_at`, [companyId || 'company-a', trimmedName, description || '']);
            if (res && res.rows && res.rows.length > 0) {
                const row = res.rows[0];
                const cat = {
                    id: row.id,
                    company_id: row.company_id,
                    name: row.name,
                    category_name: row.name,
                    description: row.description,
                    is_active: row.is_active,
                    created_at: new Date(row.created_at).toISOString(),
                    updated_at: new Date(row.updated_at).toISOString(),
                };
                this.categories.set(cat.id, cat);
                return cat;
            }
        }
        catch (err) {
            console.warn('[PettyCashRepository] DB createCategory fallback:', err);
        }
        for (const c of this.categories.values()) {
            if (c.company_id === (companyId || 'company-a') && c.name.toLowerCase() === trimmedName.toLowerCase()) {
                c.is_active = true;
                return { ...c, category_name: c.name };
            }
        }
        const id = crypto.randomUUID();
        const cat = {
            id,
            company_id: companyId || 'company-a',
            name: trimmedName,
            category_name: trimmedName,
            description: description || '',
            is_active: true,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
        };
        this.categories.set(id, cat);
        return cat;
    }
    async updateCategory(id, name, description, isActive) {
        const cat = this.categories.get(id);
        if (!cat)
            throw new Error('Category not found');
        cat.name = name.trim();
        if (description !== undefined)
            cat.description = description;
        if (isActive !== undefined)
            cat.is_active = isActive;
        cat.updated_at = new Date().toISOString();
        this.categories.set(id, cat);
        return cat;
    }
    // ============================================================
    // 8. ATTACHMENTS
    // ============================================================
    async saveAttachment(params) {
        const id = crypto.randomUUID();
        const att = {
            id,
            company_id: params.companyId || 'company-a',
            entity_type: params.entityType,
            entity_id: params.entityId,
            file_name: params.fileName,
            file_path: params.filePath,
            file_size: params.fileSize,
            mime_type: params.mimeType,
            uploaded_by_id: params.uploadedById,
            created_at: new Date().toISOString(),
        };
        this.attachments.set(id, att);
        return att;
    }
    async getAttachmentById(id) {
        return this.attachments.get(id) || null;
    }
}
export const pettyCashRepository = new PettyCashRepository();
//# sourceMappingURL=pettyCashRepository.js.map