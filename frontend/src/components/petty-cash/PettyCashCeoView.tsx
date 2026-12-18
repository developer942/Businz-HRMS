// VRM Enterprise HRMS - CEO Petty Cash Management View
import React, { useState } from 'react';
import {
  UserCheck,
  ShieldCheck,
  Clock,
  CheckCircle2,
  XCircle,
  FileText,
  AlertTriangle,
  ArrowRight,
  TrendingDown,
  Layers,
  Search,
  Plus,
  ArrowLeftRight,
} from 'lucide-react';
import type {
  PettyCashAccount,
  PettyCashRequest,
  PettyCashDisbursement,
  PettyCashExpense,
  PettyCashLedgerEntry,
} from '../../types/pettyCash';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import { StandardTablePagination } from '../common/StandardTablePagination';
import { StandardFloatingActionBar } from '../common/StandardFloatingActionBar';
import { pettyCashService } from '../../services/pettyCashService';

interface PettyCashCeoViewProps {
  activeAccount: PettyCashAccount | null;
  requests: PettyCashRequest[];
  allRequests?: PettyCashRequest[];
  disbursements?: PettyCashDisbursement[];
  allDisbursements?: PettyCashDisbursement[];
  expenses: PettyCashExpense[];
  ledger: PettyCashLedgerEntry[];
  isPeriodFiltered?: boolean;
  periodLabel?: string;
  onOpenAssignCustodian: () => void;
  onOpenReconcile: () => void;
  onSelectRequestForApproval: (request: PettyCashRequest) => void;
  onViewProof: (url: string, title: string) => void;
  onRefresh: () => void;
}

export const PettyCashCeoView: React.FC<PettyCashCeoViewProps> = ({
  activeAccount,
  requests,
  allRequests,
  disbursements = [],
  allDisbursements,
  expenses,
  ledger,
  isPeriodFiltered = false,
  periodLabel = 'All Time',
  onOpenAssignCustodian,
  onOpenReconcile,
  onSelectRequestForApproval,
  onViewProof,
  onRefresh,
}) => {
  const [requestFilter, setRequestFilter] = useState<string>('ALL');
  const [expenseSearch, setExpenseSearch] = useState<string>('');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [selectedRequestIds, setSelectedRequestIds] = useState<Set<string>>(new Set());
  const [selectedExpenseIds, setSelectedExpenseIds] = useState<Set<string>>(new Set());

  // Reversal dialog state
  const [selectedExpenseForReversal, setSelectedExpenseForReversal] = useState<PettyCashExpense | null>(null);
  const [reversalReason, setReversalReason] = useState<string>('');
  const [reversing, setReversing] = useState<boolean>(false);
  const [reversalError, setReversalError] = useState<string | null>(null);

  const pendingRequests = (allRequests || requests).filter((r) => r.status === 'PENDING_CEO_APPROVAL');

  const filteredRequests =
    requestFilter === 'PENDING_CEO_APPROVAL'
      ? pendingRequests
      : requests.filter((r) => {
          if (requestFilter === 'ALL') return true;
          return r.status === requestFilter;
        });

  const filteredExpenses = expenses.filter((exp) => {
    if (!expenseSearch.trim()) return true;
    const q = expenseSearch.toLowerCase();
    return (
      exp.expense_number.toLowerCase().includes(q) ||
      exp.reason.toLowerCase().includes(q) ||
      exp.category_name.toLowerCase().includes(q) ||
      exp.custodian_name.toLowerCase().includes(q)
    );
  });

  const paginatedExpenses = (typeof window !== 'undefined' && window.innerWidth <= 1024)
    ? filteredExpenses
    : filteredExpenses.slice(
        (currentPage - 1) * pageSize,
        currentPage * pageSize
      );

  const handleExecuteReversal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedExpenseForReversal || !reversalReason.trim()) {
      setReversalError('A valid audit reason is required for reversing an expense.');
      return;
    }

    try {
      setReversing(true);
      setReversalError(null);
      await pettyCashService.reverseExpense(selectedExpenseForReversal.id, reversalReason.trim());
      setSelectedExpenseForReversal(null);
      setReversalReason('');
      onRefresh();
    } catch (err: any) {
      const msg = typeof err === 'string' ? err : err?.message || 'Failed to reverse expense.';
      setReversalError(typeof msg === 'object' ? JSON.stringify(msg) : String(msg));
    } finally {
      setReversing(false);
    }
  };

  const currentBalance = Number(activeAccount?.current_balance || 0);
  const sourceDisbursements = allDisbursements || disbursements;
  const pendingReceiptDisbursements = sourceDisbursements.filter(
    (d) =>
      !d.is_credited &&
      (d.status === 'DISBURSED' || d.status === 'PENDING_RECEIPT') &&
      (!activeAccount || d.account_id === activeAccount.id)
  );
  const pendingReceiptAmount =
    pendingReceiptDisbursements.length > 0
      ? pendingReceiptDisbursements.reduce((sum, d) => sum + Number(d.disbursed_amount || 0), 0)
      : Number(activeAccount?.pending_receipt_amount || 0);
  const pendingReceiptCount =
    pendingReceiptDisbursements.length > 0
      ? pendingReceiptDisbursements.length
      : Number(activeAccount?.pending_receipt_count || 0);

  // Only count CONFIRMED / ledger-credited disbursements so Total Allocated reconciles with Available Petty Cash
  const computedTotalReceived =
    disbursements.length > 0
      ? disbursements
          .filter((d) => d.status === 'CONFIRMED' || d.is_credited === true)
          .reduce((sum, d) => sum + Number(d.disbursed_amount || 0), 0)
      : ledger
          .filter((l) => l.transaction_type === 'CASH_DISBURSEMENT_CREDIT')
          .reduce((sum, l) => sum + Number(l.credit_amount || 0), 0);

  const totalReceived = isPeriodFiltered
    ? computedTotalReceived
    : activeAccount?.total_cash_received != null
    ? Number(activeAccount.total_cash_received)
    : computedTotalReceived;

  const computedTotalSpent = expenses
    .filter((e) => !e.is_reversed && e.status !== 'REVERSED')
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);
  const totalSpent = isPeriodFiltered
    ? computedTotalSpent
    : activeAccount?.total_spent != null
    ? Number(activeAccount.total_spent)
    : computedTotalSpent;
  const isLowBalance =
    activeAccount &&
    currentBalance <= Number(activeAccount.low_balance_threshold || 1000);
  const projectedBalanceAfterReceipt = currentBalance + pendingReceiptAmount;

  return (
    <div>
      {/* Pending Custodian Receipt Notice */}
      {pendingReceiptCount > 0 && pendingReceiptAmount > 0 && (
        <div
          className="action-prompt-card"
          style={{ marginBottom: isLowBalance ? '12px' : '20px', padding: '12px 16px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1 }}>
            <Clock size={18} color="#0E7490" style={{ flexShrink: 0 }} />
            <span style={{ fontSize: '0.86rem', color: '#155E75', lineHeight: 1.45 }}>
              <strong>Pending Custodian Receipt ({pendingReceiptCount}):</strong> ₹
              {pendingReceiptAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })} has been disbursed by
              Accounts and is awaiting receipt confirmation from{' '}
              <strong>{activeAccount?.custodian_name || 'the assigned custodian'}</strong>. Available Petty Cash will
              update to{' '}
              <strong>
                ₹{projectedBalanceAfterReceipt.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </strong>{' '}
              once confirmed.
            </span>
          </div>
        </div>
      )}

      {/* Low Balance Warning Banner */}
      {isLowBalance && (
        <div className="low-balance-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertTriangle size={18} />
            <span>
              <strong>Low Petty Cash Alert:</strong> Confirmed balance (₹
              {currentBalance.toLocaleString('en-IN', { minimumFractionDigits: 2 })}) is below the threshold (₹
              {Number(activeAccount.low_balance_threshold).toLocaleString('en-IN', { minimumFractionDigits: 2 })}).{' '}
              {pendingReceiptAmount > 0
                ? `₹${pendingReceiptAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })} in disbursed funds is awaiting custodian receipt confirmation.`
                : 'Fund replenishment may be required soon.'}
            </span>
          </div>
        </div>
      )}

      {/* CEO Executive KPI Cards - Standardized to Leave Management System Style */}
      <div className="kpi-grid" style={{ marginBottom: '20px' }}>
        <div 
          className="kpi-card"
          style={{ 
            border: '1px solid #E7ECF3',
            boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
            backgroundColor: '#FFFFFF',
            transition: 'all 0.2s ease',
          }}
          title={`Custodian: ${activeAccount ? activeAccount.custodian_name : 'No custodian assigned'}`}
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>AVAILABLE PETTY CASH</span>
            <div className="kpi-icon-wrapper" style={{ color: '#0E7490' }}><Layers size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: '#0E7490' }}>
              ₹{currentBalance.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
            </div>
            {pendingReceiptAmount > 0 && (
              <div style={{ fontSize: '0.74rem', fontWeight: 600, color: '#0E7490', marginTop: '4px' }}>
                + ₹{pendingReceiptAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })} pending receipt ({pendingReceiptCount})
              </div>
            )}
          </div>
        </div>

        <div 
          className="kpi-card"
          onClick={() => setRequestFilter(prev => prev === 'PENDING_CEO_APPROVAL' ? 'ALL' : 'PENDING_CEO_APPROVAL')}
          style={{ 
            cursor: 'pointer',
            border: requestFilter === 'PENDING_CEO_APPROVAL' ? '2px solid #F59E0B' : '1px solid #E7ECF3',
            boxShadow: requestFilter === 'PENDING_CEO_APPROVAL' ? '0 4px 14px rgba(245,158,11,0.15)' : '0 1px 3px rgba(0,0,0,0.03)',
            backgroundColor: requestFilter === 'PENDING_CEO_APPROVAL' ? '#FFFBEB' : '#FFFFFF',
            transition: 'all 0.2s ease',
          }}
          title="Click to filter by Pending CEO Approvals"
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: requestFilter === 'PENDING_CEO_APPROVAL' ? '#B45309' : '#64748B' }}>PENDING CEO APPROVALS</span>
            <div className="kpi-icon-wrapper amber" style={{ color: '#D97706' }}><Clock size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: '#D97706' }}>
              {pendingRequests.length}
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
          title="Confirmed & credited petty cash allocations"
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>
              {isPeriodFiltered ? `ALLOCATED (${periodLabel.toUpperCase()})` : 'TOTAL ALLOCATED TO DATE'}
            </span>
            <div className="kpi-icon-wrapper emerald" style={{ color: '#10B981' }}><ShieldCheck size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: '#059669' }}>
              ₹{totalReceived.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
            </div>
            {pendingReceiptAmount > 0 && (
              <div style={{ fontSize: '0.74rem', fontWeight: 600, color: '#D97706', marginTop: '4px' }}>
                ₹{pendingReceiptAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })} awaiting receipt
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
          title="Verified daily operational expenses"
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>
              {isPeriodFiltered ? `SPENT (${periodLabel.toUpperCase()})` : 'TOTAL SPENT & VOUCHERED'}
            </span>
            <div className="kpi-icon-wrapper rose" style={{ color: '#EF4444' }}><TrendingDown size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: '#DC2626' }}>
              ₹{totalSpent.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
            </div>
          </div>
        </div>
      </div>

      {/* Custodian Management Card */}
      <div className="petty-cash-section-card">
        <div className="section-card-header">
          <h3 className="section-card-title">
            <UserCheck size={20} color="var(--color-primary-blue)" />
            Petty Cash Custodian Stewardship
          </h3>

          <div style={{ display: 'flex', gap: '10px' }}>
            {activeAccount && (
              <button className="btn-secondary" onClick={onOpenReconcile}>
                <ArrowLeftRight size={16} /> Reassign with Reconciliation
              </button>
            )}
          </div>
        </div>

        {activeAccount ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '16px',
              padding: '16px',
              background: '#F8FAFC',
              borderRadius: '12px',
              border: '1px solid var(--color-border)',
            }}
          >
            <div>
              <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)', fontWeight: 600 }}>
                ASSIGNED STEWARD
              </div>
              <div style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>
                {activeAccount.custodian_name}
              </div>
              <div style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>
                Employee ID: {activeAccount.custodian_employee_id} • Assigned on: {formatDateDDMMYYYY(activeAccount.assignment_date)}
              </div>
            </div>

            <div style={{ textAlign: 'right' }}>
              <span className="status-pill success">ACTIVE STEWARDSHIP</span>
              <div style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', marginTop: '4px' }}>
                Low Balance Alert: ₹{Number(activeAccount.low_balance_threshold).toFixed(2)}
              </div>
            </div>
          </div>
        ) : (
          <div style={{ textAlign: 'center', padding: '30px', color: 'var(--color-text-secondary)' }}>
            <p style={{ margin: '0 0 12px 0' }}>No employee is currently assigned as Petty Cash Custodian.</p>
            <button className="btn-primary btn-sm" onClick={onOpenAssignCustodian}>
              <Plus size={14} /> Assign Employee
            </button>
          </div>
        )}
      </div>

      {/* Pending CEO Approvals Table */}
      <div className="petty-cash-section-card">
        <div className="section-card-header">
          <h3 className="section-card-title">
            <Clock size={20} color="var(--color-primary-blue)" />
            Petty Cash Fund Requests
            {pendingRequests.length > 0 && <span className="tab-badge">{pendingRequests.length} Pending</span>}
          </h3>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <select
              className="petty-cash-select"
              style={{ height: '36px' }}
              value={requestFilter}
              onChange={(e) => setRequestFilter(e.target.value)}
            >
              <option value="ALL">All Statuses</option>
              <option value="PENDING_CEO_APPROVAL">Pending CEO Approval</option>
              <option value="APPROVED_BY_CEO">Approved by CEO</option>
              <option value="DISBURSED_PENDING_RECEIPT">Disbursed (Pending Receipt)</option>
              <option value="COMPLETED">Completed</option>
              <option value="REJECTED_BY_CEO">Rejected</option>
            </select>
          </div>
        </div>

        <div className="petty-cash-table-wrapper">
          <table className="petty-cash-table">
            <thead>
              <tr>
                <th className="web-only-col" style={{ width: '40px', minWidth: '40px', textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    checked={filteredRequests.length > 0 && filteredRequests.every((r) => selectedRequestIds.has(r.id))}
                    onChange={() => {
                      if (filteredRequests.length > 0 && filteredRequests.every((r) => selectedRequestIds.has(r.id))) {
                        setSelectedRequestIds(new Set());
                      } else {
                        setSelectedRequestIds(new Set(filteredRequests.map((r) => r.id)));
                      }
                    }}
                    style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px' }}
                    aria-label="Select all requests"
                  />
                </th>
                <th className="web-only-col" style={{ width: '45px', minWidth: '45px', textAlign: 'center' }}>#</th>
                <th>Request #</th>
                <th>Custodian Employee</th>
                <th>Date</th>
                <th>Purpose</th>
                <th style={{ textAlign: 'right' }}>Requested Amount (₹)</th>
                <th>Proof</th>
                <th>Status</th>
                <th style={{ textAlign: 'center' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredRequests.length === 0 ? (
                <tr>
                  <td colSpan={10} style={{ textAlign: 'center', padding: '36px', color: 'var(--color-text-secondary)' }}>
                    No fund requests found.
                  </td>
                </tr>
              ) : (
                filteredRequests.map((req, index) => {
                  const isSelected = selectedRequestIds.has(req.id);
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
                            const next = new Set(selectedRequestIds);
                            if (next.has(req.id)) next.delete(req.id);
                            else next.add(req.id);
                            setSelectedRequestIds(next);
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
                    <td>{req.request_date}</td>
                    <td style={{ maxWidth: '240px' }}>{req.purpose}</td>
                    <td style={{ textAlign: 'right', fontWeight: 800 }}>
                      ₹{Number(req.requested_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </td>
                    <td>
                      {req.supporting_document_url ? (
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          onClick={() => onViewProof(req.supporting_document_url!, 'Requisition Proof')}
                        >
                          <FileText size={12} /> View
                        </button>
                      ) : (
                        <span style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem' }}>None</span>
                      )}
                    </td>
                    <td>
                      <span
                        className={`status-pill ${
                          req.status === 'PENDING_CEO_APPROVAL'
                            ? 'warning'
                            : req.status === 'APPROVED_BY_CEO'
                            ? 'info'
                            : req.status === 'COMPLETED'
                            ? 'success'
                            : req.status === 'REJECTED_BY_CEO'
                            ? 'danger'
                            : 'neutral'
                        }`}
                      >
                        {req.status.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      {req.status === 'PENDING_CEO_APPROVAL' ? (
                        <button
                          className="btn-primary btn-sm"
                          onClick={() => onSelectRequestForApproval(req)}
                        >
                          Review & Decide
                        </button>
                      ) : (
                        <span style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>
                          {req.ceo_remarks || 'Decided'}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Daily Expenses Oversight Table with Authorized Reversals */}
      <div className="petty-cash-section-card">
        <div className="section-card-header">
          <h3 className="section-card-title">
            <TrendingDown size={20} color="var(--color-primary-blue)" />
            Custodian Daily Expenses Audit Log
          </h3>

          <div style={{ position: 'relative', width: '260px' }}>
            <Search
              size={14}
              style={{
                position: 'absolute',
                left: '10px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--color-text-secondary)',
              }}
            />
            <input
              type="text"
              placeholder="Search expenses, category..."
              className="petty-cash-input"
              style={{ width: '100%', paddingLeft: '32px', height: '36px' }}
              value={expenseSearch}
              onChange={(e) => {
                setExpenseSearch(e.target.value);
                setCurrentPage(1);
              }}
            />
          </div>
        </div>

        <div className="petty-cash-table-wrapper">
          <table className="petty-cash-table">
            <thead>
              <tr>
                <th className="web-only-col" style={{ width: '40px', minWidth: '40px', textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    checked={paginatedExpenses.length > 0 && paginatedExpenses.every((exp) => selectedExpenseIds.has(exp.id))}
                    onChange={() => {
                      if (paginatedExpenses.length > 0 && paginatedExpenses.every((exp) => selectedExpenseIds.has(exp.id))) {
                        setSelectedExpenseIds(new Set());
                      } else {
                        setSelectedExpenseIds(new Set(paginatedExpenses.map((exp) => exp.id)));
                      }
                    }}
                    style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px' }}
                    aria-label="Select all expenses"
                  />
                </th>
                <th className="web-only-col" style={{ width: '45px', minWidth: '45px', textAlign: 'center' }}>#</th>
                <th>Expense #</th>
                <th>Date</th>
                <th>Category</th>
                <th>Reason / Vendor</th>
                <th style={{ textAlign: 'right' }}>Amount (₹)</th>
                <th>Receipt Proof</th>
                <th>Status</th>
                <th style={{ textAlign: 'center' }}>Audit Action</th>
              </tr>
            </thead>
            <tbody>
              {paginatedExpenses.length === 0 ? (
                <tr>
                  <td colSpan={10} style={{ textAlign: 'center', padding: '36px', color: 'var(--color-text-secondary)' }}>
                    No daily expenses recorded yet.
                  </td>
                </tr>
              ) : (
                paginatedExpenses.map((exp, index) => {
                  const isSelected = selectedExpenseIds.has(exp.id);
                  const serialNo = (currentPage - 1) * pageSize + index + 1;
                  return (
                    <tr
                      key={exp.id}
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
                            const next = new Set(selectedExpenseIds);
                            if (next.has(exp.id)) next.delete(exp.id);
                            else next.add(exp.id);
                            setSelectedExpenseIds(next);
                          }}
                          style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px' }}
                          aria-label={`Select expense ${exp.expense_number}`}
                        />
                      </td>
                      <td className="web-only-col" style={{ textAlign: 'center', verticalAlign: 'middle', width: '45px', color: '#0E7490', fontWeight: 700, fontSize: '0.82rem' }}>
                        {serialNo}
                      </td>
                      <td style={{ fontWeight: 700, fontFamily: 'monospace' }}>{exp.expense_number}</td>
                    <td>{formatDateDDMMYYYY(exp.expense_date)}</td>
                    <td>
                      <span className="status-pill neutral">{exp.category_name}</span>
                    </td>
                    <td style={{ maxWidth: '260px' }}>
                      <div style={{ fontWeight: 600, color: '#1E293B' }}>{exp.reason}</div>
                      {exp.is_reversed && exp.reversal_reason && (
                        <div style={{ marginTop: '4px', fontSize: '0.74rem', color: '#B91C1C', backgroundColor: '#FEF2F2', padding: '2px 6px', borderRadius: '4px', border: '1px solid #FECACA', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <AlertTriangle size={11} /> <strong>CEO Reversal Reason:</strong> {exp.reversal_reason}
                        </div>
                      )}
                    </td>
                    <td style={{ textAlign: 'right', fontWeight: 800, color: exp.is_reversed ? '#94A3B8' : '#B91C1C' }}>
                      {exp.is_reversed ? <del>₹{Number(exp.amount).toFixed(2)}</del> : `₹${Number(exp.amount).toFixed(2)}`}
                    </td>
                    <td>
                      {exp.bill_attachment_url ? (
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          onClick={() => onViewProof(exp.bill_attachment_url!, `Expense Proof - ${exp.expense_number}`)}
                        >
                          <FileText size={12} /> View Bill
                        </button>
                      ) : (
                        <span style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem' }}>No proof</span>
                      )}
                    </td>
                    <td>
                      {exp.is_reversed ? (
                        <span className="status-pill danger" title={exp.reversal_reason}>
                          REVERSED
                        </span>
                      ) : (
                        <span className="status-pill success">VERIFIED</span>
                      )}
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      {!exp.is_reversed ? (
                        <button
                          className="btn-secondary btn-sm"
                          style={{ color: '#EF4444', borderColor: '#FCA5A5' }}
                          onClick={() => {
                            setSelectedExpenseForReversal(exp);
                            setReversalReason('');
                            setReversalError(null);
                          }}
                        >
                          Reverse & Restore
                        </button>
                      ) : (
                        <span style={{ fontSize: '0.76rem', color: '#94A3B8', fontWeight: 600 }}>
                          Reversed & Restored
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
            </tbody>
          </table>
        </div>

        <StandardTablePagination
          currentPage={currentPage}
          totalEntries={filteredExpenses.length}
          pageSize={pageSize}
          onPageChange={setCurrentPage}
          onPageSizeChange={(sz) => {
            setPageSize(sz);
            setCurrentPage(1);
          }}
          pageSizeOptions={[5, 10]}
        />
      </div>

      {/* Authorized Reversal Modal */}
      {selectedExpenseForReversal && (
        <div className="petty-cash-modal-overlay" onClick={() => setSelectedExpenseForReversal(null)}>
          <div className="petty-cash-modal" style={{ maxWidth: '520px' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title" style={{ color: '#EF4444' }}>
                <AlertTriangle size={20} />
                Authorize Expense Reversal
              </h3>
              <button className="modal-close-btn" onClick={() => setSelectedExpenseForReversal(null)}>
                ✕
              </button>
            </div>

            <form onSubmit={handleExecuteReversal}>
              <div className="modal-body">
                {reversalError && (
                  <div
                    style={{
                      background: '#FEE2E2',
                      border: '1px solid #FCA5A5',
                      color: '#991B1B',
                      borderRadius: '10px',
                      padding: '10px 14px',
                      fontSize: '0.85rem',
                      marginBottom: '16px',
                    }}
                  >
                    {reversalError}
                  </div>
                )}

                <p style={{ margin: '0 0 14px 0', fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
                  You are reversing expense{' '}
                  <strong>{selectedExpenseForReversal.expense_number}</strong> of{' '}
                  <strong style={{ color: '#B91C1C' }}>
                    ₹{Number(selectedExpenseForReversal.amount).toFixed(2)}
                  </strong>
                  . As per financial audit compliance, this will write an immutable reversal credit entry into the
                  ledger and restore the funds to the custodian balance. Historical entries will remain intact.
                </p>

                <div className="form-group">
                  <label>
                    Mandatory Audit Reversal Reason <span className="required">*</span>
                  </label>
                  <textarea
                    className="form-textarea"
                    rows={3}
                    placeholder="e.g. Duplicate bill submission or erroneous amount entered by custodian..."
                    value={reversalReason}
                    onChange={(e) => setReversalReason(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setSelectedExpenseForReversal(null)}
                  disabled={reversing}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-danger"
                  disabled={reversing || !reversalReason.trim()}
                >
                  {reversing ? 'Reversing...' : 'Confirm Audited Reversal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Floating Action Bar per AGENTS.md Standard */}
      <StandardFloatingActionBar
        selectedCount={selectedRequestIds.size + selectedExpenseIds.size}
        onClearSelection={() => {
          setSelectedRequestIds(new Set());
          setSelectedExpenseIds(new Set());
        }}
      />
    </div>
  );
};
