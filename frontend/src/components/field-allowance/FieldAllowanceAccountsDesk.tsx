import React, { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  CheckCircle2,
  Eye,
  FileText,
  History,
  Search,
  WalletCards,
  X,
} from 'lucide-react';
import { fieldAllowanceService } from '../../services/fieldAllowanceService';
import type { FieldAllowanceDistribution, FieldAllowanceRequest } from '../../types/fieldAllowance';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import { StandardTablePagination } from '../common/StandardTablePagination';
import {
  formatInr,
  generateIdempotencyKey,
  getTransactionTypeLabel,
  readReceiptFile,
  todayIso,
} from './fieldAllowanceHelpers';

type AccountsSectionKey = 'ADVANCES' | 'REIMBURSEMENTS' | 'RETURNS' | 'HISTORY';
type AccountsModalMode = 'ADVANCE' | 'REIMBURSEMENT' | 'RETURN';

interface FieldAllowanceAccountsDeskProps {
  requests: FieldAllowanceRequest[];
  distributions: FieldAllowanceDistribution[];
  busy: boolean;
  onRefresh: () => Promise<void>;
  onOpenDetail: (row: FieldAllowanceRequest) => void;
  onViewProof: (url: string, title: string) => void;
  onToast: (type: 'success' | 'error', text: string) => void;
}

export const FieldAllowanceAccountsDesk: React.FC<FieldAllowanceAccountsDeskProps> = ({
  requests,
  distributions,
  busy,
  onRefresh,
  onOpenDetail,
  onViewProof,
  onToast,
}) => {
  const [section, setSection] = useState<AccountsSectionKey>('ADVANCES');
  const [search, setSearch] = useState<string>('');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);

  // Action modal state
  const [modalState, setModalState] = useState<{
    mode: AccountsModalMode;
    request: FieldAllowanceRequest;
    maxAmount: number;
    idempotencyKey: string;
  } | null>(null);
  const [amountInput, setAmountInput] = useState<string>('');
  const [txDate, setTxDate] = useState<string>(todayIso());
  const [paymentMethod, setPaymentMethod] = useState<string>('Bank Transfer');
  const [referenceNumber, setReferenceNumber] = useState<string>('');
  const [proofPath, setProofPath] = useState<string>('');
  const [proofName, setProofName] = useState<string>('');
  const [remarks, setRemarks] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);

  const advancesQueue = useMemo(
    () =>
      requests.filter((r) => {
        if (!r.advance_required) return false;
        const remaining =
          r.advance_remaining_to_distribute !== undefined
            ? Number(r.advance_remaining_to_distribute)
            : Math.max(0, Number(r.approved_amount || 0) - Number(r.allocated_amount || 0));
        return (
          ['APPROVED', 'PENDING_DISTRIBUTION'].includes(r.status) ||
          (r.status === 'AMOUNT_DISTRIBUTED' && remaining > 0)
        );
      }),
    [requests]
  );

  const reimbursementsQueue = useMemo(
    () =>
      requests.filter((r) => {
        if (r.status !== 'PENDING_REIMBURSEMENT') return false;
        const outstanding =
          r.outstanding_reimbursement !== undefined
            ? Number(r.outstanding_reimbursement)
            : Math.abs(Math.min(0, Number(r.balance || 0))) || Number(r.approved_expense_amount || r.total_spent || 0);
        return outstanding > 0;
      }),
    [requests]
  );

  const returnsQueue = useMemo(
    () =>
      requests.filter((r) => {
        const isPendingReturn =
          r.status === 'PENDING_RETURN' || r.balance_return_status === 'SUBMITTED_TO_ACCOUNTS';
        if (!isPendingReturn) return false;
        const outstanding =
          r.outstanding_return !== undefined
            ? Number(r.outstanding_return)
            : Math.max(0, Number(r.returned_amount || r.balance || 0));
        return outstanding > 0;
      }),
    [requests]
  );

  const openActionModal = (mode: AccountsModalMode, req: FieldAllowanceRequest) => {
    const maxAmount =
      mode === 'ADVANCE'
        ? req.advance_remaining_to_distribute !== undefined
          ? Number(req.advance_remaining_to_distribute)
          : Math.max(0, Number(req.approved_amount || 0) - Number(req.allocated_amount || 0))
        : mode === 'REIMBURSEMENT'
        ? req.outstanding_reimbursement !== undefined
          ? Number(req.outstanding_reimbursement)
          : Math.abs(Math.min(0, Number(req.balance || 0))) || Number(req.approved_expense_amount || req.total_spent || 0)
        : req.outstanding_return !== undefined
        ? Number(req.outstanding_return)
        : Math.max(0, Number(req.returned_amount || req.balance || 0));

    setModalState({
      mode,
      request: req,
      maxAmount,
      idempotencyKey: generateIdempotencyKey(mode.toLowerCase(), req.id),
    });
    setAmountInput(maxAmount.toFixed(2));
    setTxDate(todayIso());
    setPaymentMethod(mode === 'RETURN' ? req.balance_return_mode || 'Cash' : 'Bank Transfer');
    setReferenceNumber(mode === 'RETURN' ? req.balance_return_reference || '' : '');
    setProofPath('');
    setProofName('');
    setRemarks('');
  };

  const handleConfirmAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalState || submitting) return;

    const amount = Number(amountInput);
    if (isNaN(amount) || amount <= 0) {
      onToast('error', 'Enter a valid positive amount.');
      return;
    }
    if (amount > modalState.maxAmount + 0.001) {
      onToast('error', `Amount cannot exceed outstanding balance of ${formatInr(modalState.maxAmount)}.`);
      return;
    }
    if (modalState.mode !== 'RETURN' && paymentMethod !== 'Cash' && !proofPath) {
      onToast('error', 'Payment proof is required for non-cash disbursement.');
      return;
    }

    try {
      setSubmitting(true);
      if (modalState.mode === 'ADVANCE') {
        await fieldAllowanceService.distribute(modalState.request.id, {
          distributedAmount: amount,
          distributionDate: txDate,
          paymentMethod,
          referenceNumber: referenceNumber.trim() || undefined,
          paymentProofPath: proofPath || undefined,
          remarks: remarks.trim() || undefined,
          idempotencyKey: modalState.idempotencyKey,
          transactionType: 'ADVANCE_DISTRIBUTION',
        });
        onToast('success', `Advance of ${formatInr(amount)} distributed for ${modalState.request.trip_code}.`);
      } else if (modalState.mode === 'REIMBURSEMENT') {
        await fieldAllowanceService.reimburse(modalState.request.id, {
          distributedAmount: amount,
          distributionDate: txDate,
          paymentMethod,
          referenceNumber: referenceNumber.trim() || undefined,
          paymentProofPath: proofPath || undefined,
          remarks: remarks.trim() || undefined,
          idempotencyKey: modalState.idempotencyKey,
        });
        onToast('success', `Reimbursement of ${formatInr(amount)} confirmed for ${modalState.request.trip_code}.`);
      } else {
        await fieldAllowanceService.confirmBalance(modalState.request.id, {
          amountReceived: amount,
          receiptDate: txDate,
          paymentMethod,
          referenceNumber: referenceNumber.trim() || undefined,
          paymentProofPath: proofPath || undefined,
          remarks: remarks.trim() || undefined,
          idempotencyKey: modalState.idempotencyKey,
        });
        onToast('success', `Balance return of ${formatInr(amount)} received for ${modalState.request.trip_code}.`);
      }
      setModalState(null);
      await onRefresh();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to record financial transaction.');
    } finally {
      setSubmitting(false);
    }
  };

  const activeList = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (section === 'HISTORY') {
      return distributions.filter(
        (d) =>
          !term ||
          [d.trip_code, d.employee_name, d.reference_number, d.payment_method, d.transaction_type].some((v) =>
            String(v || '')
              .toLowerCase()
              .includes(term)
          )
      );
    }
    const baseList =
      section === 'ADVANCES'
        ? advancesQueue
        : section === 'REIMBURSEMENTS'
        ? reimbursementsQueue
        : returnsQueue;
    return baseList.filter(
      (r) =>
        !term ||
        [r.trip_code, r.employee_name, r.employee_id, r.purpose, r.destination].some((v) =>
          String(v || '')
            .toLowerCase()
            .includes(term)
        )
    );
  }, [section, search, advancesQueue, reimbursementsQueue, returnsQueue, distributions]);

  const paginated = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return activeList.slice(start, start + pageSize);
  }, [activeList, currentPage, pageSize]);

  return (
    <div>
      {/* 4 Accounts KPI Cards */}
      <div className="fa-kpi-grid">
        <div
          className="kpi-card"
          onClick={() => {
            setSection('ADVANCES');
            setCurrentPage(1);
          }}
          style={{
            cursor: 'pointer',
            border: section === 'ADVANCES' ? '2px solid #0E7490' : '1px solid #E7ECF3',
            backgroundColor: section === 'ADVANCES' ? '#ECFEFF' : '#FFFFFF',
          }}
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>ADVANCES TO DISTRIBUTE</span>
            <div className="kpi-icon-wrapper" style={{ color: '#0E7490' }}>
              <ArrowUpRight size={16} />
            </div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: '#0E7490' }}>
              {advancesQueue.length}
            </div>
            <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: '2px' }}>
              {formatInr(
                advancesQueue.reduce(
                  (s, r) =>
                    s +
                    (r.advance_remaining_to_distribute ??
                      Math.max(0, Number(r.approved_amount || 0) - Number(r.allocated_amount || 0))),
                  0
                )
              )}
            </div>
          </div>
        </div>

        <div
          className="kpi-card"
          onClick={() => {
            setSection('REIMBURSEMENTS');
            setCurrentPage(1);
          }}
          style={{
            cursor: 'pointer',
            border: section === 'REIMBURSEMENTS' ? '2px solid #D97706' : '1px solid #E7ECF3',
            backgroundColor: section === 'REIMBURSEMENTS' ? '#FFFBEB' : '#FFFFFF',
          }}
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>REIMBURSEMENTS TO PAY</span>
            <div className="kpi-icon-wrapper amber" style={{ color: '#D97706' }}>
              <Banknote size={16} />
            </div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: '#D97706' }}>
              {reimbursementsQueue.length}
            </div>
            <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: '2px' }}>
              {formatInr(
                reimbursementsQueue.reduce((s, r) => s + Number(r.outstanding_reimbursement || 0), 0)
              )}
            </div>
          </div>
        </div>

        <div
          className="kpi-card"
          onClick={() => {
            setSection('RETURNS');
            setCurrentPage(1);
          }}
          style={{
            cursor: 'pointer',
            border: section === 'RETURNS' ? '2px solid #059669' : '1px solid #E7ECF3',
            backgroundColor: section === 'RETURNS' ? '#ECFDF5' : '#FFFFFF',
          }}
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>BALANCE RETURNS TO RECEIVE</span>
            <div className="kpi-icon-wrapper emerald" style={{ color: '#059669' }}>
              <ArrowDownLeft size={16} />
            </div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: '#059669' }}>
              {returnsQueue.length}
            </div>
            <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: '2px' }}>
              {formatInr(returnsQueue.reduce((s, r) => s + Number(r.outstanding_return || 0), 0))}
            </div>
          </div>
        </div>

        <div
          className="kpi-card"
          onClick={() => {
            setSection('HISTORY');
            setCurrentPage(1);
          }}
          style={{
            cursor: 'pointer',
            border: section === 'HISTORY' ? '2px solid #0E7490' : '1px solid #E7ECF3',
            backgroundColor: section === 'HISTORY' ? '#F8FAFC' : '#FFFFFF',
          }}
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>COMPLETED TRANSACTIONS</span>
            <div className="kpi-icon-wrapper" style={{ color: '#475569' }}>
              <History size={16} />
            </div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: '#0F172A' }}>
              {distributions.length}
            </div>
            <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: '2px' }}>
              Confirmed Ledger Entries
            </div>
          </div>
        </div>
      </div>

      {/* Accounts Action Group Section Card */}
      <div className="petty-cash-section-card">
        <div className="section-card-header">
          <div className="fa-filter-bar" style={{ width: '100%' }}>
            <div className="fa-filter-pills">
              <button
                type="button"
                className={`fa-filter-pill ${section === 'ADVANCES' ? 'active' : ''}`}
                onClick={() => {
                  setSection('ADVANCES');
                  setCurrentPage(1);
                }}
              >
                Advances to Distribute ({advancesQueue.length})
              </button>
              <button
                type="button"
                className={`fa-filter-pill ${section === 'REIMBURSEMENTS' ? 'active' : ''}`}
                onClick={() => {
                  setSection('REIMBURSEMENTS');
                  setCurrentPage(1);
                }}
              >
                Reimbursements to Pay ({reimbursementsQueue.length})
              </button>
              <button
                type="button"
                className={`fa-filter-pill ${section === 'RETURNS' ? 'active' : ''}`}
                onClick={() => {
                  setSection('RETURNS');
                  setCurrentPage(1);
                }}
              >
                Balance Returns ({returnsQueue.length})
              </button>
              <button
                type="button"
                className={`fa-filter-pill ${section === 'HISTORY' ? 'active' : ''}`}
                onClick={() => {
                  setSection('HISTORY');
                  setCurrentPage(1);
                }}
              >
                Completed Transactions ({distributions.length})
              </button>
            </div>

            <div className="fa-search-box" style={{ maxWidth: '300px' }}>
              <Search
                size={16}
                color="var(--color-text-secondary)"
                style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}
              />
              <input
                type="text"
                className="petty-cash-input"
                style={{ paddingLeft: '36px', height: '38px' }}
                placeholder="Search employee, trip #, UTR..."
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setCurrentPage(1);
                }}
              />
            </div>
          </div>
        </div>

        {/* Desktop Table */}
        <div className="petty-cash-table-wrapper fa-desktop-table">
          {section === 'HISTORY' ? (
            <table className="petty-cash-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Trip #</th>
                  <th>Employee</th>
                  <th>Type</th>
                  <th>Mode & Reference</th>
                  <th style={{ textAlign: 'right' }}>Amount (₹)</th>
                  <th style={{ textAlign: 'center' }}>Proof</th>
                </tr>
              </thead>
              <tbody>
                {paginated.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ textAlign: 'center', padding: '36px', color: '#94A3B8' }}>
                      No completed Finance & Claims transactions yet.
                    </td>
                  </tr>
                ) : (
                  (paginated as FieldAllowanceDistribution[]).map((tx) => (
                    <tr key={tx.id}>
                      <td style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{formatDateDDMMYYYY(tx.distribution_date)}</td>
                      <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>{tx.trip_code || tx.request_id.slice(0, 8)}</td>
                      <td>
                        <div style={{ fontWeight: 700 }}>{tx.employee_name || 'Employee'}</div>
                        <div style={{ fontSize: '0.74rem', color: '#64748B' }}>By {tx.distributor_name}</div>
                      </td>
                      <td>
                        <span
                          className={`status-pill ${
                            tx.transaction_type === 'BALANCE_RETURN_RECEIPT'
                              ? 'success'
                              : tx.transaction_type === 'REIMBURSEMENT_PAYMENT'
                              ? 'warning'
                              : 'info'
                          }`}
                        >
                          {getTransactionTypeLabel(tx.transaction_type)}
                        </span>
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{tx.payment_method}</div>
                        <div style={{ fontSize: '0.74rem', color: '#64748B' }}>{tx.reference_number || '—'}</div>
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 800, color: '#0F172A' }}>
                        {formatInr(tx.distributed_amount)}
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        {tx.payment_proof_path ? (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() =>
                              onViewProof(tx.payment_proof_path!, `${tx.trip_code || 'Payment'} Proof`)
                            }
                          >
                            <FileText size={12} /> View
                          </button>
                        ) : (
                          <span style={{ color: '#94A3B8', fontSize: '0.78rem' }}>—</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          ) : (
            <table className="petty-cash-table">
              <thead>
                <tr>
                  <th>Trip #</th>
                  <th>Employee</th>
                  <th>Purpose</th>
                  {section === 'ADVANCES' && (
                    <>
                      <th style={{ textAlign: 'right' }}>Approved Advance</th>
                      <th style={{ textAlign: 'right' }}>Paid So Far</th>
                      <th style={{ textAlign: 'right' }}>Remaining Due</th>
                    </>
                  )}
                  {section === 'REIMBURSEMENTS' && (
                    <>
                      <th style={{ textAlign: 'right' }}>Approved Expenses</th>
                      <th style={{ textAlign: 'right' }}>Advance Paid</th>
                      <th style={{ textAlign: 'right' }}>Reimbursement Due</th>
                    </>
                  )}
                  {section === 'RETURNS' && (
                    <>
                      <th style={{ textAlign: 'right' }}>Returnable Total</th>
                      <th style={{ textAlign: 'right' }}>Received So Far</th>
                      <th style={{ textAlign: 'right' }}>Outstanding Return</th>
                    </>
                  )}
                  <th style={{ textAlign: 'center' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {paginated.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ textAlign: 'center', padding: '36px', color: '#94A3B8' }}>
                      No pending items in this queue.
                    </td>
                  </tr>
                ) : (
                  (paginated as FieldAllowanceRequest[]).map((row) => (
                    <tr key={row.id}>
                      <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>{row.trip_code}</td>
                      <td>
                        <div style={{ fontWeight: 700 }}>{row.employee_name}</div>
                        <div style={{ fontSize: '0.74rem', color: '#64748B' }}>
                          {row.employee_id} • {row.department_name || 'Operations'}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{row.purpose}</div>
                        <div style={{ fontSize: '0.74rem', color: '#64748B' }}>
                          {row.destination} • {formatDateDDMMYYYY(row.start_date)}
                        </div>
                      </td>

                      {section === 'ADVANCES' && (
                        <>
                          <td style={{ textAlign: 'right', fontWeight: 700 }}>{formatInr(row.approved_amount)}</td>
                          <td style={{ textAlign: 'right', color: '#0E7490', fontWeight: 700 }}>
                            {formatInr(row.allocated_amount)}
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 800, color: '#0F172A' }}>
                            {formatInr(
                              row.advance_remaining_to_distribute ??
                                Math.max(0, row.approved_amount - row.allocated_amount)
                            )}
                          </td>
                        </>
                      )}

                      {section === 'REIMBURSEMENTS' && (
                        <>
                          <td style={{ textAlign: 'right', fontWeight: 700 }}>
                            {formatInr(row.approved_expense_amount || row.total_spent)}
                          </td>
                          <td style={{ textAlign: 'right', color: '#0E7490', fontWeight: 700 }}>
                            {formatInr(row.allocated_amount)}
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 800, color: '#DC2626' }}>
                            {formatInr(row.outstanding_reimbursement || 0)}
                          </td>
                        </>
                      )}

                      {section === 'RETURNS' && (
                        <>
                          <td style={{ textAlign: 'right', fontWeight: 700 }}>
                            {formatInr(row.return_due || Math.max(0, row.balance))}
                          </td>
                          <td style={{ textAlign: 'right', color: '#059669', fontWeight: 700 }}>
                            {formatInr(row.confirmed_returned_amount || 0)}
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 800, color: '#059669' }}>
                            {formatInr(row.outstanding_return || 0)}
                          </td>
                        </>
                      )}

                      <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: '6px' }}>
                          <button
                            type="button"
                            className="btn-primary btn-sm"
                            disabled={busy}
                            onClick={() =>
                              openActionModal(
                                section === 'ADVANCES'
                                  ? 'ADVANCE'
                                  : section === 'REIMBURSEMENTS'
                                  ? 'REIMBURSEMENT'
                                  : 'RETURN',
                                row
                              )
                            }
                          >
                            {section === 'ADVANCES'
                              ? 'Distribute Advance'
                              : section === 'REIMBURSEMENTS'
                              ? 'Pay Reimbursement'
                              : 'Receive Return'}
                          </button>
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => onOpenDetail(row)}
                          >
                            <Eye size={13} /> Details
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>

        {/* Mobile Cards */}
        <div className="fa-mobile-cards">
          {paginated.length === 0 ? (
            <div style={{ padding: '28px', textAlign: 'center', color: '#94A3B8' }}>
              No records in this section.
            </div>
          ) : section === 'HISTORY' ? (
            (paginated as FieldAllowanceDistribution[]).map((tx) => (
              <div key={tx.id} className="fa-mobile-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                  <span style={{ fontFamily: 'monospace', fontWeight: 700, color: '#0E7490' }}>
                    {tx.trip_code}
                  </span>
                  <span className="status-pill info">{getTransactionTypeLabel(tx.transaction_type)}</span>
                </div>
                <div style={{ fontWeight: 700 }}>{tx.employee_name}</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem' }}>
                  <span>
                    {formatDateDDMMYYYY(tx.distribution_date)} • {tx.payment_method}
                  </span>
                  <strong style={{ color: '#0F172A' }}>{formatInr(tx.distributed_amount)}</strong>
                </div>
              </div>
            ))
          ) : (
            (paginated as FieldAllowanceRequest[]).map((row) => {
              const due =
                section === 'ADVANCES'
                  ? row.advance_remaining_to_distribute ?? Math.max(0, row.approved_amount - row.allocated_amount)
                  : section === 'REIMBURSEMENTS'
                  ? row.outstanding_reimbursement || 0
                  : row.outstanding_return || 0;
              return (
                <div key={row.id} className="fa-mobile-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ fontFamily: 'monospace', fontWeight: 700, color: '#0E7490' }}>
                      {row.trip_code}
                    </span>
                    <strong style={{ color: section === 'RETURNS' ? '#059669' : '#0E7490' }}>
                      {formatInr(due)}
                    </strong>
                  </div>
                  <div style={{ fontWeight: 700 }}>{row.employee_name}</div>
                  <div style={{ fontSize: '0.8rem', color: '#64748B' }}>
                    {row.purpose} • {row.destination}
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      style={{ flex: 1 }}
                      onClick={() =>
                        openActionModal(
                          section === 'ADVANCES'
                            ? 'ADVANCE'
                            : section === 'REIMBURSEMENTS'
                            ? 'REIMBURSEMENT'
                            : 'RETURN',
                          row
                        )
                      }
                    >
                      {section === 'ADVANCES'
                        ? 'Distribute Advance'
                        : section === 'REIMBURSEMENTS'
                        ? 'Pay Reimbursement'
                        : 'Receive Return'}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => onOpenDetail(row)}
                    >
                      Details
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <StandardTablePagination
          currentPage={currentPage}
          totalEntries={activeList.length}
          pageSize={pageSize}
          onPageChange={setCurrentPage}
          onPageSizeChange={(s) => {
            setPageSize(s);
            setCurrentPage(1);
          }}
          pageSizeOptions={[5, 10]}
        />
      </div>

      {/* Accounts Transaction Confirmation Modal */}
      {modalState && (
        <div className="petty-cash-modal-overlay" onClick={() => !submitting && setModalState(null)}>
          <div className="petty-cash-modal fa-modal-shell compact" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">
                <WalletCards size={20} color="var(--color-primary-blue)" />
                {modalState.mode === 'ADVANCE'
                  ? `Distribute Advance — ${modalState.request.trip_code}`
                  : modalState.mode === 'REIMBURSEMENT'
                  ? `Pay Reimbursement — ${modalState.request.trip_code}`
                  : `Receive Balance Return — ${modalState.request.trip_code}`}
              </h3>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => !submitting && setModalState(null)}
                title="Close"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleConfirmAction} style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
              <div className="modal-body">
                <div
                  style={{
                    background: '#F8FAFC',
                    border: '1px solid #E2E8F0',
                    borderRadius: '10px',
                    padding: '12px',
                    marginBottom: '14px',
                    fontSize: '0.82rem',
                  }}
                >
                  <div style={{ fontWeight: 700, color: '#0F172A' }}>
                    {modalState.request.employee_name} ({modalState.request.employee_id})
                  </div>
                  <div style={{ color: '#64748B', marginTop: '2px' }}>
                    {modalState.request.purpose} • {modalState.request.destination}
                  </div>
                  <div style={{ marginTop: '8px', fontWeight: 700, color: '#0E7490' }}>
                    Outstanding Obligation: {formatInr(modalState.maxAmount)} (supports partial payment/receipt)
                  </div>
                </div>

                <div className="fa-form-grid-2">
                  <div className="form-group">
                    <label>
                      {modalState.mode === 'RETURN' ? 'Amount Received (₹) *' : 'Actual Payment Amount (₹) *'}
                    </label>
                    <input
                      type="number"
                      min="0.01"
                      max={modalState.maxAmount}
                      step="0.01"
                      required
                      className="petty-cash-input"
                      style={{ width: '100%', fontWeight: 700 }}
                      value={amountInput}
                      onChange={(e) => setAmountInput(e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label>{modalState.mode === 'RETURN' ? 'Receipt Date *' : 'Payment Date *'}</label>
                    <input
                      type="date"
                      required
                      className="petty-cash-input"
                      style={{ width: '100%' }}
                      value={txDate}
                      onChange={(e) => setTxDate(e.target.value)}
                    />
                  </div>
                </div>

                <div className="fa-form-grid-2">
                  <div className="form-group">
                    <label>Payment Mode *</label>
                    <select
                      className="petty-cash-select"
                      style={{ width: '100%' }}
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value)}
                    >
                      <option value="Bank Transfer">Bank Transfer</option>
                      <option value="UPI">UPI</option>
                      <option value="Cash">Cash</option>
                      <option value="Cheque">Cheque</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label>Transaction Reference / UTR</label>
                    <input
                      type="text"
                      className="petty-cash-input"
                      style={{ width: '100%' }}
                      placeholder="UTR / UPI / Receipt Ref"
                      value={referenceNumber}
                      onChange={(e) => setReferenceNumber(e.target.value)}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label>
                    Payment Proof{' '}
                    {modalState.mode !== 'RETURN' && paymentMethod !== 'Cash' ? (
                      <span style={{ color: '#EF4444' }}>* (Required for non-cash)</span>
                    ) : (
                      '(Optional)'
                    )}
                  </label>
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="petty-cash-input"
                    style={{ width: '100%', padding: '6px' }}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      try {
                        const loaded = await readReceiptFile(file);
                        setProofPath(loaded.dataUrl);
                        setProofName(loaded.name);
                      } catch (err) {
                        setProofPath('');
                        setProofName('');
                        onToast('error', err instanceof Error ? err.message : 'Unable to read payment proof.');
                      }
                    }}
                  />
                  {proofName && (
                    <div style={{ fontSize: '0.75rem', color: '#0E7490', marginTop: '4px', fontWeight: 600 }}>
                      ✓ {proofName} attached
                    </div>
                  )}
                </div>

                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>Remarks</label>
                  <input
                    type="text"
                    className="petty-cash-input"
                    style={{ width: '100%' }}
                    placeholder="Optional Accounts remarks"
                    value={remarks}
                    onChange={(e) => setRemarks(e.target.value)}
                  />
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={submitting}
                  onClick={() => setModalState(null)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn-primary" disabled={submitting}>
                  <CheckCircle2 size={15} />{' '}
                  {submitting
                    ? 'Confirming...'
                    : modalState.mode === 'ADVANCE'
                    ? 'Confirm Advance Distribution'
                    : modalState.mode === 'REIMBURSEMENT'
                    ? 'Confirm Reimbursement Payment'
                    : 'Confirm Balance Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
