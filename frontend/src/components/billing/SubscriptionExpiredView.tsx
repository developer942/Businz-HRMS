import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, CreditCard, LogOut } from 'lucide-react';
import { saasService, type SaasPlanRecord } from '../../services/saasService';

interface SubscriptionExpiredViewProps {
  companyName?: string;
  statusCode?: string;
  onLogout: () => void;
}

export const SubscriptionExpiredView: React.FC<SubscriptionExpiredViewProps> = ({
  companyName,
  statusCode,
  onLogout,
}) => {
  const [plans, setPlans] = useState<SaasPlanRecord[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [planCode, setPlanCode] = useState('STANDARD');
  const [billingPeriod, setBillingPeriod] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const [amount, setAmount] = useState('4999');
  const [paymentMethod, setPaymentMethod] = useState('BANK_TRANSFER');
  const [paymentReference, setPaymentReference] = useState('');
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadBilling = async () => {
    try {
      const data = await saasService.getBillingStatus();
      setPlans(data.availablePlans || []);
      setPayments(data.payments || []);
      if (data.subscription?.planCode && data.subscription.planCode !== 'GRANDFATHERED_VRM') {
        setPlanCode(data.subscription.planCode);
      }
    } catch {
      // Non-fatal
    }
  };

  useEffect(() => {
    void loadBilling();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setMessage(null);
    try {
      await saasService.submitBillingPayment({
        planCode,
        billingPeriod,
        amount: Number(amount),
        paymentMethod,
        paymentReference,
      });
      setPaymentReference('');
      setMessage({
        type: 'ok',
        text: 'Payment reference submitted as PAYMENT_PENDING. Access will reactivate automatically after BUSINZ Platform verification.',
      });
      await loadBilling();
    } catch (err: any) {
      setMessage({ type: 'err', text: err?.message || 'Unable to submit renewal payment.' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', background: '#F7F9FC', display: 'grid', placeItems: 'center', padding: 24, fontFamily: "'DM Sans', sans-serif" }}>
      <div style={{ background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', maxWidth: 560, width: '100%', padding: 28, boxShadow: '0 20px 25px -5px rgba(0,0,0,0.06)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ width: 40, height: 40, borderRadius: 12, background: '#FEF3C7', color: '#D97706', display: 'grid', placeItems: 'center' }}>
              <AlertTriangle size={20} />
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: '1.2rem', color: '#1E293B' }}>Subscription Access Restricted</h1>
              <div style={{ fontSize: '0.8rem', color: '#64748B' }}>
                {companyName || 'Company Workspace'} · Status: {statusCode || 'EXPIRED'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 12px', borderRadius: 10, border: '1px solid #E2E8F0', background: '#FFFFFF', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600 }}
          >
            <LogOut size={14} /> Sign Out
          </button>
        </div>

        <p style={{ fontSize: '0.88rem', color: '#475569', lineHeight: 1.5, marginBottom: 20 }}>
          Your workspace subscription or free trial has ended. All your employee records, payroll, attendance, and documents remain safely preserved. Submit your renewal payment reference below to request reactivation.
        </p>

        {message && (
          <div
            style={{
              marginBottom: 14,
              padding: '10px 14px',
              borderRadius: 12,
              background: message.type === 'ok' ? '#ECFEFF' : '#FEE2E2',
              color: message.type === 'ok' ? '#0E7490' : '#B91C1C',
              fontSize: '0.84rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            {message.type === 'ok' && <CheckCircle2 size={16} />}
            {message.text}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <select value={planCode} onChange={(e) => setPlanCode(e.target.value)} style={{ padding: 10, borderRadius: 10, border: '1px solid #E2E8F0' }}>
              {(plans.length > 0 ? plans : [{ code: 'BASIC', name: 'Basic' }, { code: 'STANDARD', name: 'Standard' }, { code: 'ADVANCED', name: 'Advanced' }]).map((p: any) => (
                <option key={p.code} value={p.code}>{p.name || p.code}</option>
              ))}
            </select>
            <select value={billingPeriod} onChange={(e) => setBillingPeriod(e.target.value as any)} style={{ padding: 10, borderRadius: 10, border: '1px solid #E2E8F0' }}>
              <option value="MONTHLY">Monthly (30 days)</option>
              <option value="ANNUAL">Annual (365 days)</option>
            </select>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <input type="number" min={1} required placeholder="Amount (INR)" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ padding: 10, borderRadius: 10, border: '1px solid #E2E8F0' }} />
            <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} style={{ padding: 10, borderRadius: 10, border: '1px solid #E2E8F0' }}>
              <option value="BANK_TRANSFER">Bank Transfer / NEFT</option>
              <option value="UPI">UPI</option>
              <option value="CHEQUE">Cheque</option>
            </select>
          </div>
          <input
            required
            placeholder="Transaction / UTR Payment Reference"
            value={paymentReference}
            onChange={(e) => setPaymentReference(e.target.value)}
            style={{ padding: 10, borderRadius: 10, border: '1px solid #E2E8F0' }}
          />
          <button
            type="submit"
            disabled={submitting}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              padding: '11px 16px',
              borderRadius: 12,
              border: 'none',
              background: '#0E7490',
              color: '#FFFFFF',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <CreditCard size={16} /> {submitting ? 'Submitting…' : 'Submit Renewal Payment'}
          </button>
        </form>

        {payments.length > 0 && (
          <div style={{ marginTop: 18, borderTop: '1px solid #E7ECF3', paddingTop: 12 }}>
            <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#64748B', marginBottom: 6 }}>Recent Submissions</div>
            {payments.slice(0, 3).map((p) => (
              <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', padding: '4px 0', color: '#334155' }}>
                <span>{p.payment_reference} (₹{p.amount})</span>
                <span style={{ fontWeight: 600 }}>{p.status}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
