// VRM Enterprise HRMS - Complete Petty Cash Management Module
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  UserCheck,
  CreditCard,
  FileSpreadsheet,
  ShieldAlert,
  Plus,
  Send,
  Lock,
  ArrowRight,
  TrendingUp,
} from 'lucide-react';
import { useHRMS } from '../../context/HRMSContext';
import { pettyCashService } from '../../services/pettyCashService';
import { isAccountsRole, isCeoRole } from '../../utils/roleAccess';
import type {
  PettyCashAccount,
  PettyCashRequest,
  PettyCashDisbursement,
  PettyCashExpense,
  PettyCashLedgerEntry,
} from '../../types/pettyCash';

import { ExportDropdown } from '../common/ExportDropdown';
import {
  CalendarMonthYearFilter,
  getCurrentCalendarMonthYear,
  matchesCalendarMonthYear,
} from '../common/CalendarMonthYearFilter';
import { downloadCSV, downloadExcel, downloadPDF, ExportColumn } from '../../utils/exportUtils';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import './PettyCash.css';
import { PettyCashCeoView } from './PettyCashCeoView';
import { PettyCashAccountsView } from './PettyCashAccountsView';
import { PettyCashCustodianView } from './PettyCashCustodianView';
import { PettyCashLedgerReportsView } from './PettyCashLedgerReportsView';
import { AssignCustodianModal } from './AssignCustodianModal';
import { ReconcileCustodianModal } from './ReconcileCustodianModal';
import { RequestPettyCashModal } from './RequestPettyCashModal';
import { CeoApprovalModal } from './CeoApprovalModal';
import { DisburseCashModal } from './DisburseCashModal';
import { ConfirmReceiptModal } from './ConfirmReceiptModal';
import { AddDailyExpenseModal } from './AddDailyExpenseModal';
import { ProofViewerModal } from './ProofViewerModal';

export const PettyCashManagement: React.FC = () => {
  const { currentUser } = useHRMS();

  // Strict role-based detection (CEO / Accounts / Custodian)
  const isCEO = isCeoRole(currentUser);
  const isAccounts = isAccountsRole(currentUser);

  // State
  const [activeAccount, setActiveAccount] = useState<PettyCashAccount | null>(null);
  const [requests, setRequests] = useState<PettyCashRequest[]>([]);
  const [disbursements, setDisbursements] = useState<PettyCashDisbursement[]>([]);
  const [expenses, setExpenses] = useState<PettyCashExpense[]>([]);
  const [ledger, setLedger] = useState<PettyCashLedgerEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [feedbackMessage, setFeedbackMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Active Tab
  const defaultTab = isCEO ? 'CEO_DASHBOARD' : isAccounts ? 'ACCOUNTS_DISBURSEMENTS' : 'CUSTODIAN_DESK';
  const [activeTab, setActiveTab] = useState<string>(defaultTab);
  const [hasUserSwitchedTab, setHasUserSwitchedTab] = useState<boolean>(false);
  const initialCalendarPeriod = useMemo(() => getCurrentCalendarMonthYear(), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(initialCalendarPeriod.month);
  const [selectedYear, setSelectedYear] = useState<string>(initialCalendarPeriod.year);
  const isPeriodFiltered = selectedMonth !== 'ALL' || selectedYear !== 'ALL';

  // Modals state
  const [isAssignModalOpen, setIsAssignModalOpen] = useState<boolean>(false);
  const [isReconcileModalOpen, setIsReconcileModalOpen] = useState<boolean>(false);
  const [isRequestModalOpen, setIsRequestModalOpen] = useState<boolean>(false);
  const [isAddExpenseModalOpen, setIsAddExpenseModalOpen] = useState<boolean>(false);

  const [selectedRequestForApproval, setSelectedRequestForApproval] = useState<PettyCashRequest | null>(null);
  const [selectedRequestForDisburse, setSelectedRequestForDisburse] = useState<PettyCashRequest | null>(null);
  const [selectedDisbursementForReceipt, setSelectedDisbursementForReceipt] = useState<PettyCashDisbursement | null>(null);

  const [proofViewer, setProofViewer] = useState<{ isOpen: boolean; url: string; title: string }>({
    isOpen: false,
    url: '',
    title: '',
  });

  // Load all module data
  const loadModuleData = useCallback(async () => {
    try {
      setLoading(true);
      const [acc, reqs, disbs, exps, ledg] = await Promise.all([
        pettyCashService.getActiveCustodianAccount().catch(() => null),
        pettyCashService.getRequests().catch(() => []),
        pettyCashService.getDisbursements().catch(() => []),
        pettyCashService.getExpenses().catch(() => []),
        pettyCashService.getLedger().catch(() => []),
      ]);

      setActiveAccount(acc);
      setRequests(reqs);
      setDisbursements(disbs);
      setExpenses(exps);
      setLedger(ledg);
    } catch (err: any) {
      console.error('Error loading petty cash data:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadModuleData();
  }, [loadModuleData]);

  // Check if current user is the custodian
  const isCustodian = Boolean(
    activeAccount &&
      (activeAccount.custodian_id === currentUser.id ||
        activeAccount.custodian_employee_id === currentUser.employeeId ||
        (activeAccount.custodian_employee_id &&
          currentUser.employeeId &&
          activeAccount.custodian_employee_id.toLowerCase() === currentUser.employeeId.toLowerCase()) ||
        (activeAccount.custodian_name &&
          currentUser.name &&
          activeAccount.custodian_name.toLowerCase() === currentUser.name.toLowerCase()))
  );

  // Unauthorized guard: If not CEO, not Accounts, and not Custodian
  const isAuthorized = isCEO || isAccounts || isCustodian;

  // When an Accounts/Finance user is ALSO the active Custodian (after handover),
  // land them on My Custodian Desk by default while still letting them toggle to Accounts Disbursements.
  useEffect(() => {
    if (isCustodian && !isCEO && !hasUserSwitchedTab && activeTab !== 'CUSTODIAN_DESK') {
      setActiveTab('CUSTODIAN_DESK');
    }
  }, [isCustodian, isCEO, hasUserSwitchedTab, activeTab]);

  // Strict role confinement: automatically keep activeTab within the authorized role scope
  useEffect(() => {
    if (isCEO) {
      if (activeTab !== 'CEO_DASHBOARD' && activeTab !== 'LEDGER_REPORTS') {
        setActiveTab('CEO_DASHBOARD');
      }
      return;
    }
    if (isCustodian && isAccounts) {
      if (
        activeTab !== 'CUSTODIAN_DESK' &&
        activeTab !== 'ACCOUNTS_DISBURSEMENTS' &&
        activeTab !== 'LEDGER_REPORTS'
      ) {
        setActiveTab('CUSTODIAN_DESK');
      }
      return;
    }
    if (isCustodian && activeTab !== 'CUSTODIAN_DESK' && activeTab !== 'LEDGER_REPORTS') {
      setActiveTab('CUSTODIAN_DESK');
    } else if (isAccounts && !isCustodian && activeTab !== 'ACCOUNTS_DISBURSEMENTS' && activeTab !== 'LEDGER_REPORTS') {
      setActiveTab('ACCOUNTS_DISBURSEMENTS');
    }
  }, [isCEO, isAccounts, isCustodian, activeTab]);

  const showToast = (type: 'success' | 'error', text: string) => {
    setFeedbackMessage({ type, text });
    setTimeout(() => setFeedbackMessage(null), 5000);
  };

  const currentBalance = Number(activeAccount?.current_balance || 0);

  const periodLabel = useMemo(() => {
    if (selectedMonth !== 'ALL' && selectedYear !== 'ALL') {
      return `${selectedMonth.slice(0, 3)} ${selectedYear}`;
    }
    if (selectedYear !== 'ALL') return selectedYear;
    if (selectedMonth !== 'ALL') return selectedMonth.slice(0, 3);
    return 'All Time';
  }, [selectedMonth, selectedYear]);

  const filteredRequests = requests.filter((r) =>
    matchesCalendarMonthYear(r.request_date || r.created_at, selectedMonth, selectedYear)
  );
  const filteredDisbursements = disbursements.filter((d) => {
    const effectiveDate =
      d.is_credited || d.status === 'CONFIRMED'
        ? d.confirmed_at || d.payment_date || d.disbursed_at || d.created_at
        : d.payment_date || d.disbursed_at || d.created_at;
    return matchesCalendarMonthYear(effectiveDate, selectedMonth, selectedYear);
  });
  const filteredExpenses = expenses.filter((e) =>
    matchesCalendarMonthYear(e.expense_date || e.created_at, selectedMonth, selectedYear)
  );
  const filteredLedger = ledger.filter((l) =>
    matchesCalendarMonthYear(l.created_at, selectedMonth, selectedYear)
  );

  const expenseExportColumns: ExportColumn[] = [
    { label: 'Expense #', key: 'expense_number' },
    { label: 'Date', key: 'expense_date_formatted' },
    { label: 'Category', key: 'category_name' },
    { label: 'Reason / Description', key: 'reason' },
    { label: 'Payment Mode', key: 'payment_mode' },
    { label: 'Amount (₹)', key: 'amount_formatted' },
    { label: 'Custodian', key: 'custodian_name' },
    { label: 'Status', key: 'status' },
  ];

  const getExpensesExportData = () => {
    return filteredExpenses.map((e) => ({
      ...e,
      expense_date_formatted: formatDateDDMMYYYY(e.expense_date),
      amount_formatted: Number(e.amount || 0).toFixed(2),
    }));
  };

  const handleExportCSV = () => {
    const data = getExpensesExportData();
    downloadCSV(data, `Petty_Cash_Expenses_${new Date().toISOString().slice(0, 10)}`, expenseExportColumns);
  };

  const handleExportExcel = () => {
    const data = getExpensesExportData();
    downloadExcel(data, `Petty_Cash_Expenses_${new Date().toISOString().slice(0, 10)}`, expenseExportColumns);
  };

  const handleExportPDF = () => {
    const data = getExpensesExportData();
    downloadPDF(data, 'Petty Cash Expenses Register', `Petty_Cash_Expenses_${new Date().toISOString().slice(0, 10)}`, expenseExportColumns);
  };

  if (!isAuthorized && !loading) {
    return (
      <div className="petty-cash-container">
        <div className="custodian-locked-card">
          <div className="locked-icon-wrapper">
            <Lock size={32} />
          </div>
          <h3>Petty Cash Custodian Access Restricted</h3>
          <p>
            You are logged in as <strong>{currentUser.name || currentUser.email}</strong> ({currentUser.role}). This module
            is restricted exclusively to the assigned Petty Cash Custodian, Accounts department, and Executive Leadership.
          </p>
          <p style={{ fontSize: '0.8rem', color: '#94A3B8' }}>
            Current assigned custodian: <strong>{activeAccount ? activeAccount.custodian_name : 'Pending CEO Assignment'}</strong>
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="petty-cash-container">
      {/* Toast Feedback */}
      {feedbackMessage && (
        <div
          style={{
            position: 'fixed',
            top: '84px',
            right: '24px',
            zIndex: 1200,
            background: feedbackMessage.type === 'success' ? '#0F766E' : '#B91C1C',
            color: '#FFFFFF',
            padding: '12px 20px',
            borderRadius: '12px',
            boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.2)',
            fontSize: '0.875rem',
            fontWeight: 600,
            animation: 'fadeIn 0.2s ease',
          }}
        >
          {feedbackMessage.text}
        </div>
      )}

      {/* Main Header */}
      <div className="petty-cash-header">
        <div className="petty-cash-title-group">
          <h1>
            Petty Cash Management
          </h1>
        </div>

        <div className="petty-cash-actions-group">
          <CalendarMonthYearFilter
            variant="icon"
            month={selectedMonth}
            year={selectedYear}
            onMonthChange={setSelectedMonth}
            onYearChange={setSelectedYear}
            allowAll
          />

          {/* Quick Context Action Buttons for Active Custodian (even if in Accounts/Finance dept) */}
          {isCustodian && !isCEO && (
            <>
              <button
                className="btn-secondary"
                onClick={() => setIsRequestModalOpen(true)}
                title="Request Petty Cash"
                aria-label="Request Petty Cash"
                style={{ height: '38px', padding: '0 14px', display: 'inline-flex', alignItems: 'center', gap: '6px', borderRadius: '10px', fontWeight: 700 }}
              >
                <Send size={15} /> Request Funds
              </button>
              <button
                className="btn-primary"
                onClick={() => setIsAddExpenseModalOpen(true)}
                disabled={currentBalance <= 0}
                title="Add Daily Expense"
                aria-label="Add Daily Expense"
                style={{ height: '38px', padding: '0 14px', display: 'inline-flex', alignItems: 'center', gap: '6px', borderRadius: '10px', fontWeight: 700 }}
              >
                <Plus size={16} strokeWidth={2.5} /> Add Expense
              </button>
            </>
          )}

          {isCEO && !activeAccount && (
            <button
              className="btn-primary"
              onClick={() => setIsAssignModalOpen(true)}
              title="Assign Custodian"
              aria-label="Assign Custodian"
              style={{ width: '38px', height: '38px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: '10px' }}
            >
              <Plus size={18} strokeWidth={2.5} />
            </button>
          )}

          <ExportDropdown
            onExportExcel={handleExportExcel}
            onExportPDF={handleExportPDF}
            onExportCSV={handleExportCSV}
            label="Download"
            variant="secondary"
          />
        </div>
      </div>

      {/* Dual-Role Switcher when Accounts/Finance user is also the active Custodian */}
      {isCustodian && isAccounts && !isCEO && (
        <div
          style={{
            display: 'inline-flex',
            gap: '6px',
            padding: '4px',
            background: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: '12px',
            marginBottom: '16px',
          }}
        >
          <button
            type="button"
            onClick={() => {
              setHasUserSwitchedTab(true);
              setActiveTab('CUSTODIAN_DESK');
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '8px 14px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontSize: '0.85rem',
              fontWeight: 700,
              background: activeTab === 'CUSTODIAN_DESK' ? '#0E7490' : 'transparent',
              color: activeTab === 'CUSTODIAN_DESK' ? '#FFFFFF' : '#475569',
            }}
          >
            <UserCheck size={15} /> My Custodian Desk
          </button>
          <button
            type="button"
            onClick={() => {
              setHasUserSwitchedTab(true);
              setActiveTab('ACCOUNTS_DISBURSEMENTS');
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '8px 14px',
              borderRadius: '9px',
              border: 'none',
              cursor: 'pointer',
              fontSize: '0.85rem',
              fontWeight: 700,
              background: activeTab === 'ACCOUNTS_DISBURSEMENTS' ? '#0E7490' : 'transparent',
              color: activeTab === 'ACCOUNTS_DISBURSEMENTS' ? '#FFFFFF' : '#475569',
            }}
          >
            <CreditCard size={15} /> Accounts Disbursements
          </button>
        </div>
      )}

      {/* Main Tab Views */}
      {activeTab === 'CEO_DASHBOARD' && (
        <PettyCashCeoView
          activeAccount={activeAccount}
          requests={filteredRequests}
          allRequests={requests}
          disbursements={filteredDisbursements}
          allDisbursements={disbursements}
          expenses={filteredExpenses}
          ledger={filteredLedger}
          isPeriodFiltered={isPeriodFiltered}
          periodLabel={periodLabel}
          onOpenAssignCustodian={() => setIsAssignModalOpen(true)}
          onOpenReconcile={() => setIsReconcileModalOpen(true)}
          onSelectRequestForApproval={(req) => setSelectedRequestForApproval(req)}
          onViewProof={(url, title) => setProofViewer({ isOpen: true, url, title })}
          onRefresh={loadModuleData}
        />
      )}

      {activeTab === 'ACCOUNTS_DISBURSEMENTS' && (
        <PettyCashAccountsView
          activeAccount={activeAccount}
          requests={filteredRequests}
          allRequests={requests}
          disbursements={filteredDisbursements}
          allDisbursements={disbursements}
          expenses={filteredExpenses}
          isPeriodFiltered={isPeriodFiltered}
          periodLabel={periodLabel}
          onOpenDisburseModal={(req) => setSelectedRequestForDisburse(req)}
          onViewProof={(url, title) => setProofViewer({ isOpen: true, url, title })}
          onRefresh={loadModuleData}
        />
      )}

      {activeTab === 'CUSTODIAN_DESK' && (
        <PettyCashCustodianView
          activeAccount={activeAccount}
          requests={filteredRequests}
          allRequests={requests}
          disbursements={filteredDisbursements}
          allDisbursements={disbursements}
          expenses={filteredExpenses}
          ledger={filteredLedger}
          isPeriodFiltered={isPeriodFiltered}
          periodLabel={periodLabel}
          onOpenRequestModal={() => setIsRequestModalOpen(true)}
          onOpenAddExpenseModal={() => setIsAddExpenseModalOpen(true)}
          onOpenConfirmReceiptModal={(disb) => setSelectedDisbursementForReceipt(disb)}
          onViewProof={(url, title) => setProofViewer({ isOpen: true, url, title })}
          onRefresh={loadModuleData}
        />
      )}

      {activeTab === 'LEDGER_REPORTS' && (
        <PettyCashLedgerReportsView
          onViewProof={(url, title) => setProofViewer({ isOpen: true, url, title })}
        />
      )}

      {/* Modals & Dialogs */}
      {/* 1. Assign Custodian Modal */}
      <AssignCustodianModal
        isOpen={isAssignModalOpen}
        onClose={() => setIsAssignModalOpen(false)}
        activeAccount={activeAccount}
        onAssigned={(newAccount) => {
          setActiveAccount(newAccount);
          showToast('success', `Petty cash custodian ${newAccount.custodian_name} assigned successfully.`);
          loadModuleData();
        }}
        onOpenReconciliation={() => setIsReconcileModalOpen(true)}
      />

      {/* 2. Reconcile & Handover Modal */}
      <ReconcileCustodianModal
        isOpen={isReconcileModalOpen}
        onClose={() => setIsReconcileModalOpen(false)}
        activeAccount={activeAccount}
        onReconciled={(newAcc) => {
          setActiveAccount(newAcc);
          showToast('success', `Custodian handover to ${newAcc.custodian_name} reconciled & executed successfully.`);
          loadModuleData();
        }}
      />

      {/* 3. Request Petty Cash Modal (Custodian) */}
      <RequestPettyCashModal
        isOpen={isRequestModalOpen}
        onClose={() => setIsRequestModalOpen(false)}
        currentBalance={currentBalance}
        onRequestCreated={(newReq) => {
          showToast('success', `Fund request ${newReq.request_number} submitted to CEO for approval.`);
          loadModuleData();
        }}
      />

      {/* 4. CEO Approval Modal */}
      <CeoApprovalModal
        isOpen={!!selectedRequestForApproval}
        onClose={() => setSelectedRequestForApproval(null)}
        request={selectedRequestForApproval}
        currentBalance={currentBalance}
        onActionComplete={(updated) => {
          showToast(
            'success',
            updated.status === 'APPROVED_BY_CEO'
              ? `Request ${updated.request_number} approved! Now visible in Accounts for disbursement.`
              : `Request ${updated.request_number} rejected.`
          );
          setSelectedRequestForApproval(null);
          loadModuleData();
        }}
        onViewProof={(url, title) => setProofViewer({ isOpen: true, url, title })}
      />

      {/* 5. Disburse Cash Modal (Accounts) */}
      <DisburseCashModal
        isOpen={!!selectedRequestForDisburse}
        onClose={() => setSelectedRequestForDisburse(null)}
        request={selectedRequestForDisburse}
        onDisbursed={(disbursement) => {
          showToast(
            'success',
            `Disbursement ${disbursement.disbursement_number} recorded! Awaiting custodian cash receipt confirmation.`
          );
          setSelectedRequestForDisburse(null);
          loadModuleData();
        }}
      />

      {/* 6. Confirm Receipt Modal (Custodian) */}
      <ConfirmReceiptModal
        isOpen={!!selectedDisbursementForReceipt}
        onClose={() => setSelectedDisbursementForReceipt(null)}
        disbursement={selectedDisbursementForReceipt}
        onConfirmed={(receipt, newBal) => {
          showToast('success', `Cash receipt confirmed! Petty cash balance credited to ₹${newBal.toFixed(2)}.`);
          setSelectedDisbursementForReceipt(null);
          loadModuleData();
        }}
        onDisputed={() => {
          showToast('error', 'Discrepancy reported to Accounts and CEO for investigation.');
          setSelectedDisbursementForReceipt(null);
          loadModuleData();
        }}
      />

      {/* 7. Add Daily Expense Modal (Custodian) */}
      <AddDailyExpenseModal
        isOpen={isAddExpenseModalOpen}
        onClose={() => setIsAddExpenseModalOpen(false)}
        availableBalance={currentBalance}
        onExpenseAdded={(res) => {
          showToast(
            'success',
            `Expense recorded! ₹${res.expense.amount.toFixed(2)} deducted. Available balance: ₹${res.newBalance.toFixed(2)}`
          );
          setIsAddExpenseModalOpen(false);
          loadModuleData();
        }}
      />

      {/* 8. Proof Viewer Modal */}
      <ProofViewerModal
        isOpen={proofViewer.isOpen}
        onClose={() => setProofViewer({ isOpen: false, url: '', title: '' })}
        title={proofViewer.title}
        fileUrl={proofViewer.url}
      />
    </div>
  );
};
