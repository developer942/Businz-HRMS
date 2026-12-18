// VRM Enterprise HRMS - Assigned Petty Cash Custodian Dashboard View
import React, { useState } from 'react';
import {
  Wallet,
  Send,
  ShieldCheck,
  TrendingDown,
  Clock,
  CheckCircle2,
  AlertTriangle,
  FileText,
  Search,
  BellRing,
  ArrowRight,
  RotateCcw,
  X,
} from 'lucide-react';
import { pettyCashService } from '../../services/pettyCashService';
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
import { ExportDropdown } from '../common/ExportDropdown';
import { downloadCSV, downloadExcel, downloadPDF, ExportColumn } from '../../utils/exportUtils';

interface PettyCashCustodianViewProps {
  activeAccount: PettyCashAccount | null;
  requests: PettyCashRequest[];
  allRequests?: PettyCashRequest[];
  disbursements: PettyCashDisbursement[];
  allDisbursements?: PettyCashDisbursement[];
  expenses: PettyCashExpense[];
  ledger: PettyCashLedgerEntry[];
  isPeriodFiltered?: boolean;
  periodLabel?: string;
  onOpenRequestModal: () => void;
  onOpenAddExpenseModal: () => void;
  onOpenConfirmReceiptModal: (disbursement: PettyCashDisbursement) => void;
  onViewProof: (url: string, title: string) => void;
  onRefresh: () => void;
}

export const PettyCashCustodianView: React.FC<PettyCashCustodianViewProps> = ({
  activeAccount,
  requests,
  allRequests,
  disbursements,
  allDisbursements,
  expenses,
  ledger,
  isPeriodFiltered = false,
  periodLabel = 'All Time',
  onOpenRequestModal,
  onOpenAddExpenseModal,
  onOpenConfirmReceiptModal,
  onViewProof,
  onRefresh,
}) => {
  const [activeTab, setActiveTab] = useState<'EXPENSES' | 'REQUESTS'>('EXPENSES');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Row selection state for VRM design system table
  const [selectedExpenseIds, setSelectedExpenseIds] = useState<Set<string>>(new Set());
  const [selectedReqIds, setSelectedReqIds] = useState<Set<string>>(new Set());

  // Resubmit Reversed Expense State
  const [selectedExpenseForResubmit, setSelectedExpenseForResubmit] = useState<PettyCashExpense | null>(null);
  const [resubmitReason, setResubmitReason] = useState<string>('');
  const [resubmitFile, setResubmitFile] = useState<File | null>(null);
  const [resubmitting, setResubmitting] = useState<boolean>(false);
  const [resubmitError, setResubmitError] = useState<string | null>(null);

  const handleOpenResubmitModal = (expense: PettyCashExpense) => {
    setSelectedExpenseForResubmit(expense);
    setResubmitReason('');
    setResubmitFile(null);
    setResubmitError(null);
  };

  const handleResubmitExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedExpenseForResubmit) return;

    if (!resubmitReason.trim() || resubmitReason.trim().length < 3) {
      setResubmitError('Please provide a valid, detailed business reason (at least 3 characters).');
      return;
    }

    if (currentBalance < Number(selectedExpenseForResubmit.amount)) {
      setResubmitError(`Insufficient available balance (₹${currentBalance.toFixed(2)}) to resubmit expense of ₹${Number(selectedExpenseForResubmit.amount).toFixed(2)}.`);
      return;
    }

    setResubmitting(true);
    setResubmitError(null);

    try {
      let attachmentUrl = selectedExpenseForResubmit.bill_attachment_url;
      if (resubmitFile) {
        const uploadRes = await pettyCashService.uploadAttachment(resubmitFile, 'EXPENSE');
        if (uploadRes?.fileUrl) {
          attachmentUrl = uploadRes.fileUrl;
        }
      }

      await pettyCashService.resubmitExpense(selectedExpenseForResubmit.id, {
        reason: resubmitReason.trim(),
        billAttachmentUrl: attachmentUrl,
        paymentMode: selectedExpenseForResubmit.payment_mode,
      });

      setSelectedExpenseForResubmit(null);
      setResubmitReason('');
      setResubmitFile(null);
      onRefresh();
    } catch (err: any) {
      setResubmitError(err?.message || 'Failed to resubmit expense. Please check balance and try again.');
    } finally {
      setResubmitting(false);
    }
  };

  const currentBalance = Number(activeAccount?.current_balance || 0);

  // Only count CONFIRMED / ledger-credited disbursements so Total Cash Received matches Available Petty Cash
  const computedTotalReceived = disbursements
    .filter((d) => d.status === 'CONFIRMED' || d.is_credited === true)
    .reduce((sum, d) => sum + Number(d.disbursed_amount || 0), 0);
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
  const lowThreshold = Number(activeAccount?.low_balance_threshold || 1000);
  const isLowBalance = activeAccount && currentBalance <= lowThreshold;

  // Check for ALL unconfirmed disbursements pending receipt confirmation (never hidden by calendar filter)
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

  const pendingRequestsCount = (allRequests || requests).filter(
    (r) => r.status === 'PENDING_CEO_APPROVAL'
  ).length;

  const filteredExpenses = expenses.filter((e) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      e.expense_number.toLowerCase().includes(q) ||
      e.category_name.toLowerCase().includes(q) ||
      e.reason.toLowerCase().includes(q)
    );
  });

  const paginatedExpenses = (typeof window !== 'undefined' && window.innerWidth <= 1024)
    ? filteredExpenses
    : filteredExpenses.slice(
        (currentPage - 1) * pageSize,
        currentPage * pageSize
      );

  const paginatedRequests = (typeof window !== 'undefined' && window.innerWidth <= 1024)
    ? requests
    : requests.slice(
        (currentPage - 1) * pageSize,
        currentPage * pageSize
      );

  const expenseExportColumns: ExportColumn[] = [
    { label: 'Expense #', key: 'expense_number' },
    { label: 'Date', key: 'expense_date_formatted' },
    { label: 'Category', key: 'category_name' },
    { label: 'Reason / Description', key: 'reason' },
    { label: 'Payment Mode', key: 'payment_mode' },
    { label: 'Amount (₹)', key: 'amount_formatted' },
    { label: 'Status', key: 'status' },
  ];

  const requestExportColumns: ExportColumn[] = [
    { label: 'Request #', key: 'request_number' },
    { label: 'Date', key: 'request_date' },
    { label: 'Purpose', key: 'purpose' },
    { label: 'Requested Amount (₹)', key: 'requested_amount_formatted' },
    { label: 'Approved Amount (₹)', key: 'approved_amount_formatted' },
    { label: 'Status', key: 'status' },
    { label: 'CEO Remarks', key: 'ceo_remarks' },
  ];

  const handleExportCSV = () => {
    if (activeTab === 'EXPENSES') {
      const data = filteredExpenses.map(e => ({
        ...e,
        expense_date_formatted: formatDateDDMMYYYY(e.expense_date),
        amount_formatted: Number(e.amount || 0).toFixed(2),
      }));
      downloadCSV(data, `Petty_Cash_Daily_Expenses_${new Date().toISOString().slice(0, 10)}`, expenseExportColumns);
    } else {
      const data = requests.map(r => ({
        ...r,
        requested_amount_formatted: Number(r.requested_amount || 0).toFixed(2),
        approved_amount_formatted: r.approved_amount ? Number(r.approved_amount).toFixed(2) : '-',
        ceo_remarks: r.ceo_remarks || '-',
      }));
      downloadCSV(data, `Petty_Cash_Requests_${new Date().toISOString().slice(0, 10)}`, requestExportColumns);
    }
  };

  const handleExportExcel = () => {
    if (activeTab === 'EXPENSES') {
      const data = filteredExpenses.map(e => ({
        ...e,
        expense_date_formatted: formatDateDDMMYYYY(e.expense_date),
        amount_formatted: Number(e.amount || 0).toFixed(2),
      }));
      downloadExcel(data, `Petty_Cash_Daily_Expenses_${new Date().toISOString().slice(0, 10)}`, expenseExportColumns);
    } else {
      const data = requests.map(r => ({
        ...r,
        requested_amount_formatted: Number(r.requested_amount || 0).toFixed(2),
        approved_amount_formatted: r.approved_amount ? Number(r.approved_amount).toFixed(2) : '-',
        ceo_remarks: r.ceo_remarks || '-',
      }));
      downloadExcel(data, `Petty_Cash_Requests_${new Date().toISOString().slice(0, 10)}`, requestExportColumns);
    }
  };

  const handleExportPDF = () => {
    if (activeTab === 'EXPENSES') {
      const data = filteredExpenses.map(e => ({
        ...e,
        expense_date_formatted: formatDateDDMMYYYY(e.expense_date),
        amount_formatted: Number(e.amount || 0).toFixed(2),
      }));
      downloadPDF(data, 'Petty Cash Daily Expenses Register', `Petty_Cash_Daily_Expenses_${new Date().toISOString().slice(0, 10)}`, expenseExportColumns);
    } else {
      const data = requests.map(r => ({
        ...r,
        requested_amount_formatted: Number(r.requested_amount || 0).toFixed(2),
        approved_amount_formatted: r.approved_amount ? Number(r.approved_amount).toFixed(2) : '-',
        ceo_remarks: r.ceo_remarks || '-',
      }));
      downloadPDF(data, 'Petty Cash Fund Requisition History', `Petty_Cash_Requests_${new Date().toISOString().slice(0, 10)}`, requestExportColumns);
    }
  };

  return (
    <div>
      {/* Pending Cash Receipt Action Banner */}
      {pendingReceiptDisbursements.length > 0 && (
        <div
          className="action-prompt-card"
          style={{ flexDirection: 'column', alignItems: 'stretch', gap: '12px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
            <div className="action-prompt-left">
              <div
                style={{
                  width: '42px',
                  height: '42px',
                  borderRadius: '50%',
                  background: '#0E7490',
                  color: '#FFFFFF',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <BellRing size={22} />
              </div>
              <div className="action-prompt-text">
                <h4>
                  {pendingReceiptDisbursements.length === 1
                    ? 'Accounts Cash Disbursement Ready for Confirmation!'
                    : `${pendingReceiptDisbursements.length} Cash Disbursements Ready for Confirmation (Total ₹${pendingReceiptAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })})`}
                </h4>
                <p>
                  Confirm receipt below to immediately credit your Available Petty Cash balance.
                </p>
              </div>
            </div>
            {pendingReceiptDisbursements.length === 1 && (
              <button
                className="btn-primary"
                onClick={() => onOpenConfirmReceiptModal(pendingReceiptDisbursements[0])}
              >
                <ShieldCheck size={16} /> Confirm Receipt Now
              </button>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {pendingReceiptDisbursements.map((disb) => (
              <div
                key={disb.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '10px',
                  background: '#FFFFFF',
                  border: '1px solid #CFFAFE',
                  borderRadius: '10px',
                  padding: '10px 14px',
                }}
              >
                <div style={{ fontSize: '0.84rem', color: '#1E293B' }}>
                  <strong style={{ color: '#0E7490' }}>{disb.disbursement_number}</strong> •{' '}
                  <strong>
                    ₹{Number(disb.disbursed_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </strong>{' '}
                  via {disb.payment_mode} (Ref: {disb.payment_reference}) • {formatDateDDMMYYYY(disb.payment_date)}
                </div>
                {pendingReceiptDisbursements.length > 1 && (
                  <button
                    className="btn-primary"
                    style={{ padding: '6px 12px', fontSize: '0.8rem' }}
                    onClick={() => onOpenConfirmReceiptModal(disb)}
                  >
                    <ShieldCheck size={14} /> Confirm Receipt
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Low Balance Warning */}
      {isLowBalance && (
        <div className="low-balance-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertTriangle size={18} />
            <span>
              <strong>Low Petty Cash Balance:</strong> Confirmed available cash (₹
              {currentBalance.toLocaleString('en-IN', { minimumFractionDigits: 2 })}) is below your alert threshold of
              ₹{lowThreshold.toLocaleString('en-IN', { minimumFractionDigits: 2 })}.{' '}
              {pendingReceiptAmount > 0
                ? `Confirm the pending receipt above to add ₹${pendingReceiptAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}.`
                : 'Consider requesting replenishment.'}
            </span>
          </div>
          <button className="btn-secondary btn-sm" onClick={onOpenRequestModal}>
            <Send size={12} /> Request Funds
          </button>
        </div>
      )}

      {/* Hero Balance & Custodian Metrics - Standardized to Leave Management System Style */}
      <div className="kpi-grid" style={{ marginBottom: '20px' }}>
        <div 
          className="kpi-card"
          style={{ 
            border: '1px solid #E7ECF3',
            boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
            backgroundColor: '#FFFFFF',
            transition: 'all 0.2s ease',
          }}
          title="Ready for daily operational expenses"
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>AVAILABLE PETTY CASH</span>
            <div className="kpi-icon-wrapper" style={{ color: '#0E7490' }}><Wallet size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: '#0E7490' }}>
              ₹{currentBalance.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
            </div>
            {pendingReceiptAmount > 0 && (
              <div style={{ fontSize: '0.74rem', fontWeight: 600, color: '#0E7490', marginTop: '4px' }}>
                + ₹{pendingReceiptAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })} pending confirmation ({pendingReceiptDisbursements.length})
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
          title="All confirmed disbursements credited to wallet"
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: '#64748B' }}>
              {isPeriodFiltered ? `CASH RECEIVED (${periodLabel.toUpperCase()})` : 'TOTAL CASH RECEIVED'}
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
          title="Recorded daily expenses"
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

        <div 
          className="kpi-card"
          onClick={() => {
            setActiveTab('REQUESTS');
            setCurrentPage(1);
          }}
          style={{ 
            cursor: 'pointer',
            border: activeTab === 'REQUESTS' ? '2px solid #F59E0B' : '1px solid #E7ECF3',
            boxShadow: activeTab === 'REQUESTS' ? '0 4px 14px rgba(245,158,11,0.15)' : '0 1px 3px rgba(0,0,0,0.03)',
            backgroundColor: activeTab === 'REQUESTS' ? '#FFFBEB' : '#FFFFFF',
            transition: 'all 0.2s ease',
          }}
          title="Click to view Fund Requests under CEO review"
        >
          <div className="kpi-card-header">
            <span style={{ fontWeight: 700, color: activeTab === 'REQUESTS' ? '#B45309' : '#64748B' }}>PENDING CEO REQUESTS</span>
            <div className="kpi-icon-wrapper amber" style={{ color: '#D97706' }}><Clock size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value" style={{ color: '#D97706' }}>
              {pendingRequestsCount}
            </div>
          </div>
        </div>
      </div>

      {/* Main Operations Section Card */}
      <div className="petty-cash-section-card">
        <div className="section-card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div className="petty-cash-tabs-wrapper" style={{ display: 'flex', gap: '8px', overflowX: 'auto', WebkitOverflowScrolling: 'touch', maxWidth: '100%', scrollbarWidth: 'none', paddingBottom: '2px' }}>
            <button
              className={`petty-cash-tab-btn ${activeTab === 'EXPENSES' ? 'active' : ''}`}
              onClick={() => {
                setActiveTab('EXPENSES');
                setCurrentPage(1);
              }}
            >
              Daily Expenses ({expenses.length})
            </button>
            <button
              className={`petty-cash-tab-btn ${activeTab === 'REQUESTS' ? 'active' : ''}`}
              onClick={() => {
                setActiveTab('REQUESTS');
                setCurrentPage(1);
              }}
            >
              Fund Requisition History ({requests.length})
            </button>
          </div>

          <div className="petty-cash-header-actions" style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <ExportDropdown
              onExportExcel={handleExportExcel}
              onExportPDF={handleExportPDF}
              onExportCSV={handleExportCSV}
              label="Download"
              variant="secondary"
            />
          </div>
        </div>

        {activeTab === 'EXPENSES' ? (
          <div>
            <div className="section-filters-bar">
              <div style={{ position: 'relative', flex: 1, maxWidth: '300px' }}>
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
                  placeholder="Search expenses, reason..."
                  className="petty-cash-input"
                  style={{ width: '100%', paddingLeft: '32px', height: '36px' }}
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setCurrentPage(1);
                  }}
                />
              </div>
            </div>

            <div className="petty-cash-table-wrapper">
              <table className="petty-cash-table">
                <thead>
                  <tr>
                    <th className="web-only-col" style={{ width: '40px', textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        style={{ accentColor: '#0E7490', cursor: 'pointer' }}
                        checked={paginatedExpenses.length > 0 && paginatedExpenses.every((exp) => selectedExpenseIds.has(exp.id))}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedExpenseIds(new Set([...selectedExpenseIds, ...paginatedExpenses.map((exp) => exp.id)]));
                          } else {
                            const newSet = new Set(selectedExpenseIds);
                            paginatedExpenses.forEach((exp) => newSet.delete(exp.id));
                            setSelectedExpenseIds(newSet);
                          }
                        }}
                      />
                    </th>
                    <th className="web-only-col" style={{ width: '45px', textAlign: 'center', color: '#64748B', fontWeight: 600 }}>#</th>
                    <th>Expense #</th>
                    <th>Date</th>
                    <th>Category</th>
                    <th>Reason / Vendor Description</th>
                    <th>Payment Mode</th>
                    <th style={{ textAlign: 'right' }}>Amount (₹)</th>
                    <th>Bill Proof</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'center' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedExpenses.length === 0 ? (
                    <tr>
                      <td colSpan={11} style={{ textAlign: 'center', padding: '36px', color: 'var(--color-text-secondary)' }}>
                        No daily expenses recorded yet. Click <strong>"+ Add Daily Expense"</strong> above to record an expense.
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
                        }}
                      >
                        <td className="web-only-col" style={{ textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            style={{ accentColor: '#0E7490', cursor: 'pointer' }}
                            checked={isSelected}
                            onChange={(e) => {
                              const newSet = new Set(selectedExpenseIds);
                              if (e.target.checked) newSet.add(exp.id);
                              else newSet.delete(exp.id);
                              setSelectedExpenseIds(newSet);
                            }}
                          />
                        </td>
                        <td className="web-only-col" style={{ textAlign: 'center', color: '#64748B', fontWeight: 600, fontSize: '0.85rem' }}>
                          {serialNo}
                        </td>
                        <td style={{ fontWeight: 700, fontFamily: 'monospace' }}>{exp.expense_number}</td>
                        <td>{formatDateDDMMYYYY(exp.expense_date)}</td>
                        <td>
                          <span className="status-pill neutral">{exp.category_name}</span>
                        </td>
                        <td style={{ maxWidth: '280px' }}>
                          <div style={{ fontWeight: 600, color: '#1E293B' }}>{exp.reason}</div>
                          {exp.is_reversed && exp.reversal_reason && (
                            <div style={{ marginTop: '4px', fontSize: '0.74rem', color: '#B91C1C', backgroundColor: '#FEF2F2', padding: '3px 8px', borderRadius: '4px', border: '1px solid #FECACA', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              <AlertTriangle size={11} /> <strong>CEO Reversal Reason:</strong> {exp.reversal_reason}
                            </div>
                          )}
                        </td>
                        <td>{exp.payment_mode || 'Cash'}</td>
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
                            <span style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem' }}>None</span>
                          )}
                        </td>
                        <td>
                          {exp.is_reversed ? (
                            <span className="status-pill danger" title={exp.reversal_reason}>
                              REVERSED
                            </span>
                          ) : exp.flagged_for_review ? (
                            <span className="status-pill warning" title={exp.review_notes}>
                              FLAGGED FOR REVIEW
                            </span>
                          ) : (
                            <span className="status-pill success">DEDUCTED</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          {exp.is_reversed ? (
                            <button
                              type="button"
                              className="btn-primary btn-sm"
                              style={{ 
                                backgroundColor: '#0E7490', 
                                borderColor: '#0E7490', 
                                display: 'inline-flex', 
                                alignItems: 'center', 
                                gap: '4px',
                                padding: '4px 10px',
                                fontSize: '0.78rem',
                                borderRadius: '6px'
                              }}
                              onClick={() => handleOpenResubmitModal(exp)}
                              title="Enter corrected reason and resubmit this expense"
                            >
                              <RotateCcw size={12} /> Add Reason & Resubmit
                            </button>
                          ) : (
                            <span style={{ color: '#94A3B8', fontSize: '0.78rem' }}>—</span>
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
        ) : (
          <div>
            <div className="petty-cash-table-wrapper">
              <table className="petty-cash-table">
                <thead>
                  <tr>
                    <th className="web-only-col" style={{ width: '40px', textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        style={{ accentColor: '#0E7490', cursor: 'pointer' }}
                        checked={paginatedRequests.length > 0 && paginatedRequests.every((req) => selectedReqIds.has(req.id))}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedReqIds(new Set([...selectedReqIds, ...paginatedRequests.map((req) => req.id)]));
                          } else {
                            const newSet = new Set(selectedReqIds);
                            paginatedRequests.forEach((req) => newSet.delete(req.id));
                            setSelectedReqIds(newSet);
                          }
                        }}
                      />
                    </th>
                    <th className="web-only-col" style={{ width: '45px', textAlign: 'center', color: '#64748B', fontWeight: 600 }}>#</th>
                    <th>Request #</th>
                    <th>Date</th>
                    <th>Purpose</th>
                    <th style={{ textAlign: 'right' }}>Requested (₹)</th>
                    <th style={{ textAlign: 'right' }}>Approved (₹)</th>
                    <th>Status</th>
                    <th>CEO Remarks</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedRequests.length === 0 ? (
                    <tr>
                      <td colSpan={10} style={{ textAlign: 'center', padding: '36px', color: 'var(--color-text-secondary)' }}>
                        No fund requests submitted yet. Click <strong>"Request Petty Cash"</strong> to request replenishment.
                      </td>
                    </tr>
                  ) : (
                    paginatedRequests.map((req, index) => {
                      const isSelected = selectedReqIds.has(req.id);
                      const serialNo = (currentPage - 1) * pageSize + index + 1;
                      const matchingDisbursement = disbursements.find(
                        (d) => d.request_id === req.id && (d.status === 'PENDING_RECEIPT' || d.status === 'DISBURSED' || d.status === 'CONFIRMED')
                      );
                      return (
                        <tr
                          key={req.id}
                          style={{
                            backgroundColor: isSelected ? '#ECFEFF' : undefined,
                            borderLeft: isSelected ? '4px solid #0E7490' : undefined,
                          }}
                        >
                          <td className="web-only-col" style={{ textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              style={{ accentColor: '#0E7490', cursor: 'pointer' }}
                              checked={isSelected}
                              onChange={(e) => {
                                const newSet = new Set(selectedReqIds);
                                if (e.target.checked) newSet.add(req.id);
                                else newSet.delete(req.id);
                                setSelectedReqIds(newSet);
                              }}
                            />
                          </td>
                          <td className="web-only-col" style={{ textAlign: 'center', color: '#64748B', fontWeight: 600, fontSize: '0.85rem' }}>
                            {serialNo}
                          </td>
                          <td style={{ fontWeight: 700, fontFamily: 'monospace' }}>{req.request_number}</td>
                          <td>{req.request_date}</td>
                          <td style={{ maxWidth: '240px' }}>{req.purpose}</td>
                          <td style={{ textAlign: 'right', fontWeight: 700 }}>
                            ₹{Number(req.requested_amount).toFixed(2)}
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 800, color: '#15803D' }}>
                            {req.approved_amount ? `₹${Number(req.approved_amount).toFixed(2)}` : '—'}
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
                          <td style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>
                            {req.ceo_remarks || '—'}
                          </td>
                          <td>
                            {matchingDisbursement && matchingDisbursement.status === 'PENDING_RECEIPT' ? (
                              <button
                                className="btn-primary btn-sm"
                                onClick={() => onOpenConfirmReceiptModal(matchingDisbursement)}
                              >
                                Confirm Receipt
                              </button>
                            ) : req.status === 'COMPLETED' || req.status === 'DISBURSED_PENDING_RECEIPT' || (matchingDisbursement && matchingDisbursement.status !== 'DISPUTED') ? (
                              <span style={{ fontSize: '0.8rem', color: '#16A34A', fontWeight: 600 }}>
                                <CheckCircle2 size={14} style={{ verticalAlign: 'middle', marginRight: '4px' }} />
                                Credited
                              </span>
                            ) : (
                              '—'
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
              totalEntries={requests.length}
              pageSize={pageSize}
              onPageChange={setCurrentPage}
              onPageSizeChange={(sz) => {
                setPageSize(sz);
                setCurrentPage(1);
              }}
              pageSizeOptions={[5, 10]}
            />
          </div>
        )}
      </div>

      {/* Resubmit Reversed Expense Modal */}
      {selectedExpenseForResubmit && (
        <div className="petty-cash-modal-overlay" onClick={() => !resubmitting && setSelectedExpenseForResubmit(null)}>
          <div className="petty-cash-modal" style={{ maxWidth: '540px' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title" style={{ color: '#0E7490', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <RotateCcw size={20} />
                Rectify & Resubmit Expense
              </h3>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => !resubmitting && setSelectedExpenseForResubmit(null)}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleResubmitExpense}>
              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                {/* Alert regarding Reversal */}
                <div style={{ backgroundColor: '#FEF2F2', border: '1px solid #FECACA', borderRadius: '8px', padding: '12px', fontSize: '0.82rem', color: '#991B1B' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700, marginBottom: '4px' }}>
                    <AlertTriangle size={15} color="#DC2626" /> CEO Reversal Feedback
                  </div>
                  <div style={{ marginLeft: '21px' }}>
                    <strong>Reason for rejection:</strong> "{selectedExpenseForResubmit.reversal_reason || 'Reversed by CEO'}"
                  </div>
                  <div style={{ marginLeft: '21px', marginTop: '4px', fontSize: '0.76rem', color: '#B91C1C' }}>
                    Please provide the corrected business purpose / justification to resubmit and deduct this expense.
                  </div>
                </div>

                {/* Expense Details Card */}
                <div style={{ backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: '8px', padding: '12px', display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px', fontSize: '0.82rem' }}>
                  <div>
                    <span style={{ color: '#64748B' }}>Expense #:</span>{' '}
                    <strong style={{ fontFamily: 'monospace' }}>{selectedExpenseForResubmit.expense_number}</strong>
                  </div>
                  <div>
                    <span style={{ color: '#64748B' }}>Amount:</span>{' '}
                    <strong style={{ color: '#B91C1C', fontSize: '0.95rem' }}>₹{Number(selectedExpenseForResubmit.amount).toFixed(2)}</strong>
                  </div>
                  <div>
                    <span style={{ color: '#64748B' }}>Category:</span>{' '}
                    <strong>{selectedExpenseForResubmit.category_name}</strong>
                  </div>
                  <div>
                    <span style={{ color: '#64748B' }}>Date:</span>{' '}
                    <strong>{formatDateDDMMYYYY(selectedExpenseForResubmit.expense_date)}</strong>
                  </div>
                  <div style={{ gridColumn: 'span 2' }}>
                    <span style={{ color: '#64748B' }}>Previous Reason:</span>{' '}
                    <span style={{ fontStyle: 'italic', color: '#475569' }}>"{selectedExpenseForResubmit.reason}"</span>
                  </div>
                </div>

                {/* New Reason Input */}
                <div>
                  <label className="petty-cash-label">
                    Corrected / Updated Reason <span style={{ color: '#EF4444' }}>*</span>
                  </label>
                  <textarea
                    rows={3}
                    className="petty-cash-textarea"
                    placeholder="Enter full, detailed business reason for this expense..."
                    value={resubmitReason}
                    onChange={(e) => setResubmitReason(e.target.value)}
                    required
                    style={{ width: '100%', boxSizing: 'border-box' }}
                  />
                </div>

                {/* Proof Upload */}
                <div>
                  <label className="petty-cash-label">
                    Updated Bill / Receipt Proof (Optional)
                  </label>
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    onChange={(e) => e.target.files && setResubmitFile(e.target.files[0])}
                    style={{ fontSize: '0.82rem' }}
                  />
                  {selectedExpenseForResubmit.bill_attachment_url && !resubmitFile && (
                    <div style={{ fontSize: '0.75rem', color: '#64748B', marginTop: '4px' }}>
                      Existing proof attached. Uploading a new file will replace it.
                    </div>
                  )}
                </div>

                {resubmitError && (
                  <div style={{ color: '#DC2626', fontSize: '0.82rem', backgroundColor: '#FEF2F2', padding: '8px 12px', borderRadius: '6px' }}>
                    {resubmitError}
                  </div>
                )}
              </div>

              <div className="modal-footer" style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '16px' }}>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={resubmitting}
                  onClick={() => setSelectedExpenseForResubmit(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={resubmitting || !resubmitReason.trim()}
                  style={{ backgroundColor: '#0E7490', borderColor: '#0E7490' }}
                >
                  {resubmitting ? 'Resubmitting...' : 'Update Reason & Resubmit'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* VRM Floating Action Bar */}
      {(selectedExpenseIds.size > 0 || selectedReqIds.size > 0) && (
        <StandardFloatingActionBar
          selectedCount={selectedExpenseIds.size + selectedReqIds.size}
          onClearSelection={() => {
            setSelectedExpenseIds(new Set());
            setSelectedReqIds(new Set());
          }}
        />
      )}
    </div>
  );
};
