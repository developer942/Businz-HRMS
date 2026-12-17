import React, { useEffect, useState } from 'react';
import { CheckCircle2, FileText, Plus, X, XCircle } from 'lucide-react';
import { saasService } from '../../services/saasService';
import {
  PORTAL_UI,
  formatCurrencyINR,
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY,
  formatStatusLabel,
  getStatusBadgeStyle,
} from './portalHelpers';
import { PortalStateCard } from './PortalStateCard';

export type PaymentTabKey = 'TO_VERIFY' | 'APPROVED' | 'REJECTED' | 'OVERDUE';

interface PaymentsViewProps {
  initialTab?: PaymentTabKey;
  onOpenRecordPayment: (companyId?: string) => void;
  onChanged: () => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

export const PaymentsView: React.FC<PaymentsViewProps> = ({
  initialTab = 'TO_VERIFY',
  onOpenRecordPayment,
  onChanged,
  onNotify,
}) => {
  const [tab, setTab] = useState<PaymentTabKey>(initialTab);
  const [rows, setRows] = useState<any[]>([]);
  const [counts, setCounts] = useState<Record<PaymentTabKey, number>>({
    TO_VERIFY: 0,
    APPROVED: 0,
    REJECTED: 0,
    OVERDUE: 0,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reviewModal, setReviewModal] = useState<{ payment: any; action: 'VERIFY' | 'REJECT' } | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const loadTab = async (activeTab: PaymentTabKey) => {
    setLoading(true);
    setError(null);
    try {
      const [toVerify, approved, rejected, overdue] = await Promise.all([
        saasService.listPayments({ tab: 'TO_VERIFY' }),
        saasService.listPayments({ tab: 'APPROVED' }),
        saasService.listPayments({ tab: 'REJECTED' }),
        saasService.listPayments({ tab: 'OVERDUE' }),
      ]);
      setCounts({
        TO_VERIFY: toVerify.length,
        APPROVED: approved.length,
        REJECTED: rejected.length,
        OVERDUE: overdue.length,
      });
      if (activeTab === 'TO_VERIFY') setRows(toVerify);
      else if (activeTab === 'APPROVED') setRows(approved);
      else if (activeTab === 'REJECTED') setRows(rejected);
      else setRows(overdue);
    } catch (err: any) {
      const msg = err?.message || 'Cannot connect to the database. Please try again.';
      setError(msg);
      onNotify('error', msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTab(tab);
  }, [tab]);

  const handleReviewSubmit = async () => {
    if (!reviewModal) return;
    if (reviewModal.action === 'REJECT' && reason.trim().length < 3) {
      onNotify('error', 'Please enter a rejection reason (at least 3 characters).');
      return;
    }
    setSubmitting(true);
    try {
      await saasService.verifyPayment(
        reviewModal.payment.id,
        reviewModal.action,
        reason.trim() || (reviewModal.action === 'VERIFY' ? 'Payment verified and approved' : '')
      );
      setReviewModal(null);
      setReason('');
      onNotify(
        'success',
        reviewModal.action === 'VERIFY'
          ? 'Payment approved and company subscription renewed.'
          : 'Payment rejected.'
      );
      await loadTab(tab);
      onChanged();
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not update payment.');
    } finally {
      setSubmitting(false);
    }
  };

  const tabDefs: Array<{ key: PaymentTabKey; label: string }> = [
    { key: 'TO_VERIFY', label: 'To Verify' },
    { key: 'APPROVED', label: 'Approved' },
    { key: 'REJECTED', label: 'Rejected' },
    { key: 'OVERDUE', label: 'Overdue' },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: PORTAL_UI.gap }}>
      {/* Single Page Title & Action Button in One Line */}
      <div className="sa-page-header">
        <div className="sa-page-header-left">
          <h2 style={PORTAL_UI.pageTitle}>Payments</h2>
          <p style={PORTAL_UI.pageSubtitle}>
            Verify manual transfers, track approved renewals, and follow up on overdue accounts.
          </p>
        </div>
        <div className="sa-page-actions">
          <button
            type="button"
            className="sa-btn-primary"
            onClick={() => onOpenRecordPayment()}
            style={PORTAL_UI.btnPrimary}
          >
            <Plus size={16} /> Record Payment
          </button>
        </div>
      </div>

      {/* Tabs (40px height) */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {tabDefs.map((t) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                height: 40,
                padding: '0 16px',
                borderRadius: 12,
                border: active ? '1px solid #0E7490' : '1px solid #E7ECF3',
                background: active ? '#0E7490' : '#FFFFFF',
                color: active ? '#FFFFFF' : '#334155',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              <span>{t.label}</span>
              <span
                style={{
                  padding: '1px 7px',
                  borderRadius: 9999,
                  fontSize: 11,
                  background: active ? 'rgba(255,255,255,0.22)' : '#F1F5F9',
                  color: active ? '#FFFFFF' : '#475569',
                }}
              >
                {counts[t.key]}
              </span>
            </button>
          );
        })}
      </div>

      {/* Table / Loading / Error / Empty */}
      {loading ? (
        <PortalStateCard variant="loading" message="Loading payments…" />
      ) : error ? (
        <PortalStateCard variant="error" title="Unable to Load Payments" message={error} onRetry={() => void loadTab(tab)} />
      ) : rows.length === 0 ? (
        <PortalStateCard
          variant="empty"
          title={`No ${tabDefs.find((t) => t.key === tab)?.label || ''} Payments`}
          message={`No records in "${tabDefs.find((t) => t.key === tab)?.label}".`}
        />
      ) : (
        <div style={PORTAL_UI.tableCard}>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3' }}>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 16px' }}>Company</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Reference</th>
                  <th style={{ ...PORTAL_UI.thRight, padding: '12px 14px' }}>Amount</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Proof</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Period</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Status</th>
                  <th style={{ ...PORTAL_UI.thRight, padding: '12px 16px' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id} style={{ height: 62, borderBottom: '1px solid #F1F5F9' }}>
                    <td style={{ padding: '12px 16px', maxWidth: 220, verticalAlign: 'middle' }}>
                      <div
                        title={p.company_name || p.company_id}
                        style={{ fontWeight: 600, color: '#1E293B', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      >
                        {p.company_name || p.company_id}
                      </div>
                      <div style={{ fontSize: 11.5, color: '#64748B', marginTop: 2, whiteSpace: 'nowrap' }}>{p.plan_name || p.plan_code}</div>
                    </td>
                    <td style={{ padding: '12px 14px', whiteSpace: 'nowrap', verticalAlign: 'middle' }}>
                      <div style={{ fontWeight: 600, color: '#1E293B' }}>{p.payment_reference}</div>
                      <div style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>{p.payment_method || 'Bank Transfer'}</div>
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'right', fontWeight: 700, color: '#1E293B', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', verticalAlign: 'middle' }}>
                      {formatCurrencyINR(p.amount, p.currency)}
                    </td>
                    <td style={{ padding: '12px 14px', fontSize: 13, maxWidth: 180, verticalAlign: 'middle' }}>
                      {p.proof_url ? (
                        <a href={p.proof_url} target="_blank" rel="noreferrer" title={p.proof_filename || 'View proof'} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#0E7490', fontWeight: 600, whiteSpace: 'nowrap' }}>
                          <FileText size={14} /> {p.proof_filename || 'View proof'}
                        </a>
                      ) : p.proof_filename ? (
                        <span title={p.proof_filename} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#475569', whiteSpace: 'nowrap' }}>
                          <FileText size={14} /> {p.proof_filename}
                        </span>
                      ) : (
                        <span style={{ color: '#94A3B8' }}>None attached</span>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', fontSize: 13, color: '#475569', whiteSpace: 'nowrap', verticalAlign: 'middle' }}>
                      <div style={{ fontWeight: 500, color: '#1E293B' }}>{p.billing_period}</div>
                      <div style={{ fontSize: 11.5, color: '#64748B', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                        {p.period_start && p.period_end
                          ? `${formatDateDDMMYYYY(p.period_start)} → ${formatDateDDMMYYYY(p.period_end)}`
                          : p.due_date
                            ? `Due ${formatDateDDMMYYYY(p.due_date)}`
                            : formatDateTimeDDMMYYYY(p.created_at)}
                      </div>
                    </td>
                    <td style={{ padding: '12px 14px', whiteSpace: 'nowrap', verticalAlign: 'middle' }}>
                      <span style={{ ...getStatusBadgeStyle(p.status), display: 'inline-block', whiteSpace: 'nowrap', padding: '3px 10px', borderRadius: 9999, fontSize: 11.5, fontWeight: 600 }}>
                        {formatStatusLabel(p.status)}
                      </span>
                      {p.rejection_reason && (
                        <div style={{ fontSize: 11.5, color: '#B91C1C', marginTop: 3 }}>{p.rejection_reason}</div>
                      )}
                    </td>
                    <td style={{ padding: '12px 16px', textAlign: 'right', whiteSpace: 'nowrap', verticalAlign: 'middle' }}>
                      {tab === 'TO_VERIFY' ? (
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            type="button"
                            onClick={() => {
                              setReason('');
                              setReviewModal({ payment: p, action: 'VERIFY' });
                            }}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 32, padding: '0 12px', borderRadius: 8, border: 'none', background: '#15803D', color: '#FFFFFF', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                          >
                            <CheckCircle2 size={13} /> Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReason('');
                              setReviewModal({ payment: p, action: 'REJECT' });
                            }}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 32, padding: '0 12px', borderRadius: 8, border: '1px solid #FECACA', background: '#FEF2F2', color: '#B91C1C', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                          >
                            <XCircle size={13} /> Reject
                          </button>
                        </div>
                      ) : tab === 'OVERDUE' ? (
                        <button
                          type="button"
                          onClick={() => onOpenRecordPayment(p.company_id)}
                          style={{ height: 32, padding: '0 12px', borderRadius: 8, border: 'none', background: '#0E7490', color: '#FFFFFF', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                        >
                          Record Payment
                        </button>
                      ) : (
                        <span style={{ fontSize: 12, color: '#64748B' }}>
                          {p.verified_by ? `By ${p.verified_by}` : '—'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Approve / Reject Modal */}
      {reviewModal && (
        <div style={PORTAL_UI.modalOverlay}>
          <div style={{ width: '100%', maxWidth: 480, background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)', overflow: 'hidden' }}>
            <div style={PORTAL_UI.modalHeader}>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1E293B' }}>
                {reviewModal.action === 'VERIFY' ? 'Approve Payment' : 'Reject Payment'}
              </h3>
              <button type="button" onClick={() => setReviewModal(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748B', padding: 4 }} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div style={PORTAL_UI.modalBody}>
              <div style={{ padding: 14, borderRadius: 12, background: '#F8FAFC', fontSize: 13 }}>
                <div><strong>{reviewModal.payment.company_name}</strong></div>
                <div style={{ color: '#475569', marginTop: 4 }}>
                  {formatCurrencyINR(reviewModal.payment.amount, reviewModal.payment.currency)} · Ref: {reviewModal.payment.payment_reference}
                </div>
              </div>
              <div>
                <label style={PORTAL_UI.label}>
                  {reviewModal.action === 'REJECT' ? 'Rejection Reason (required) *' : 'Approval Note (optional)'}
                </label>
                <textarea
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={reviewModal.action === 'REJECT' ? 'Explain why this payment could not be verified…' : 'e.g. Bank transfer confirmed in statement'}
                  style={PORTAL_UI.textarea}
                />
              </div>
            </div>
            <div style={PORTAL_UI.modalFooter}>
              <button type="button" className="sa-btn-secondary" onClick={() => setReviewModal(null)} style={PORTAL_UI.btnSecondary}>
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleReviewSubmit}
                style={{
                  ...PORTAL_UI.btnPrimary,
                  background: reviewModal.action === 'VERIFY' ? '#15803D' : '#DC2626',
                }}
              >
                {submitting ? 'Saving…' : reviewModal.action === 'VERIFY' ? 'Approve & Renew' : 'Reject Payment'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
