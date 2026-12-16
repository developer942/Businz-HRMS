import React, { useEffect, useState } from 'react';
import { CheckCircle2, FileText, Plus, X, XCircle } from 'lucide-react';
import { saasService } from '../../services/saasService';
import {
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700, color: '#1E293B' }}>Payments</h2>
          <p style={{ margin: '4px 0 0', fontSize: 14, color: '#64748B' }}>
            Verify manual subscription transfers, track approved renewals, and follow up on overdue accounts.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenRecordPayment()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            background: '#0E7490',
            color: '#FFFFFF',
            border: 'none',
            borderRadius: 12,
            padding: '10px 16px',
            fontSize: 14,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <Plus size={16} /> Record Payment
        </button>
      </div>

      {/* Tabs */}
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
                padding: '9px 16px',
                borderRadius: 12,
                border: active ? '1px solid #0E7490' : '1px solid #E7ECF3',
                background: active ? '#0E7490' : '#FFFFFF',
                color: active ? '#FFFFFF' : '#334155',
                fontSize: 14,
                fontWeight: 600,
                cursor: 'pointer',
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
      <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead>
              <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B', fontSize: 12, textTransform: 'uppercase' }}>
                <th style={{ padding: '12px 16px' }}>Company</th>
                <th style={{ padding: '12px 14px' }}>Reference</th>
                <th style={{ padding: '12px 14px' }}>Amount</th>
                <th style={{ padding: '12px 14px' }}>Proof</th>
                <th style={{ padding: '12px 14px' }}>Period</th>
                <th style={{ padding: '12px 14px' }}>Status</th>
                <th style={{ padding: '12px 16px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                  <tr key={p.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                    <td style={{ padding: '13px 16px' }}>
                      <div style={{ fontWeight: 600, color: '#1E293B' }}>{p.company_name || p.company_id}</div>
                      <div style={{ fontSize: 12, color: '#64748B' }}>{p.plan_name || p.plan_code}</div>
                    </td>
                    <td style={{ padding: '13px 14px' }}>
                      <div style={{ fontWeight: 600, color: '#1E293B' }}>{p.payment_reference}</div>
                      <div style={{ fontSize: 12, color: '#64748B' }}>{p.payment_method || 'Bank Transfer'}</div>
                    </td>
                    <td style={{ padding: '13px 14px', fontWeight: 700, color: '#1E293B', whiteSpace: 'nowrap' }}>
                      {formatCurrencyINR(p.amount, p.currency)}
                    </td>
                    <td style={{ padding: '13px 14px', fontSize: 13 }}>
                      {p.proof_url ? (
                        <a href={p.proof_url} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#0E7490', fontWeight: 600 }}>
                          <FileText size={14} /> {p.proof_filename || 'View proof'}
                        </a>
                      ) : p.proof_filename ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#475569' }}>
                          <FileText size={14} /> {p.proof_filename}
                        </span>
                      ) : (
                        <span style={{ color: '#94A3B8' }}>None attached</span>
                      )}
                    </td>
                    <td style={{ padding: '13px 14px', fontSize: 13, color: '#475569' }}>
                      <div>{p.billing_period}</div>
                      <div style={{ fontSize: 11, color: '#64748B' }}>
                        {p.period_start && p.period_end
                          ? `${formatDateDDMMYYYY(p.period_start)} → ${formatDateDDMMYYYY(p.period_end)}`
                          : p.due_date
                            ? `Due ${formatDateDDMMYYYY(p.due_date)}`
                            : formatDateTimeDDMMYYYY(p.created_at)}
                      </div>
                    </td>
                    <td style={{ padding: '13px 14px', whiteSpace: 'nowrap' }}>
                      <span style={{ ...getStatusBadgeStyle(p.status), display: 'inline-block', whiteSpace: 'nowrap', padding: '3px 10px', borderRadius: 9999, fontSize: 12, fontWeight: 600 }}>
                        {formatStatusLabel(p.status)}
                      </span>
                      {p.rejection_reason && (
                        <div style={{ fontSize: 11, color: '#B91C1C', marginTop: 4 }}>{p.rejection_reason}</div>
                      )}
                    </td>
                    <td style={{ padding: '13px 16px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {tab === 'TO_VERIFY' ? (
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            type="button"
                            onClick={() => {
                              setReason('');
                              setReviewModal({ payment: p, action: 'VERIFY' });
                            }}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 12px', borderRadius: 9, border: 'none', background: '#15803D', color: '#FFFFFF', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                          >
                            <CheckCircle2 size={13} /> Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReason('');
                              setReviewModal({ payment: p, action: 'REJECT' });
                            }}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 12px', borderRadius: 9, border: '1px solid #FECACA', background: '#FEF2F2', color: '#B91C1C', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                          >
                            <XCircle size={13} /> Reject
                          </button>
                        </div>
                      ) : tab === 'OVERDUE' ? (
                        <button
                          type="button"
                          onClick={() => onOpenRecordPayment(p.company_id)}
                          style={{ padding: '6px 12px', borderRadius: 9, border: 'none', background: '#0E7490', color: '#FFFFFF', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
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
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.45)', display: 'grid', placeItems: 'center', padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 460, background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)' }}>
            <div style={{ padding: '16px 22px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#1E293B' }}>
                {reviewModal.action === 'VERIFY' ? 'Approve Payment' : 'Reject Payment'}
              </h3>
              <button type="button" onClick={() => setReviewModal(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748B' }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ padding: 12, borderRadius: 12, background: '#F8FAFC', fontSize: 13 }}>
                <div><strong>{reviewModal.payment.company_name}</strong></div>
                <div style={{ color: '#475569', marginTop: 4 }}>
                  {formatCurrencyINR(reviewModal.payment.amount, reviewModal.payment.currency)} · Ref: {reviewModal.payment.payment_reference}
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>
                  {reviewModal.action === 'REJECT' ? 'Rejection Reason (required) *' : 'Approval Note (optional)'}
                </label>
                <textarea
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={reviewModal.action === 'REJECT' ? 'Explain why this payment could not be verified…' : 'e.g. Bank transfer confirmed in statement'}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }}
                />
              </div>
            </div>
            <div style={{ padding: '14px 22px', borderTop: '1px solid #E7ECF3', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => setReviewModal(null)} style={{ padding: '8px 16px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#334155', fontWeight: 600, cursor: 'pointer' }}>
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleReviewSubmit}
                style={{
                  padding: '8px 16px',
                  borderRadius: 10,
                  border: 'none',
                  background: reviewModal.action === 'VERIFY' ? '#15803D' : '#DC2626',
                  color: '#FFFFFF',
                  fontWeight: 600,
                  cursor: 'pointer',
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
