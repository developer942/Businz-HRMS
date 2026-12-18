// VRM Enterprise HRMS - Accounts / Finance Petty Cash Disbursement View
import React, { useState } from 'react';
import {
  CreditCard,
  Clock,
  CheckCircle2,
  AlertTriangle,
  FileText,
  Search,
  Send,
  Flag,
  ArrowRight,
  TrendingDown,
  Layers,
} from 'lucide-react';
import type {
  PettyCashAccount,
  PettyCashRequest,
  PettyCashDisbursement,
  PettyCashExpense,
} from '../../types/pettyCash';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import { StandardTablePagination } from '../common/StandardTablePagination';
import { StandardFloatingActionBar } from '../common/StandardFloatingActionBar';
import { pettyCashService } from '../../services/pettyCashService';

interface PettyCashAccountsViewProps {
  activeAccount: PettyCashAccount | null;
  requests: PettyCashRequest[];
  allRequests?: PettyCashRequest[];
  disbursements: PettyCashDisbursement[];
  allDisbursements?: PettyCashDisbursement[];
  expenses: PettyCashExpense[];
  isPeriodFiltered?: boolean;
  periodLabel?: string;
  onOpenDisburseModal: (request: PettyCashRequest) => void;
  onViewProof: (url: string, title: string) => void;
  onRefresh: () => void;
}

export const PettyCashAccountsView: React.FC<PettyCashAccountsViewProps> = ({
  activeAccount,
  requests,
  allRequests,
  disbursements,
  allDisbursements,
  expenses,
  isPeriodFiltered = false,
  periodLabel = 'All Time',
  onOpenDisburseModal,
  onViewProof,
  onRefresh,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'DISBURSEMENTS' | 'EXPENSES'>('DISBURSEMENTS');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [selectedAccountReqIds, setSelectedAccountReqIds] = useState<Set<string>>(new Set());
  const [flaggingExpense, setFlaggingExpense] = useState<PettyCashExpense | null>(null);
  const [flagNotes, setFlagNotes] = useState<string>('');
  const [submittingFlag, setSubmittingFlag] = useState<boolean>(false);

  // Filter requests that are approved by CEO and awaiting cash disbursement (never hidden by calendar filter)
  const approvedRequestsToDisburse = (allRequests || requests).filter(
    (r) => r.status === 'APPROVED_BY_CEO'
  );

  // Backend stores unconfirmed disbursements with status = 'DISBURSED' (and is_credited = false)
  const pendingReceiptDisbursements = (allDisbursements || disbursements).filter(
    (d) =>
      !d.is_credited &&
      (d.status === 'PENDING_RECEIPT' || d.status === 'DISBURSED') &&
      (!activeAccount || d.account_id === activeAccount.id)
  );
  const pendingReceiptAmount =
    pendingReceiptDisbursements.length > 0
      ? pendingReceiptDisbursements.reduce((sum, d) => sum + Number(d.disbursed_amount || 0), 0)
      : Number(activeAccount?.pending_receipt_amount || 0);

  const completedDisbursements = disbursements.filter(
    (d) => d.status === 'CONFIRMED' || d.is_credited === true
  );

  const handleFlagExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!flaggingExpense) return;

    try {
      setSubmittingFlag(true);
      await pettyCashService.flagExpense(flaggingExpense.id, flagNotes.trim());
      setFlaggingExpense(null);
      setFlagNotes('');
      onRefresh();
    } catch (err) {
      console.error('Failed to flag expense:', err);
    } finally {
      setSubmittingFlag(false);
    }
  };

  const currentBalance = Number(activeAccount?.current_balance || 0);

  const computedTotalAllocated = disbursements
    .filter((d) => d.status === 'CONFIRMED' || d.is_credited === true)
    .reduce((sum, d) => sum + Number(d.disbursed_amount || 0), 0);
  const totalAllocated = isPeriodFiltered
    ? computedTotalAllocated
    : activeAccount?.total_cash_received != null
    ? Number(activeAccount.total_cash_received)
    : computedTotalAllocated;

  const computedTotalExpenses = expenses
    .filter((e) => !e.is_reversed && e.status !== 'REVERSED')
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);
  const totalExpenses = isPeriodFiltered
    ? computedTotalExpenses
    : activeAccount?.total_spent != null
    ? Number(activeAccount.total_spent)
    : computedTotalExpenses;

  return (
    <div>
      {/* Accounts KPI Metrics - Standardized to Leave Management System Style */}
      <div className="kpi-grid" style={{ marginBottom: '20px' }}>
        <div 
          className="kpi-card"
          style={{ 
            border: '1px solid #E7ECF3',
            boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
            backgroundColor: '#FFFFFF',
            transition: 'all 0.2s ease',
          }}
          title={`Custodian: ${activeAccount ? activeAccount.custodian_name : 'None'}`}
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>ACTIVE PETTY CASH BALANCE</span>
            <div className="kpi-icon-wrapper" style={{ color: '#0E7490' }}><Layers size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: '#0E7490' }}>
              ₹{currentBalance.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
            </div>
            {pendingReceiptAmount > 0 && (
              <div style={{ fontSize: '0.74rem', fontWeight: 600, color: '#0E7490', marginTop: '4px' }}>
                + ₹{pendingReceiptAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })} pending receipt ({pendingReceiptDisbursements.length})
              </div>
            )}
          </div>
        </div>

        <div 
          className="kpi-card"
          style={{ 
            border: '1px solid #E7ECF3',
            boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
            backgroundColor: '#FFFFFF',
            transition: 'all 0.2s ease',
          }}
          title="CEO approved requests ready to disburse"
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>APPROVED FOR DISBURSEMENT</span>
            <div className="kpi-icon-wrapper" style={{ color: '#0E7490' }}><Clock size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: approvedRequestsToDisburse.length > 0 ? '#0E7490' : '#1E293B' }}>
              {approvedRequestsToDisburse.length}
            </div>
          </div>
        </div>

        <div 
          className="kpi-card"
          style={{ 
            border: '1px solid #E7ECF3',
            boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
            backgroundColor: '#FFFFFF',
            transition: 'all 0.2s ease',
          }}
          title="Cash given; awaiting employee confirmation"
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>PENDING EMPLOYEE RECEIPT</span>
            <div className="kpi-icon-wrapper amber" style={{ color: '#D97706' }}><Send size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: pendingReceiptDisbursements.length > 0 ? '#D97706' : '#1E293B' }}>
              {pendingReceiptDisbursements.length}
            </div>
            {pendingReceiptAmount > 0 && (
              <div style={{ fontSize: '0.74rem', fontWeight: 600, color: '#D97706', marginTop: '4px' }}>
                ₹{pendingReceiptAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })} awaiting confirm
              </div>
            )}
          </div>
        </div>

        <div 
          className="kpi-card"
          style={{ 
            border: '1px solid #E7ECF3',
            boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
            backgroundColor: '#FFFFFF',
            transition: 'all 0.2s ease',
          }}
          title="Vouchered and audited in ledger"
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>
              {isPeriodFiltered ? `EXPENSES (${periodLabel.toUpperCase()})` : 'TOTAL OPERATIONAL EXPENSES'}
            </span>
            <div className="kpi-icon-wrapper rose" style={{ color: '#EF4444' }}><TrendingDown size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: '#DC2626' }}>
              ₹{totalExpenses.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
            </div>
          </div>
        </div>
      </div>

      {/* CEO Approved Requests Waiting for Disbursement */}
      <div className="petty-cash-section-card">
        <div className="section-card-header">
          <h3 className="section-card-title">
            <CreditCard size={20} color="var(--color-primary-blue)" />
            Pending Cash Disbursements (CEO Approved)
            {approvedRequestsToDisburse.length > 0 && (
              <span className="tab-badge" style={{ background: '#DCFCE7', color: '#166534' }}>
                {approvedRequestsToDisburse.length} Ready
              </span>
            )}
          </h3>
        </div>

        <div className="petty-cash-table-wrapper">
          <table className="petty-cash-table">
            <thead>
              <tr>
                <th className="web-only-col" style={{ width: '40px', minWidth: '40px', textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    checked={approvedRequestsToDisburse.length > 0 && approvedRequestsToDisburse.every((r) => selectedAccountReqIds.has(r.id))}
                    onChange={() => {
                      if (approvedRequestsToDisburse.length > 0 && approvedRequestsToDisburse.every((r) => selectedAccountReqIds.has(r.id))) {
                        setSelectedAccountReqIds(new Set());
                      } else {
                        setSelectedAccountReqIds(new Set(approvedRequestsToDisburse.map((r) => r.id)));
                      }
                    }}
                    style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px' }}
                    aria-label="Select all requests"
                  />
                </th>
                <th className="web-only-col" style={{ width: '45px', minWidth: '45px', textAlign: 'center' }}>#</th>
                <th>Request #</th>
                <th>Custodian Employee</th>
                <th>Approved Date</th>
                <th>Purpose</th>
                <th style={{ textAlign: 'right' }}>Approved Amount (₹)</th>
                <th>CEO Remarks</th>
                <th style={{ textAlign: 'center' }}>Disbursement Action</th>
              </tr>
            </thead>
            <tbody>
              {approvedRequestsToDisburse.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ textAlign: 'center', padding: '36px', color: 'var(--color-text-secondary)' }}>
                    No CEO-approved requests pending cash disbursement.
                  </td>
                </tr>
              ) : (
                approvedRequestsToDisburse.map((req, index) => {
                  const isSelected = selectedAccountReqIds.has(req.id);
                  return (
                    <tr
                      key={req.id}
                      style={{
                        backgroundColor: isSelected ? '#ECFEFF' : undefined,
                        borderLeft: isSelected ? '4px solid #0E7490' : undefined,
                        transition: 'background-color 0.15s ease',
                      }}
                    >
                      <td className="web-only-col" style={{ textAlign: 'center', verticalAlign: 'middle', width: '40px' }} onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => {
                            const next = new Set(selectedAccountReqIds);
                            if (next.has(req.id)) next.delete(req.id);
                            else next.add(req.id);
                            setSelectedAccountReqIds(next);
                          }}
                          style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px' }}
                          aria-label={`Select request ${req.request_number}`}
                        />
                      </td>
                      <td className="web-only-col" style={{ textAlign: 'center', verticalAlign: 'middle', width: '45px', color: '#0E7490', fontWeight: 700, fontSize: '0.82rem' }}>
                        {index + 1}
                      </td>
                      <td style={{ fontWeight: 700, fontFamily: 'monospace' }}>{req.request_number}</td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{req.custodian_name || req.employee_name || 'Assigned Custodian'}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
                        {req.custodian_employee_id || req.employee_code || ''}
                      </div>
                    </td>
                    <td>{formatDateDDMMYYYY(req.ceo_action_at || req.updated_at)}</td>
                    <td style={{ maxWidth: '240px' }}>{req.purpose}</td>
                    <td style={{ textAlign: 'right', fontWeight: 800, color: '#15803D' }}>
                      ₹{Number(req.approved_amount || req.requested_amount).toLocaleString('en-IN', {
                        minimumFractionDigits: 2,
                      })}
                    </td>
                    <td style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>
                      {req.ceo_remarks || 'Approved'}
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <button className="btn-primary btn-sm" onClick={() => onOpenDisburseModal(req)}>
                        <CreditCard size={14} /> Record Cash Given
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Secondary Tabs: Disbursements History vs Expenses Oversight */}
      <div className="petty-cash-section-card">
        <div className="section-card-header">
          <div className="petty-cash-tabs-wrapper" style={{ display: 'flex', gap: '8px', overflowX: 'auto', WebkitOverflowScrolling: 'touch', maxWidth: '100%', scrollbarWidth: 'none', paddingBottom: '2px' }}>
            <button
              className={`petty-cash-tab-btn ${activeSubTab === 'DISBURSEMENTS' ? 'active' : ''}`}
              onClick={() => setActiveSubTab('DISBURSEMENTS')}
            >
              Disbursement Log ({disbursements.length})
            </button>
            <button
              className={`petty-cash-tab-btn ${activeSubTab === 'EXPENSES' ? 'active' : ''}`}
              onClick={() => setActiveSubTab('EXPENSES')}
            >
              Daily Expense Review ({expenses.length})
            </button>
          </div>
        </div>

        {activeSubTab === 'DISBURSEMENTS' ? (
          <div className="petty-cash-table-wrapper">
            <table className="petty-cash-table">
              <thead>
                <tr>
                  <th>Disbursement #</th>
                  <th>Date</th>
                  <th>Disbursed By</th>
                  <th>Payment Mode</th>
                  <th>Reference #</th>
                  <th style={{ textAlign: 'right' }}>Amount (₹)</th>
                  <th>Receipt Proof</th>
                  <th>Confirmation Status</th>
                </tr>
              </thead>
              <tbody>
                {disbursements.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ textAlign: 'center', padding: '36px', color: 'var(--color-text-secondary)' }}>
                      No disbursements recorded yet.
                    </td>
                  </tr>
                ) : (
                  disbursements.map((d) => (
                    <tr key={d.id}>
                      <td style={{ fontWeight: 700, fontFamily: 'monospace' }}>{d.disbursement_number}</td>
                      <td>{formatDateDDMMYYYY(d.payment_date)}</td>
                      <td>{d.disbursed_by_name}</td>
                      <td>
                        <span className="status-pill neutral">{d.payment_mode}</span>
                      </td>
                      <td style={{ fontFamily: 'monospace' }}>{d.payment_reference}</td>
                      <td style={{ textAlign: 'right', fontWeight: 800, color: 'var(--color-primary-blue)' }}>
                        ₹{Number(d.disbursed_amount).toFixed(2)}
                      </td>
                      <td>
                        {d.payment_proof_url ? (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => onViewProof(d.payment_proof_url!, 'Disbursement Voucher')}
                          >
                            <FileText size={12} /> Voucher
                          </button>
                        ) : (
                          <span style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem' }}>None</span>
                        )}
                      </td>
                      <td>
                        <span
                          className={`status-pill ${
                            d.status === 'CONFIRMED'
                              ? 'success'
                              : d.status === 'DISPUTED'
                              ? 'danger'
                              : 'warning'
                          }`}
                        >
                          {d.status === 'PENDING_RECEIPT'
                            ? 'Awaiting Employee Receipt'
                            : d.status === 'CONFIRMED'
                            ? 'Receipt Confirmed'
                            : 'Disputed Mismatch'}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="petty-cash-table-wrapper">
            <table className="petty-cash-table">
              <thead>
                <tr>
                  <th>Expense #</th>
                  <th>Date</th>
                  <th>Custodian</th>
                  <th>Category</th>
                  <th>Reason</th>
                  <th style={{ textAlign: 'right' }}>Amount (₹)</th>
                  <th>Receipt Proof</th>
                  <th>Review Status</th>
                  <th style={{ textAlign: 'center' }}>Review Action</th>
                </tr>
              </thead>
              <tbody>
                {expenses.length === 0 ? (
                  <tr>
                    <td colSpan={9} style={{ textAlign: 'center', padding: '36px', color: 'var(--color-text-secondary)' }}>
                      No expenses submitted yet.
                    </td>
                  </tr>
                ) : (
                  expenses.map((exp) => (
                    <tr key={exp.id}>
                      <td style={{ fontWeight: 700, fontFamily: 'monospace' }}>{exp.expense_number}</td>
                      <td>{formatDateDDMMYYYY(exp.expense_date)}</td>
                      <td>{exp.custodian_name}</td>
                      <td>
                        <span className="status-pill neutral">{exp.category_name}</span>
                      </td>
                      <td style={{ maxWidth: '240px' }}>{exp.reason}</td>
                      <td style={{ textAlign: 'right', fontWeight: 800, color: '#B91C1C' }}>
                        ₹{Number(exp.amount).toFixed(2)}
                      </td>
                      <td>
                        {exp.bill_attachment_url ? (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => onViewProof(exp.bill_attachment_url!, `Expense Bill - ${exp.expense_number}`)}
                          >
                            <FileText size={12} /> View Bill
                          </button>
                        ) : (
                          <span style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem' }}>No bill</span>
                        )}
                      </td>
                      <td>
                        {exp.flagged_for_review ? (
                          <span className="status-pill warning" title={exp.review_notes}>
                            FLAGGED
                          </span>
                        ) : exp.is_reversed ? (
                          <span className="status-pill danger">REVERSED</span>
                        ) : (
                          <span className="status-pill success">CLEAR</span>
                        )}
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        {!exp.flagged_for_review && !exp.is_reversed && (
                          <button
                            className="btn-secondary btn-sm"
                            onClick={() => {
                              setFlaggingExpense(exp);
                              setFlagNotes('');
                            }}
                          >
                            <Flag size={12} /> Flag for CEO
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Flag Expense Dialog */}
      {flaggingExpense && (
        <div className="petty-cash-modal-overlay" onClick={() => setFlaggingExpense(null)}>
          <div className="petty-cash-modal" style={{ maxWidth: '480px' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title" style={{ color: '#D97706' }}>
                <Flag size={20} />
                Flag Expense for Investigation
              </h3>
              <button className="modal-close-btn" onClick={() => setFlaggingExpense(null)}>
                ✕
              </button>
            </div>

            <form onSubmit={handleFlagExpense}>
              <div className="modal-body">
                <p style={{ margin: '0 0 14px 0', fontSize: '0.875rem' }}>
                  Flagging expense <strong>{flaggingExpense.expense_number}</strong> (₹
                  {Number(flaggingExpense.amount).toFixed(2)}) will highlight it on the CEO dashboard for review.
                  Ordinary review does NOT trigger another balance deduction.
                </p>

                <div className="form-group">
                  <label>Discrepancy / Review Notes</label>
                  <textarea
                    className="form-textarea"
                    rows={3}
                    placeholder="e.g. GST missing on vendor receipt, or bill amount exceeds standard quote..."
                    value={flagNotes}
                    onChange={(e) => setFlagNotes(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setFlaggingExpense(null)}
                  disabled={submittingFlag}
                >
                  Cancel
                </button>
                <button type="submit" className="btn-primary" disabled={submittingFlag || !flagNotes.trim()}>
                  {submittingFlag ? 'Flagging...' : 'Confirm Flag'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Floating Action Bar per AGENTS.md Standard */}
      <StandardFloatingActionBar
        selectedCount={selectedAccountReqIds.size}
        onClearSelection={() => setSelectedAccountReqIds(new Set())}
      />
    </div>
  );
};
