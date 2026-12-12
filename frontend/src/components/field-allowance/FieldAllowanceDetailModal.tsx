import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  FileText,
  Plus,
  Send,
  Trash2,
  WalletCards,
  X,
  XCircle,
} from 'lucide-react';
import { useHRMS } from '../../context/HRMSContext';
import { fieldAllowanceService } from '../../services/fieldAllowanceService';
import type {
  FieldAllowanceDailyReport,
  FieldAllowanceDecision,
  FieldAllowanceDetail,
  FieldAllowanceItemDecisionPayload,
} from '../../types/fieldAllowance';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import {
  CATEGORY_OPTIONS,
  STATUS_LABELS,
  canUserReviewRequest,
  formatInr,
  formatSignedInr,
  generateIdempotencyKey,
  getCategoryLabel,
  getStatusPillClass,
  getTransactionTypeLabel,
  getWorkflowSteps,
  isOwnerOfRequest,
  isPendingReviewStatus,
  readReceiptFile,
  todayIso,
} from './fieldAllowanceHelpers';

interface FieldAllowanceDetailModalProps {
  detail: FieldAllowanceDetail;
  isManagement: boolean;
  isCeo: boolean;
  isAccounts: boolean;
  busy: boolean;
  onClose: () => void;
  onEdit: () => void;
  onViewProof: (url: string, title: string) => void;
  onActionSuccess: (message: string) => Promise<void>;
  onActionError: (message: string) => void;
}

export const FieldAllowanceDetailModal: React.FC<FieldAllowanceDetailModalProps> = ({
  detail,
  isManagement,
  isCeo,
  isAccounts,
  busy,
  onClose,
  onEdit,
  onViewProof,
  onActionSuccess,
  onActionError,
}) => {
  const { currentUser } = useHRMS();
  const [localBusy, setLocalBusy] = useState<boolean>(false);

  // Management approval state
  const [approvedAdvanceInput, setApprovedAdvanceInput] = useState<string>(String(detail.requested_amount || 0));
  const [decisionRemarks, setDecisionRemarks] = useState<string>('');
  const [itemDecisions, setItemDecisions] = useState<
    Record<string, { decision: FieldAllowanceDecision; remarks: string }>
  >({});

  // Daily expense add/edit state
  const [editingReportId, setEditingReportId] = useState<string | null>(null);
  const [expense, setExpense] = useState({
    expenseDate:
      todayIso() >= detail.start_date && todayIso() <= detail.end_date ? todayIso() : detail.start_date,
    category: 'TRAVEL',
    amount: '',
    description: '',
    attachmentPath: '',
    fileName: '',
  });
  const [uploadError, setUploadError] = useState<string>('');

  // Zero-expense explicit confirmation state
  const [showNoClaimConfirm, setShowNoClaimConfirm] = useState<boolean>(false);
  const [noClaimReason, setNoClaimReason] = useState<string>('');

  // Cancel visit state
  const [showCancelConfirm, setShowCancelConfirm] = useState<boolean>(false);
  const [cancelReason, setCancelReason] = useState<string>('');

  // Balance return initiation state (Employee)
  const [showReturnForm, setShowReturnForm] = useState<boolean>(false);
  const [returnAmount, setReturnAmount] = useState<string>(
    String(detail.outstanding_return || Math.max(0, detail.balance || 0))
  );
  const [returnMode, setReturnMode] = useState<string>('Bank Transfer');
  const [returnReference, setReturnReference] = useState<string>('');
  const [returnProof, setReturnProof] = useState<string>('');
  const [returnProofName, setReturnProofName] = useState<string>('');
  const [returnRemarks, setReturnRemarks] = useState<string>('');

  // Inline Accounts quick payment state (for Accounts opening Detail modal directly)
  const [accountsAmount, setAccountsAmount] = useState<string>('');
  const [accountsDate, setAccountsDate] = useState<string>(todayIso());
  const [accountsMode, setAccountsMode] = useState<string>('Bank Transfer');
  const [accountsRef, setAccountsRef] = useState<string>('');
  const [accountsProof, setAccountsProof] = useState<string>('');
  const [accountsProofName, setAccountsProofName] = useState<string>('');
  const [accountsRemarks, setAccountsRemarks] = useState<string>('');
  const [accountsIdempotencyKey, setAccountsIdempotencyKey] = useState<string>(() =>
    generateIdempotencyKey('fa_tx', detail.id)
  );

  useEffect(() => {
    setApprovedAdvanceInput(String(detail.requested_amount || 0));
    setDecisionRemarks('');
    const initItems: Record<string, { decision: FieldAllowanceDecision; remarks: string }> = {};
    (detail.daily_reports || []).forEach((r) => {
      initItems[r.id] = {
        decision: r.approval_status === 'REJECTED' ? 'REJECTED' : 'APPROVED',
        remarks: r.reviewer_remarks || '',
      };
    });
    setItemDecisions(initItems);
    setReturnAmount(String(detail.outstanding_return ?? Math.max(0, detail.balance || 0)));

    const defaultAccountsAmt =
      detail.status === 'PENDING_REIMBURSEMENT'
        ? Number(detail.outstanding_reimbursement || Math.abs(Math.min(0, detail.balance)))
        : detail.status === 'PENDING_RETURN' || detail.balance_return_status === 'SUBMITTED_TO_ACCOUNTS'
        ? Number(detail.outstanding_return || detail.returned_amount || Math.max(0, detail.balance))
        : Number(detail.advance_remaining_to_distribute ?? Math.max(0, detail.approved_amount - detail.allocated_amount));
    setAccountsAmount(defaultAccountsAmt > 0 ? defaultAccountsAmt.toFixed(2) : '');
    setAccountsIdempotencyKey(generateIdempotencyKey('fa_tx', detail.id));
    setShowNoClaimConfirm(false);
    setShowCancelConfirm(false);
    setShowReturnForm(false);
    setEditingReportId(null);
  }, [detail]);

  const isWorking = busy || localBusy;
  const isOwner = isOwnerOfRequest(detail, currentUser);
  const reviewPermission = canUserReviewRequest(detail, currentUser, isManagement, isCeo);

  const isAdvanceApprovalStage = ['PENDING_APPROVAL', 'PENDING_ADVANCE_APPROVAL'].includes(detail.status);
  const isExpenseVerificationStage = ['CLAIM_SUBMITTED', 'PENDING_SETTLEMENT_VERIFICATION'].includes(detail.status);

  // Strict daily expense eligibility:
  // - Editing/deleting existing submitted items remains locked after submission for audit safety
  // - Adding additional daily expenses remains available for No-Advance claims before CEO/HR approval
  const canManageExpenses =
    isOwner &&
    (detail.advance_required
      ? detail.allocated_amount > 0 && ['AMOUNT_DISTRIBUTED', 'IN_PROGRESS', 'CORRECTION_REQUESTED'].includes(detail.status)
      : ['ACTIVE_VISIT', 'IN_PROGRESS', 'CORRECTION_REQUESTED'].includes(detail.status));
  const canAddExpenses =
    canManageExpenses || (isOwner && !detail.advance_required && detail.status === 'CLAIM_SUBMITTED');

  const canCompleteWithClaim =
    canManageExpenses && (detail.advance_required || (detail.daily_reports?.length || 0) > 0);
  const canCompleteWithoutClaim =
    canManageExpenses && !detail.advance_required && (detail.daily_reports?.length || 0) === 0;
  const canCancelVisit =
    isOwner &&
    detail.allocated_amount === 0 &&
    Number(detail.reimbursed_amount || 0) === 0 &&
    !['SETTLED', 'COMPLETED_NO_CLAIM', 'CANCELLED', 'REJECTED'].includes(detail.status);

  const canEmployeeReturnBalance =
    isOwner &&
    detail.status === 'PENDING_RETURN' &&
    Number(detail.outstanding_return || 0) > 0;

  const accountsActionKind: 'ADVANCE' | 'REIMBURSEMENT' | 'RETURN' | null = useMemo(() => {
    if (!isAccounts && !isManagement) return null;
    if (
      detail.advance_required &&
      (['APPROVED', 'PENDING_DISTRIBUTION'].includes(detail.status) ||
        (detail.status === 'AMOUNT_DISTRIBUTED' && Number(detail.advance_remaining_to_distribute || 0) > 0))
    ) {
      return 'ADVANCE';
    }
    if (detail.status === 'PENDING_REIMBURSEMENT' && Number(detail.outstanding_reimbursement || 0) > 0) {
      return 'REIMBURSEMENT';
    }
    if (
      (detail.status === 'PENDING_RETURN' || detail.balance_return_status === 'SUBMITTED_TO_ACCOUNTS') &&
      Number(detail.outstanding_return || 0) > 0
    ) {
      return 'RETURN';
    }
    return null;
  }, [detail, isAccounts, isManagement]);

  // Live calculated approved spending during CEO/HR verification
  const liveVerifiedExpenseTotal = useMemo(() => {
    return (detail.daily_reports || []).reduce((sum, item) => {
      const choice = itemDecisions[item.id];
      if (!choice || choice.decision === 'APPROVED') {
        return sum + Number(item.amount || 0);
      }
      return sum;
    }, 0);
  }, [detail.daily_reports, itemDecisions]);

  const liveSettlementPreview = useMemo(() => {
    return Math.round((Number(detail.allocated_amount || 0) - liveVerifiedExpenseTotal) * 100) / 100;
  }, [detail.allocated_amount, liveVerifiedExpenseTotal]);

  const workflowSteps = useMemo(() => getWorkflowSteps(detail), [detail]);

  const handleDecision = async (decision: FieldAllowanceDecision) => {
    if (decision !== 'APPROVED' && !decisionRemarks.trim()) {
      onActionError('Please enter remarks explaining the rejection or requested correction.');
      return;
    }

    if (isAdvanceApprovalStage && decision === 'APPROVED') {
      const advAmt = Number(approvedAdvanceInput);
      if (isNaN(advAmt) || advAmt <= 0 || advAmt > detail.requested_amount) {
        onActionError(`Approved advance must be between ₹1 and ${formatInr(detail.requested_amount)}.`);
        return;
      }
      try {
        setLocalBusy(true);
        await fieldAllowanceService.decide(detail.id, {
          decision: 'APPROVED',
          approvedAmount: advAmt,
          remarks: decisionRemarks.trim() || 'Advance approved',
        });
        await onActionSuccess(`Advance of ${formatInr(advAmt)} approved and sent to Accounts for distribution.`);
      } catch (err) {
        onActionError(err instanceof Error ? err.message : 'Unable to record approval decision.');
      } finally {
        setLocalBusy(false);
      }
      return;
    }

    // Expense verification / settlement decision (supports item-level decisions)
    let itemPayloads: FieldAllowanceItemDecisionPayload[] | undefined;
    if (isExpenseVerificationStage && (detail.daily_reports?.length || 0) > 0) {
      for (const report of detail.daily_reports) {
        const entry = itemDecisions[report.id];
        if (entry && entry.decision !== 'APPROVED' && !entry.remarks.trim()) {
          onActionError(`Please enter a reason for rejecting expense "${report.description}".`);
          return;
        }
      }
      itemPayloads = detail.daily_reports.map((report) => {
        const entry = itemDecisions[report.id] || { decision: 'APPROVED' as FieldAllowanceDecision, remarks: '' };
        return {
          reportId: report.id,
          decision: entry.decision,
          approvedAmount: entry.decision === 'APPROVED' ? report.amount : 0,
          remarks: entry.remarks.trim() || undefined,
        };
      });
    }

    try {
      setLocalBusy(true);
      await fieldAllowanceService.decide(detail.id, {
        decision,
        approvedAmount: decision === 'APPROVED' ? liveVerifiedExpenseTotal : 0,
        remarks:
          decisionRemarks.trim() ||
          (decision === 'APPROVED' ? 'Verified and approved' : 'Updated by Management'),
        itemDecisions: itemPayloads,
      });
      await onActionSuccess(
        decision === 'APPROVED'
          ? `Expenses verified for ${detail.trip_code} (Approved: ${formatInr(liveVerifiedExpenseTotal)}).`
          : decision === 'CORRECTION_REQUESTED'
          ? `Correction requested for ${detail.trip_code}.`
          : `Request ${detail.trip_code} rejected.`
      );
    } catch (err) {
      onActionError(err instanceof Error ? err.message : 'Unable to record decision.');
    } finally {
      setLocalBusy(false);
    }
  };

  const handleSaveDailyExpense = async () => {
    const numAmt = Number(expense.amount);
    if (isNaN(numAmt) || numAmt <= 0 || !expense.description.trim()) {
      onActionError('Please enter a valid expense amount and description.');
      return;
    }
    if (!expense.attachmentPath || uploadError) {
      onActionError('A valid bill / receipt proof upload is mandatory before saving an expense.');
      return;
    }
    try {
      setLocalBusy(true);
      if (editingReportId) {
        await fieldAllowanceService.updateDailyReport(detail.id, editingReportId, {
          expenseDate: expense.expenseDate,
          category: expense.category,
          amount: numAmt,
          description: expense.description.trim(),
          attachmentPath: expense.attachmentPath,
        });
        setEditingReportId(null);
        setExpense((prev) => ({ ...prev, amount: '', description: '', attachmentPath: '', fileName: '' }));
        await onActionSuccess('Daily expense updated.');
      } else {
        await fieldAllowanceService.addDailyReport(detail.id, {
          expenseDate: expense.expenseDate,
          category: expense.category,
          amount: numAmt,
          description: expense.description.trim(),
          attachmentPath: expense.attachmentPath,
        });
        setExpense((prev) => ({ ...prev, amount: '', description: '', attachmentPath: '', fileName: '' }));
        await onActionSuccess('Daily expense added successfully.');
      }
    } catch (err) {
      onActionError(err instanceof Error ? err.message : 'Unable to save daily expense.');
    } finally {
      setLocalBusy(false);
    }
  };

  const handleStartEditExpense = (item: FieldAllowanceDailyReport) => {
    setEditingReportId(item.id);
    setExpense({
      expenseDate: item.expense_date,
      category: item.category === 'TAXI_AUTO' ? 'TAXI' : item.category,
      amount: String(item.amount),
      description: item.description,
      attachmentPath: item.attachment_path || '',
      fileName: item.attachment_path ? 'Existing receipt attached' : '',
    });
    setUploadError('');
  };

  const handleDeleteExpense = async (reportId: string) => {
    try {
      setLocalBusy(true);
      await fieldAllowanceService.deleteDailyReport(detail.id, reportId);
      if (editingReportId === reportId) setEditingReportId(null);
      await onActionSuccess('Daily expense removed.');
    } catch (err) {
      onActionError(err instanceof Error ? err.message : 'Unable to delete daily expense.');
    } finally {
      setLocalBusy(false);
    }
  };

  const handleCompleteVisit = async () => {
    try {
      setLocalBusy(true);
      await fieldAllowanceService.complete(detail.id);
      await onActionSuccess(
        !detail.advance_required
          ? `Visit completed and expense claim submitted for approval (${detail.trip_code}).`
          : `Visit completed and submitted for final settlement verification (${detail.trip_code}).`
      );
    } catch (err) {
      onActionError(err instanceof Error ? err.message : 'Unable to complete field visit.');
    } finally {
      setLocalBusy(false);
    }
  };

  const handleCompleteWithoutClaim = async () => {
    try {
      setLocalBusy(true);
      await fieldAllowanceService.completeWithoutClaim(detail.id, {
        confirmNoClaim: true,
        reason: noClaimReason.trim() || 'Zero expenses incurred during this visit',
      });
      setShowNoClaimConfirm(false);
      await onActionSuccess(`Visit ${detail.trip_code} closed as Completed — No Claim.`);
    } catch (err) {
      onActionError(err instanceof Error ? err.message : 'Unable to close visit without claim.');
    } finally {
      setLocalBusy(false);
    }
  };

  const handleCancelVisit = async () => {
    if (cancelReason.trim().length < 3) {
      onActionError('Please enter a short reason for cancelling this visit.');
      return;
    }
    try {
      setLocalBusy(true);
      await fieldAllowanceService.cancel(detail.id, cancelReason.trim());
      setShowCancelConfirm(false);
      await onActionSuccess(`Visit ${detail.trip_code} has been cancelled.`);
    } catch (err) {
      onActionError(err instanceof Error ? err.message : 'Unable to cancel visit.');
    } finally {
      setLocalBusy(false);
    }
  };

  const handleInitiateBalanceReturn = async () => {
    const amt = Number(returnAmount);
    const maxRet = Number(detail.outstanding_return || 0);
    if (isNaN(amt) || amt <= 0 || amt > maxRet + 0.001) {
      onActionError(`Return amount must be between ₹0.01 and ${formatInr(maxRet)}.`);
      return;
    }
    try {
      setLocalBusy(true);
      await fieldAllowanceService.submitBalance(detail.id, {
        amount: amt,
        paymentMethod: returnMode,
        referenceNumber: returnReference.trim() || undefined,
        paymentProofPath: returnProof || undefined,
        remarks: returnRemarks.trim() || 'Unspent advance balance returned to Accounts',
      });
      setShowReturnForm(false);
      await onActionSuccess(`Balance return of ${formatInr(amt)} initiated to Accounts.`);
    } catch (err) {
      onActionError(err instanceof Error ? err.message : 'Unable to initiate balance return.');
    } finally {
      setLocalBusy(false);
    }
  };

  const handleAccountsQuickConfirm = async () => {
    if (!accountsActionKind) return;
    const amt = Number(accountsAmount);
    if (isNaN(amt) || amt <= 0) {
      onActionError('Enter a valid positive amount.');
      return;
    }
    if (accountsActionKind !== 'RETURN' && accountsMode !== 'Cash' && !accountsProof) {
      onActionError('Payment proof is required for non-cash transactions.');
      return;
    }
    try {
      setLocalBusy(true);
      if (accountsActionKind === 'ADVANCE') {
        await fieldAllowanceService.distribute(detail.id, {
          distributedAmount: amt,
          distributionDate: accountsDate,
          paymentMethod: accountsMode,
          referenceNumber: accountsRef.trim() || undefined,
          paymentProofPath: accountsProof || undefined,
          remarks: accountsRemarks.trim() || undefined,
          idempotencyKey: accountsIdempotencyKey,
          transactionType: 'ADVANCE_DISTRIBUTION',
        });
        await onActionSuccess(`Advance of ${formatInr(amt)} distributed for ${detail.trip_code}.`);
      } else if (accountsActionKind === 'REIMBURSEMENT') {
        await fieldAllowanceService.reimburse(detail.id, {
          distributedAmount: amt,
          distributionDate: accountsDate,
          paymentMethod: accountsMode,
          referenceNumber: accountsRef.trim() || undefined,
          paymentProofPath: accountsProof || undefined,
          remarks: accountsRemarks.trim() || undefined,
          idempotencyKey: accountsIdempotencyKey,
        });
        await onActionSuccess(`Reimbursement of ${formatInr(amt)} confirmed for ${detail.trip_code}.`);
      } else {
        await fieldAllowanceService.confirmBalance(detail.id, {
          amountReceived: amt,
          receiptDate: accountsDate,
          paymentMethod: accountsMode,
          referenceNumber: accountsRef.trim() || undefined,
          paymentProofPath: accountsProof || undefined,
          remarks: accountsRemarks.trim() || undefined,
          idempotencyKey: accountsIdempotencyKey,
        });
        await onActionSuccess(`Balance return of ${formatInr(amt)} confirmed for ${detail.trip_code}.`);
      }
    } catch (err) {
      onActionError(err instanceof Error ? err.message : 'Unable to confirm Accounts transaction.');
    } finally {
      setLocalBusy(false);
    }
  };

  const formatDim = (value?: string | null) =>
    String(value || '—')
      .replace(/_/g, ' ')
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase());

  return (
    <div className="petty-cash-modal-overlay" onClick={onClose}>
      <div className="petty-cash-modal fa-modal-shell" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 }}>
            <h3 className="modal-title" style={{ wordBreak: 'break-word' }}>
              <WalletCards size={20} color="var(--color-primary-blue)" />
              <span>
                {detail.trip_code} — {detail.purpose}
              </span>
            </h3>
            <span className={`status-pill ${getStatusPillClass(detail.status)}`}>
              {STATUS_LABELS[detail.status] || detail.status}
            </span>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} title="Close">
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="modal-body">
          {/* Workflow-Specific Progress Indicator */}
          <div className="fa-workflow-steps" aria-label="Workflow progress">
            {workflowSteps.map((step, idx) => (
              <span key={step.key} className={`fa-workflow-step ${step.state}`}>
                <span className="fa-step-dot">{step.state === 'done' ? '✓' : idx + 1}</span>
                {step.label}
              </span>
            ))}
          </div>

          {/* Separated Multi-Dimensional Status Strip (Section 5) */}
          <div className="fa-status-dimensions">
            <div className="fa-dim-box">
              <div className="fa-dim-label">Trip Status</div>
              <div className="fa-dim-value">{formatDim(detail.trip_status)}</div>
            </div>
            {detail.advance_required && (
              <div className="fa-dim-box">
                <div className="fa-dim-label">Advance Status</div>
                <div className="fa-dim-value">
                  {formatDim(detail.advance_approval_status)} / {formatDim(detail.advance_distribution_status)}
                </div>
              </div>
            )}
            <div className="fa-dim-box">
              <div className="fa-dim-label">Expense Claim</div>
              <div className="fa-dim-value">{formatDim(detail.expense_claim_status)}</div>
            </div>
            <div className="fa-dim-box">
              <div className="fa-dim-label">Settlement Status</div>
              <div className="fa-dim-value">{formatDim(detail.settlement_status)}</div>
            </div>
          </div>

          {/* Visit & Financial Summary Card */}
          <div
            style={{
              background: '#F8FAFC',
              border: '1px solid var(--color-border)',
              borderRadius: '12px',
              padding: '14px',
              marginBottom: '16px',
            }}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                gap: '10px',
                paddingBottom: '12px',
                borderBottom: '1px solid #E2E8F0',
                marginBottom: '12px',
              }}
            >
              <div>
                <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700 }}>EMPLOYEE</div>
                <div style={{ fontSize: '0.9rem', fontWeight: 700, color: '#0F172A', marginTop: '2px' }}>
                  {detail.employee_name}
                </div>
                <div style={{ fontSize: '0.74rem', color: '#64748B' }}>
                  {detail.employee_id} • {detail.department_name || 'Operations'}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700 }}>DESTINATION</div>
                <div style={{ fontSize: '0.9rem', fontWeight: 700, color: '#0F172A', marginTop: '2px' }}>
                  {detail.destination}
                </div>
                <div style={{ fontSize: '0.74rem', color: '#64748B' }}>
                  {detail.customer_site_name || 'Field Visit'}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700 }}>TRIP DATES</div>
                <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#0F172A', marginTop: '2px' }}>
                  {formatDateDDMMYYYY(detail.start_date)} – {formatDateDDMMYYYY(detail.end_date)}
                </div>
                <div style={{ fontSize: '0.74rem', color: '#64748B' }}>
                  {detail.travel_mode || 'Standard Travel'}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700 }}>ADVANCE REQUEST</div>
                <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#0F172A', marginTop: '2px' }}>
                  {detail.advance_required ? formatInr(detail.requested_amount) : 'No Advance'}
                </div>
                {detail.advance_required && detail.approved_amount > 0 && (
                  <div style={{ fontSize: '0.73rem', color: '#059669', fontWeight: 600 }}>
                    Approved Advance: {formatInr(detail.approved_amount)}
                  </div>
                )}
              </div>
            </div>

            {/* Financial Metrics Strip — Preserves exact signed balance */}
            <div className={detail.expense_claim_status === 'APPROVED' ? 'fa-metrics-4' : 'fa-metrics-3'}>
              <div className="fa-metric-tile">
                <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700 }}>ALLOCATED AMOUNT</div>
                <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#0E7490', marginTop: '2px' }}>
                  {formatInr(detail.allocated_amount)}
                </div>
              </div>
              <div className="fa-metric-tile">
                <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700 }}>SPENT AMOUNT</div>
                <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#DC2626', marginTop: '2px' }}>
                  {formatInr(detail.total_spent)}
                </div>
              </div>
              <div className="fa-metric-tile">
                <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700 }}>CURRENT BALANCE</div>
                <div
                  style={{
                    fontSize: '1.05rem',
                    fontWeight: 800,
                    color: detail.balance < 0 ? '#DC2626' : '#15803D',
                    marginTop: '2px',
                  }}
                >
                  {formatSignedInr(detail.balance)}
                </div>
              </div>
              {detail.expense_claim_status === 'APPROVED' && (
                <div className="fa-metric-tile">
                  <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700 }}>APPROVED EXPENSES</div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#0F172A', marginTop: '2px' }}>
                    {formatInr(detail.approved_expense_amount || 0)}
                  </div>
                </div>
              )}
            </div>

            {/* Separate Settlement Obligation Banner */}
            {detail.expense_claim_status === 'APPROVED' && (
              <div
                style={{
                  marginTop: '10px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  fontSize: '0.82rem',
                  fontWeight: 600,
                  background:
                    Number(detail.reimbursement_due || 0) > 0
                      ? '#FEF2F2'
                      : Number(detail.return_due || 0) > 0
                      ? '#ECFDF5'
                      : '#F0F9FF',
                  border: `1px solid ${
                    Number(detail.reimbursement_due || 0) > 0
                      ? '#FECACA'
                      : Number(detail.return_due || 0) > 0
                      ? '#A7F3D0'
                      : '#BAE6FD'
                  }`,
                  color: '#0F172A',
                }}
              >
                {Number(detail.reimbursement_due || 0) > 0 ? (
                  <>
                    <strong>Reimbursement Due:</strong> {formatInr(detail.reimbursement_due)} •{' '}
                    <span>Paid: {formatInr(detail.reimbursed_amount || 0)}</span> •{' '}
                    <span style={{ color: '#DC2626' }}>
                      Outstanding: {formatInr(detail.outstanding_reimbursement || 0)}
                    </span>
                  </>
                ) : Number(detail.return_due || 0) > 0 ? (
                  <>
                    <strong>Return to Accounts:</strong> {formatInr(detail.return_due)} •{' '}
                    <span>Received: {formatInr(detail.confirmed_returned_amount || 0)}</span> •{' '}
                    <span style={{ color: '#059669' }}>
                      Outstanding: {formatInr(detail.outstanding_return || 0)}
                    </span>
                  </>
                ) : (
                  <span>Final Settlement Balanced (₹0.00 additional transfer required).</span>
                )}
              </div>
            )}

            {detail.status === 'COMPLETED_NO_CLAIM' && (
              <div
                style={{
                  marginTop: '10px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  background: '#F1F5F9',
                  border: '1px solid #CBD5E1',
                  fontSize: '0.82rem',
                  color: '#334155',
                }}
              >
                <strong>Closed Without Claim:</strong>{' '}
                {detail.closed_without_claim_reason || 'Employee explicitly closed this zero-expense visit.'}
              </div>
            )}
          </div>

          {/* Decision Remarks / Correction Banner */}
          {(detail.decision_remarks || detail.approvals?.[0]?.remarks) &&
            ['CORRECTION_REQUESTED', 'REJECTED'].includes(detail.status) && (
              <div
                style={{
                  background: detail.status === 'REJECTED' ? '#FEF2F2' : '#FFFBEB',
                  border: `1px solid ${detail.status === 'REJECTED' ? '#FECACA' : '#FDE68A'}`,
                  color: detail.status === 'REJECTED' ? '#991B1B' : '#92400E',
                  borderRadius: '10px',
                  padding: '12px 14px',
                  marginBottom: '14px',
                  fontSize: '0.84rem',
                }}
              >
                <strong>{detail.status === 'REJECTED' ? 'Rejection Reason:' : 'Correction Requested:'}</strong>{' '}
                {detail.decision_remarks || detail.approvals?.[0]?.remarks}
              </div>
            )}

          {/* HR / Self-Approval Guard Notice */}
          {isManagement && isPendingReviewStatus(detail.status) && !reviewPermission.allowed && reviewPermission.reason && (
            <div
              style={{
                background: '#FEF3C7',
                border: '1px solid #FDE68A',
                color: '#92400E',
                borderRadius: '10px',
                padding: '12px 14px',
                marginBottom: '14px',
                fontSize: '0.83rem',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <AlertTriangle size={16} />
              <span>{reviewPermission.reason}</span>
            </div>
          )}

          {/* CEO / HR APPROVAL PANEL */}
          {reviewPermission.allowed && (
            <div
              style={{
                background: '#FFFBEB',
                border: '1px solid #FDE68A',
                borderRadius: '12px',
                padding: '14px',
                marginBottom: '16px',
              }}
            >
              <h4 style={{ margin: '0 0 10px 0', fontSize: '0.94rem', fontWeight: 800, color: '#92400E' }}>
                {isAdvanceApprovalStage
                  ? 'Review & Approve Requested Advance'
                  : detail.status === 'CLAIM_SUBMITTED'
                  ? 'Review & Verify Expense Claim'
                  : 'Verify Final Expenses & Calculate Settlement'}
              </h4>

              {isAdvanceApprovalStage ? (
                <div className="fa-form-grid-2">
                  <div className="form-group" style={{ marginBottom: '10px' }}>
                    <label>Approved Advance Amount (₹) *</label>
                    <input
                      type="number"
                      min="1"
                      max={detail.requested_amount}
                      step="0.01"
                      className="petty-cash-input"
                      style={{ width: '100%', fontWeight: 700 }}
                      value={approvedAdvanceInput}
                      onChange={(e) => setApprovedAdvanceInput(e.target.value)}
                    />
                  </div>
                  <div className="form-group" style={{ marginBottom: '10px' }}>
                    <label>Decision Remarks</label>
                    <input
                      type="text"
                      className="petty-cash-input"
                      style={{ width: '100%' }}
                      placeholder="Required for Reject / Correction"
                      value={decisionRemarks}
                      onChange={(e) => setDecisionRemarks(e.target.value)}
                    />
                  </div>
                </div>
              ) : (
                <>
                  <div
                    style={{
                      background: '#FFFFFF',
                      border: '1px solid #FDE68A',
                      borderRadius: '10px',
                      padding: '10px 12px',
                      marginBottom: '10px',
                      fontSize: '0.82rem',
                    }}
                  >
                    <div>
                      <strong>Approved Expense Total:</strong> {formatInr(liveVerifiedExpenseTotal)} (of{' '}
                      {formatInr(detail.total_spent)} recorded) •{' '}
                      <strong>Confirmed Advance:</strong> {formatInr(detail.allocated_amount)}
                    </div>
                    <div style={{ marginTop: '4px', fontWeight: 700, color: liveSettlementPreview < 0 ? '#DC2626' : '#059669' }}>
                      {liveSettlementPreview < 0
                        ? `Resulting Obligation → Accounts Reimburses Employee: ${formatInr(Math.abs(liveSettlementPreview))}`
                        : liveSettlementPreview > 0
                        ? `Resulting Obligation → Employee Returns to Accounts: ${formatInr(liveSettlementPreview)}`
                        : 'Resulting Obligation → Exact Match (₹0.00 Transfer — Will Mark Settled)'}
                    </div>
                  </div>
                  <div className="form-group" style={{ marginBottom: '10px' }}>
                    <label>Overall Verification Remarks</label>
                    <input
                      type="text"
                      className="petty-cash-input"
                      style={{ width: '100%' }}
                      placeholder="Add verification notes (required for Reject or Correction)"
                      value={decisionRemarks}
                      onChange={(e) => setDecisionRemarks(e.target.value)}
                    />
                  </div>
                </>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-danger btn-sm"
                  disabled={isWorking}
                  onClick={() => handleDecision('REJECTED')}
                >
                  <XCircle size={14} /> Reject
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={isWorking}
                  onClick={() => handleDecision('CORRECTION_REQUESTED')}
                >
                  Request Correction
                </button>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={isWorking}
                  onClick={() => handleDecision('APPROVED')}
                >
                  <CheckCircle2 size={14} />{' '}
                  {isAdvanceApprovalStage
                    ? 'Approve Advance'
                    : liveSettlementPreview === 0
                    ? 'Verify & Mark Settled'
                    : 'Approve & Send to Accounts'}
                </button>
              </div>
            </div>
          )}

          {/* ACCOUNTS INLINE ACTION PANEL */}
          {accountsActionKind && (
            <div
              style={{
                background: '#ECFEFF',
                border: '1px solid #A5F3FC',
                borderRadius: '12px',
                padding: '14px',
                marginBottom: '16px',
              }}
            >
              <h4 style={{ margin: '0 0 10px 0', fontSize: '0.94rem', fontWeight: 800, color: '#0E7490' }}>
                {accountsActionKind === 'ADVANCE'
                  ? `Accounts: Distribute Advance (Remaining: ${formatInr(
                      detail.advance_remaining_to_distribute ?? Math.max(0, detail.approved_amount - detail.allocated_amount)
                    )})`
                  : accountsActionKind === 'REIMBURSEMENT'
                  ? `Accounts: Pay Reimbursement (Due: ${formatInr(detail.outstanding_reimbursement || 0)})`
                  : `Accounts: Receive Balance Return (Due: ${formatInr(detail.outstanding_return || 0)})`}
              </h4>
              <div className="fa-form-grid-2">
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>{accountsActionKind === 'RETURN' ? 'Amount Received (₹) *' : 'Actual Payment (₹) *'}</label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    className="petty-cash-input"
                    style={{ width: '100%', fontWeight: 700 }}
                    value={accountsAmount}
                    onChange={(e) => setAccountsAmount(e.target.value)}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>{accountsActionKind === 'RETURN' ? 'Receipt Date *' : 'Payment Date *'}</label>
                  <input
                    type="date"
                    className="petty-cash-input"
                    style={{ width: '100%' }}
                    value={accountsDate}
                    onChange={(e) => setAccountsDate(e.target.value)}
                  />
                </div>
              </div>
              <div className="fa-form-grid-2">
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>Payment Mode *</label>
                  <select
                    className="petty-cash-select"
                    style={{ width: '100%' }}
                    value={accountsMode}
                    onChange={(e) => setAccountsMode(e.target.value)}
                  >
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="UPI">UPI</option>
                    <option value="Cash">Cash</option>
                    <option value="Cheque">Cheque</option>
                  </select>
                </div>
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>Transaction Reference / UTR</label>
                  <input
                    type="text"
                    className="petty-cash-input"
                    style={{ width: '100%' }}
                    placeholder="UTR / UPI Ref"
                    value={accountsRef}
                    onChange={(e) => setAccountsRef(e.target.value)}
                  />
                </div>
              </div>
              <div className="fa-form-grid-2">
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>
                    Proof{' '}
                    {accountsActionKind !== 'RETURN' && accountsMode !== 'Cash' ? (
                      <span style={{ color: '#EF4444' }}>*</span>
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
                        setAccountsProof(loaded.dataUrl);
                        setAccountsProofName(loaded.name);
                      } catch (err) {
                        setAccountsProof('');
                        setAccountsProofName('');
                        onActionError(err instanceof Error ? err.message : 'Unable to read proof file.');
                      }
                    }}
                  />
                  {accountsProofName && (
                    <div style={{ fontSize: '0.73rem', color: '#0E7490', marginTop: '3px' }}>
                      ✓ {accountsProofName}
                    </div>
                  )}
                </div>
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>Remarks</label>
                  <input
                    type="text"
                    className="petty-cash-input"
                    style={{ width: '100%' }}
                    placeholder="Optional payment note"
                    value={accountsRemarks}
                    onChange={(e) => setAccountsRemarks(e.target.value)}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={isWorking}
                  onClick={handleAccountsQuickConfirm}
                >
                  <CheckCircle2 size={14} />{' '}
                  {accountsActionKind === 'ADVANCE'
                    ? 'Confirm Advance Distribution'
                    : accountsActionKind === 'REIMBURSEMENT'
                    ? 'Confirm Reimbursement Payment'
                    : 'Confirm Balance Receipt'}
                </button>
              </div>
            </div>
          )}

          {/* DAILY EXPENSE REPORTS */}
          <div style={{ marginBottom: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '6px' }}>
              <h4 style={{ margin: 0, fontSize: '0.94rem', fontWeight: 700, color: '#0F172A' }}>
                Daily Expenses ({detail.daily_reports.length})
              </h4>
              <span style={{ fontSize: '0.76rem', color: '#64748B' }}>
                Mandatory bill proof required on every entry
              </span>
            </div>

            {/* Desktop Expenses Table */}
            <div className="petty-cash-table-wrapper fa-expense-desktop-table" style={{ marginBottom: 0 }}>
              <table className="petty-cash-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Category</th>
                    <th>Description</th>
                    <th style={{ textAlign: 'right' }}>Amount</th>
                    <th style={{ textAlign: 'center' }}>Bill Proof</th>
                    {(reviewPermission.allowed && isExpenseVerificationStage) && <th>Item Review</th>}
                    {canManageExpenses && <th style={{ textAlign: 'center' }}>Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {detail.daily_reports.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5 + (reviewPermission.allowed && isExpenseVerificationStage ? 1 : 0) + (canManageExpenses ? 1 : 0)}
                        style={{ textAlign: 'center', padding: '20px', color: '#94A3B8' }}
                      >
                        No daily expenses recorded yet.
                      </td>
                    </tr>
                  ) : (
                    detail.daily_reports.map((item) => {
                      const decisionEntry = itemDecisions[item.id] || { decision: 'APPROVED', remarks: '' };
                      return (
                        <tr key={item.id}>
                          <td style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{formatDateDDMMYYYY(item.expense_date)}</td>
                          <td>
                            <span className="status-pill neutral">{getCategoryLabel(item.category)}</span>
                          </td>
                          <td>
                            <div>{item.description}</div>
                            {item.approval_status && item.approval_status !== 'PENDING' && (
                              <div style={{ fontSize: '0.72rem', color: item.approval_status === 'REJECTED' ? '#DC2626' : '#059669', marginTop: '2px' }}>
                                {item.approval_status}
                                {item.reviewer_remarks ? ` — ${item.reviewer_remarks}` : ''}
                              </div>
                            )}
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>{formatInr(item.amount)}</td>
                          <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                            {item.attachment_path ? (
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                style={{ whiteSpace: 'nowrap' }}
                                onClick={() =>
                                  onViewProof(item.attachment_path!, `${getCategoryLabel(item.category)} Receipt`)
                                }
                              >
                                <FileText size={12} /> View Proof
                              </button>
                            ) : (
                              <span style={{ color: '#DC2626', fontSize: '0.75rem' }}>Missing</span>
                            )}
                          </td>
                          {reviewPermission.allowed && isExpenseVerificationStage && (
                            <td style={{ minWidth: '116px' }}>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                <select
                                  className="petty-cash-select"
                                  style={{ height: '32px', minWidth: '104px', width: '100%', fontSize: '0.78rem', padding: '2px 8px' }}
                                  value={decisionEntry.decision}
                                  onChange={(e) =>
                                    setItemDecisions((prev) => ({
                                      ...prev,
                                      [item.id]: {
                                        ...decisionEntry,
                                        decision: e.target.value as FieldAllowanceDecision,
                                      },
                                    }))
                                  }
                                >
                                  <option value="APPROVED">Approve</option>
                                  <option value="REJECTED">Reject</option>
                                </select>
                                {decisionEntry.decision !== 'APPROVED' && (
                                  <input
                                    type="text"
                                    className="petty-cash-input"
                                    style={{ height: '28px', fontSize: '0.74rem', padding: '2px 6px' }}
                                    placeholder="Rejection reason *"
                                    value={decisionEntry.remarks}
                                    onChange={(e) =>
                                      setItemDecisions((prev) => ({
                                        ...prev,
                                        [item.id]: { ...decisionEntry, remarks: e.target.value },
                                      }))
                                    }
                                  />
                                )}
                              </div>
                            </td>
                          )}
                          {canManageExpenses && (
                            <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                              <div style={{ display: 'inline-flex', gap: '4px' }}>
                                <button
                                  type="button"
                                  className="btn-secondary btn-sm"
                                  disabled={isWorking}
                                  onClick={() => handleStartEditExpense(item)}
                                  title="Edit expense"
                                >
                                  <Edit3 size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="btn-danger btn-sm"
                                  disabled={isWorking}
                                  onClick={() => handleDeleteExpense(item.id)}
                                  title="Delete expense"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Mobile Expenses Cards */}
            <div className="fa-expense-mobile-list">
              {detail.daily_reports.length === 0 ? (
                <div style={{ padding: '16px', textAlign: 'center', color: '#94A3B8', background: '#F8FAFC', borderRadius: '10px' }}>
                  No daily expenses recorded yet.
                </div>
              ) : (
                detail.daily_reports.map((item) => {
                  const decisionEntry = itemDecisions[item.id] || { decision: 'APPROVED', remarks: '' };
                  return (
                    <div key={item.id} className="fa-mobile-card" style={{ padding: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                        <span className="status-pill neutral">{getCategoryLabel(item.category)}</span>
                        <strong style={{ color: '#0F172A' }}>{formatInr(item.amount)}</strong>
                      </div>
                      <div style={{ fontSize: '0.82rem', fontWeight: 600 }}>{item.description}</div>
                      <div style={{ fontSize: '0.74rem', color: '#64748B' }}>{formatDateDDMMYYYY(item.expense_date)}</div>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        {item.attachment_path && (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() =>
                              onViewProof(item.attachment_path!, `${getCategoryLabel(item.category)} Receipt`)
                            }
                          >
                            <FileText size={12} /> View Proof
                          </button>
                        )}
                        {canManageExpenses && (
                          <>
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              onClick={() => handleStartEditExpense(item)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="btn-danger btn-sm"
                              onClick={() => handleDeleteExpense(item.id)}
                            >
                              Delete
                            </button>
                          </>
                        )}
                      </div>
                      {reviewPermission.allowed && isExpenseVerificationStage && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', paddingTop: '6px', borderTop: '1px solid #E2E8F0' }}>
                          <select
                            className="petty-cash-select"
                            value={decisionEntry.decision}
                            onChange={(e) =>
                              setItemDecisions((prev) => ({
                                ...prev,
                                [item.id]: { ...decisionEntry, decision: e.target.value as FieldAllowanceDecision },
                              }))
                            }
                          >
                            <option value="APPROVED">Approve Expense Item</option>
                            <option value="REJECTED">Reject Expense Item</option>
                          </select>
                          {decisionEntry.decision !== 'APPROVED' && (
                            <input
                              type="text"
                              className="petty-cash-input"
                              placeholder="Reason for rejecting this item *"
                              value={decisionEntry.remarks}
                              onChange={(e) =>
                                setItemDecisions((prev) => ({
                                  ...prev,
                                  [item.id]: { ...decisionEntry, remarks: e.target.value },
                                }))
                              }
                            />
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* ADD / EDIT DAILY EXPENSE FORM */}
          {canAddExpenses && (
            <div
              style={{
                background: '#F8FAFC',
                border: '1px solid #E2E8F0',
                borderRadius: '12px',
                padding: '14px',
                marginBottom: '14px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <h4 style={{ margin: 0, fontSize: '0.92rem', fontWeight: 700, color: '#0F172A' }}>
                  {editingReportId ? 'Edit Daily Expense Entry' : 'Add Daily Expense'}
                </h4>
                {editingReportId && (
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={() => {
                      setEditingReportId(null);
                      setExpense((prev) => ({ ...prev, amount: '', description: '', attachmentPath: '', fileName: '' }));
                    }}
                  >
                    Cancel Edit
                  </button>
                )}
              </div>

              <div className="fa-form-grid-3">
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>Expense Date *</label>
                  <input
                    type="date"
                    min={detail.start_date}
                    max={detail.end_date}
                    className="petty-cash-input"
                    style={{ width: '100%' }}
                    value={expense.expenseDate}
                    onChange={(e) => setExpense({ ...expense, expenseDate: e.target.value })}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>Category *</label>
                  <select
                    className="petty-cash-select"
                    style={{ width: '100%' }}
                    value={expense.category}
                    onChange={(e) => setExpense({ ...expense, category: e.target.value })}
                  >
                    {CATEGORY_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>Amount (₹) *</label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    className="petty-cash-input"
                    style={{ width: '100%', fontWeight: 700 }}
                    placeholder="0.00"
                    value={expense.amount}
                    onChange={(e) => setExpense({ ...expense, amount: e.target.value })}
                  />
                </div>
              </div>

              <div className="fa-form-grid-2">
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>Description *</label>
                  <input
                    type="text"
                    className="petty-cash-input"
                    style={{ width: '100%' }}
                    placeholder="e.g. Bus ticket / hotel room / lunch"
                    value={expense.description}
                    onChange={(e) => setExpense({ ...expense, description: e.target.value })}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>
                    Bill / Receipt Proof <span style={{ color: '#EF4444' }}>* (Mandatory)</span>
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
                        setUploadError('');
                        setExpense((prev) => ({
                          ...prev,
                          attachmentPath: loaded.dataUrl,
                          fileName: loaded.name,
                        }));
                      } catch (err) {
                        const msg = err instanceof Error ? err.message : 'Receipt upload failed.';
                        setUploadError(msg);
                        setExpense((prev) => ({ ...prev, attachmentPath: '', fileName: '' }));
                        onActionError(msg);
                      }
                    }}
                  />
                  {expense.fileName && !uploadError && (
                    <div style={{ fontSize: '0.74rem', color: '#0E7490', marginTop: '4px', fontWeight: 600 }}>
                      ✓ {expense.fileName}
                    </div>
                  )}
                  {uploadError && (
                    <div style={{ fontSize: '0.74rem', color: '#DC2626', marginTop: '4px', fontWeight: 600 }}>
                      {uploadError}
                    </div>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={
                    isWorking ||
                    !expense.amount ||
                    !expense.description.trim() ||
                    !expense.attachmentPath ||
                    Boolean(uploadError)
                  }
                  onClick={handleSaveDailyExpense}
                >
                  <Plus size={14} /> {editingReportId ? 'Update Expense' : 'Add Daily Expense'}
                </button>
              </div>
            </div>
          )}

          {/* EXPLICIT COMPLETE WITHOUT CLAIM CONFIRMATION PANEL */}
          {showNoClaimConfirm && canCompleteWithoutClaim && (
            <div
              style={{
                background: '#FFFBEB',
                border: '1px solid #FDE68A',
                borderRadius: '12px',
                padding: '14px',
                marginBottom: '14px',
              }}
            >
              <div style={{ fontWeight: 800, color: '#92400E', marginBottom: '6px' }}>
                Confirm Complete Without Claim (Zero Expenses)
              </div>
              <p style={{ margin: '0 0 10px 0', fontSize: '0.82rem', color: '#78350F' }}>
                This will close visit <strong>{detail.trip_code}</strong> as{' '}
                <strong>Completed — No Claim</strong> with ₹0 expenses. No reimbursement will be created.
              </p>
              <input
                type="text"
                className="petty-cash-input"
                style={{ width: '100%', marginBottom: '10px' }}
                placeholder="Optional note (e.g. Company transport provided, no personal expense)"
                value={noClaimReason}
                onChange={(e) => setNoClaimReason(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => setShowNoClaimConfirm(false)}
                >
                  Back
                </button>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={isWorking}
                  onClick={handleCompleteWithoutClaim}
                >
                  <CheckCircle2 size={14} /> Confirm Close — No Claim
                </button>
              </div>
            </div>
          )}

          {/* EMPLOYEE INITIATE BALANCE RETURN PANEL */}
          {showReturnForm && canEmployeeReturnBalance && (
            <div
              style={{
                background: '#ECFDF5',
                border: '1px solid #A7F3D0',
                borderRadius: '12px',
                padding: '14px',
                marginBottom: '14px',
              }}
            >
              <h4 style={{ margin: '0 0 10px 0', fontSize: '0.92rem', fontWeight: 800, color: '#065F46' }}>
                Initiate Balance Return to Accounts (Outstanding: {formatInr(detail.outstanding_return || 0)})
              </h4>
              <div className="fa-form-grid-2">
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>Return Amount (₹) *</label>
                  <input
                    type="number"
                    min="0.01"
                    max={detail.outstanding_return || 0}
                    step="0.01"
                    className="petty-cash-input"
                    style={{ width: '100%', fontWeight: 700 }}
                    value={returnAmount}
                    onChange={(e) => setReturnAmount(e.target.value)}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>Payment Mode *</label>
                  <select
                    className="petty-cash-select"
                    style={{ width: '100%' }}
                    value={returnMode}
                    onChange={(e) => setReturnMode(e.target.value)}
                  >
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="UPI">UPI</option>
                    <option value="Cash">Cash</option>
                    <option value="Cheque">Cheque</option>
                  </select>
                </div>
              </div>
              <div className="fa-form-grid-2">
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>Reference / UTR</label>
                  <input
                    type="text"
                    className="petty-cash-input"
                    style={{ width: '100%' }}
                    placeholder="UTR / UPI Ref"
                    value={returnReference}
                    onChange={(e) => setReturnReference(e.target.value)}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>Transfer Proof (Optional)</label>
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
                        setReturnProof(loaded.dataUrl);
                        setReturnProofName(loaded.name);
                      } catch (err) {
                        onActionError(err instanceof Error ? err.message : 'Unable to read proof file.');
                      }
                    }}
                  />
                  {returnProofName && (
                    <div style={{ fontSize: '0.73rem', color: '#059669', marginTop: '3px' }}>
                      ✓ {returnProofName}
                    </div>
                  )}
                </div>
              </div>
              <div className="form-group" style={{ marginBottom: '10px' }}>
                <label>Remarks</label>
                <input
                  type="text"
                  className="petty-cash-input"
                  style={{ width: '100%' }}
                  placeholder="Optional return notes"
                  value={returnRemarks}
                  onChange={(e) => setReturnRemarks(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button type="button" className="btn-secondary btn-sm" onClick={() => setShowReturnForm(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={isWorking}
                  onClick={handleInitiateBalanceReturn}
                >
                  <Send size={14} /> Submit Return to Accounts
                </button>
              </div>
            </div>
          )}

          {/* CANCEL VISIT CONFIRMATION */}
          {showCancelConfirm && canCancelVisit && (
            <div
              style={{
                background: '#FEF2F2',
                border: '1px solid #FECACA',
                borderRadius: '12px',
                padding: '14px',
                marginBottom: '14px',
              }}
            >
              <div style={{ fontWeight: 700, color: '#991B1B', marginBottom: '6px' }}>Cancel Field Visit</div>
              <input
                type="text"
                className="petty-cash-input"
                style={{ width: '100%', marginBottom: '10px' }}
                placeholder="Reason for cancellation *"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button type="button" className="btn-secondary btn-sm" onClick={() => setShowCancelConfirm(false)}>
                  Back
                </button>
                <button type="button" className="btn-danger btn-sm" disabled={isWorking} onClick={handleCancelVisit}>
                  Confirm Cancel Visit
                </button>
              </div>
            </div>
          )}

          {/* CONFIRMED FINANCIAL TRANSACTIONS LEDGER */}
          {detail.distributions.length > 0 && (
            <div style={{ marginTop: '12px' }}>
              <h4 style={{ margin: '0 0 8px 0', fontSize: '0.9rem', fontWeight: 700, color: '#0F172A' }}>
                Financial Transactions ({detail.distributions.length})
              </h4>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {detail.distributions.map((tx) => (
                  <div
                    key={tx.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '10px',
                      flexWrap: 'wrap',
                      padding: '8px 12px',
                      background: '#F8FAFC',
                      border: '1px solid #E2E8F0',
                      borderRadius: '8px',
                      fontSize: '0.8rem',
                    }}
                  >
                    <div>
                      <strong>{getTransactionTypeLabel(tx.transaction_type)}</strong> • {tx.payment_method}
                      {tx.reference_number ? ` (${tx.reference_number})` : ''} • {formatDateDDMMYYYY(tx.distribution_date)}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <strong>{formatInr(tx.distributed_amount)}</strong>
                      {tx.payment_proof_path && (
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          onClick={() => onViewProof(tx.payment_proof_path!, `${detail.trip_code} Payment Proof`)}
                        >
                          Proof
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="modal-footer" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {isOwner && ['DRAFT', 'CORRECTION_REQUESTED'].includes(detail.status) && (
              <button type="button" className="btn-secondary btn-sm" onClick={onEdit} disabled={isWorking}>
                <Edit3 size={14} /> Edit Request Details
              </button>
            )}

            {canCompleteWithClaim && (
              <button type="button" className="btn-primary btn-sm" onClick={handleCompleteVisit} disabled={isWorking}>
                <CheckCircle2 size={14} />{' '}
                {!detail.advance_required ? 'Complete Field Visit & Submit Claim' : 'Complete Visit & Submit Final Report'}
              </button>
            )}

            {canCompleteWithoutClaim && !showNoClaimConfirm && (
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => setShowNoClaimConfirm(true)}
                disabled={isWorking}
              >
                Complete Without Claim
              </button>
            )}

            {canEmployeeReturnBalance && !showReturnForm && (
              <button
                type="button"
                className="btn-primary btn-sm"
                onClick={() => setShowReturnForm(true)}
                disabled={isWorking}
              >
                <Send size={14} /> Return Balance ({formatInr(detail.outstanding_return || 0)})
              </button>
            )}

            {canCancelVisit && !showCancelConfirm && (
              <button
                type="button"
                className="btn-secondary btn-sm"
                style={{ color: '#B91C1C' }}
                onClick={() => setShowCancelConfirm(true)}
                disabled={isWorking}
              >
                Cancel Visit
              </button>
            )}
          </div>

          <button type="button" className="btn-secondary" onClick={onClose} disabled={isWorking}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
