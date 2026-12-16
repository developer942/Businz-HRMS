import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  CreditCard,
  Layers,
  RefreshCw,
  Shield,
  Users,
  XCircle,
} from 'lucide-react';
import { saasService, type WorkspaceEntitlements } from '../../services/saasService';
import {
  formatBillingCycleLabel,
  formatCurrencyINR,
  formatDateDDMMYYYY,
  formatPlanName,
  formatStatusLabel,
  getStatusBadgeStyle,
  isLocalTestEnvironment,
} from '../platform/portalHelpers';
import { PortalStateCard } from '../platform/PortalStateCard';

export const MyPlanPage: React.FC = () => {
  const [data, setData] = useState<WorkspaceEntitlements | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const localTest = isLocalTestEnvironment();

  const loadPlan = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await saasService.getWorkspaceEntitlements();
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Cannot connect to the database. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPlan();
  }, []);

  const groupedModules = useMemo(() => {
    const mods = data?.modules || [];
    const map = new Map<string, typeof mods>();
    for (const m of mods) {
      const cat = m.category || 'General';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(m);
    }
    return Array.from(map.entries());
  }, [data?.modules]);

  if (loading && !data) {
    return (
      <div style={{ padding: 24 }}>
        <PortalStateCard variant="loading" message="Loading your subscription plan…" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div style={{ padding: 24 }}>
        <PortalStateCard
          variant="error"
          title="Unable to Load Plan Details"
          message={error}
          onRetry={() => void loadPlan()}
        />
      </div>
    );
  }

  if (!data) {
    return (
      <div style={{ padding: 24 }}>
        <PortalStateCard variant="empty" title="No Plan Found" message="Subscription information is not available yet." />
      </div>
    );
  }

  const isLegacy = Boolean(data.isGrandfathered);
  const activeCount = data.employeeUsage?.activeCount ?? 0;
  const maxEmployees = data.employeeUsage?.maxEmployees ?? null;
  const usagePct =
    maxEmployees && maxEmployees > 0 ? Math.min(100, Math.round((activeCount / maxEmployees) * 100)) : 0;
  const atLimit = Boolean(!isLegacy && maxEmployees !== null && activeCount >= maxEmployees);
  const nearLimit = Boolean(!isLegacy && !atLimit && maxEmployees !== null && activeCount / maxEmployees >= 0.8);
  const payments = data.payments || [];

  return (
    <div style={{ padding: '4px 0 28px', display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Header */}
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700, color: '#1E293B' }}>My Plan</h1>
            <span
              data-testid="my-plan-company-name"
              style={{
                padding: '3px 10px',
                borderRadius: 9999,
                background: '#ECFEFF',
                color: '#0E7490',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              {data.companyName}
            </span>
          </div>
          <div style={{ margin: '4px 0 0', fontSize: 13.5, color: '#64748B' }}>
            Subscription plan, active employee seat usage, enabled modules, and payment history.
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadPlan()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '9px 14px',
            borderRadius: 12,
            border: '1px solid #E7ECF3',
            background: '#FFFFFF',
            color: '#1E293B',
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {/* Seat Limit Warning / Block Banners */}
      {atLimit && (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '13px 16px',
            borderRadius: 14,
            background: '#FEF2F2',
            border: '1px solid #FECACA',
            color: '#B91C1C',
            fontSize: 14,
            fontWeight: 600,
          }}
        >
          <AlertTriangle size={18} />
          <span>
            Employee limit reached. Please upgrade your plan. ({activeCount} of {maxEmployees} active employees used)
          </span>
        </div>
      )}

      {nearLimit && (
        <div
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '13px 16px',
            borderRadius: 14,
            background: '#FEF3C7',
            border: '1px solid #FDE68A',
            color: '#92400E',
            fontSize: 14,
            fontWeight: 600,
          }}
        >
          <AlertTriangle size={18} />
          <span>
            Approaching employee limit: {activeCount} of {maxEmployees} active seats used ({usagePct}%). Contact BUSINZ to upgrade before reaching your limit.
          </span>
        </div>
      )}

      {/* Top 4 Summary Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16 }}>
        <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 20, boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Current Plan</span>
            <Shield size={17} color="#0E7490" />
          </div>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#1E293B', marginTop: 10 }}>
            {formatPlanName(data.planCode, data.planName, isLegacy)}
          </div>
          <div style={{ fontSize: 12, color: '#64748B', marginTop: 4 }}>
            {formatBillingCycleLabel(data.billingCycle, data.subscriptionStatus, isLegacy)}
          </div>
        </div>

        <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 20, boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Employees Used / Limit</span>
            <Users size={17} color="#0E7490" />
          </div>
          <div style={{ fontSize: 22, fontWeight: 700, color: atLimit ? '#B91C1C' : '#1E293B', marginTop: 10 }}>
            {activeCount} / {isLegacy ? 'Unlimited' : (maxEmployees ?? 'Custom')}
          </div>
          {!isLegacy && maxEmployees && (
            <div style={{ marginTop: 8 }}>
              <div style={{ height: 7, borderRadius: 9999, background: '#E2E8F0', overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${usagePct}%`,
                    height: '100%',
                    background: atLimit ? '#DC2626' : nearLimit ? '#D97706' : '#0E7490',
                  }}
                />
              </div>
              <div style={{ fontSize: 11, color: '#64748B', marginTop: 4 }}>{usagePct}% of active employee seats used</div>
            </div>
          )}
        </div>

        <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 20, boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Plan Amount</span>
            <CreditCard size={17} color="#0E7490" />
          </div>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#1E293B', marginTop: 10 }}>
            {isLegacy
              ? 'Legacy (Exempt)'
              : data.planAmount && data.planAmount > 0
                ? formatCurrencyINR(data.planAmount, data.currency)
                : '₹0'}
          </div>
          <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ ...getStatusBadgeStyle(data.paymentStatus || data.subscriptionStatus), padding: '3px 9px', borderRadius: 9999, fontSize: 11, fontWeight: 600 }}>
              {formatStatusLabel(data.paymentStatus || data.subscriptionStatus)}
            </span>
            {localTest && !isLegacy && (data.planAmount || 0) > 0 && (
              <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 9999, background: '#FEF3C7', color: '#92400E' }}>
                Test Price
              </span>
            )}
          </div>
        </div>

        <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 20, boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Renewal Date</span>
            <Calendar size={17} color="#0E7490" />
          </div>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#0E7490', marginTop: 10 }}>
            {isLegacy ? 'No expiry' : formatDateDDMMYYYY(data.renewalDate || data.trialEndAt || data.currentPeriodEnd)}
          </div>
          <div style={{ fontSize: 12, color: '#64748B', marginTop: 4 }}>
            {isLegacy
              ? 'Founding customer protection active'
              : data.daysRemaining !== null && data.daysRemaining !== undefined
                ? data.daysRemaining < 0
                  ? `${Math.abs(data.daysRemaining)} days overdue`
                  : `${data.daysRemaining} days remaining`
                : 'Active workspace'}
          </div>
        </div>
      </div>

      {/* Included & Disabled Modules */}
      <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 20, boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Layers size={18} color="#0E7490" />
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#1E293B' }}>Modules in Your Plan</h2>
          </div>
          <span style={{ fontSize: 12, fontWeight: 600, color: '#0E7490' }}>
            {(data.enabledModules || []).length} enabled
          </span>
        </div>

        {groupedModules.length === 0 ? (
          <div style={{ color: '#64748B', fontSize: 13 }}>All core HRMS modules are active.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {groupedModules.map(([category, items]) => (
              <div key={category}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#0E7490', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>
                  {category}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                  {items.map((m) => (
                    <div
                      key={m.moduleKey}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '9px 12px',
                        borderRadius: 10,
                        border: m.isEnabled ? '1px solid #A5F3FC' : '1px solid #E2E8F0',
                        background: m.isEnabled ? '#F8FEFF' : '#F8FAFC',
                        fontSize: 13,
                      }}
                    >
                      <span style={{ fontWeight: 600, color: m.isEnabled ? '#1E293B' : '#94A3B8' }}>{m.displayName}</span>
                      {m.isEnabled ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 700, color: '#15803D' }}>
                          <CheckCircle2 size={13} /> Enabled
                        </span>
                      ) : (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: '#94A3B8' }}>
                          <XCircle size={13} /> Disabled
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Payment History */}
      <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
        <div style={{ padding: '14px 20px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#1E293B' }}>Payment History</h2>
          <span style={{ fontSize: 12, color: '#64748B' }}>{payments.length} records</span>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B', fontSize: 12 }}>
                <th style={{ padding: '11px 16px' }}>Reference</th>
                <th style={{ padding: '11px 14px' }}>Plan & Billing</th>
                <th style={{ padding: '11px 14px' }}>Amount</th>
                <th style={{ padding: '11px 14px' }}>Paid Date</th>
                <th style={{ padding: '11px 14px' }}>Period</th>
                <th style={{ padding: '11px 16px' }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {payments.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: 28, textAlign: 'center', color: '#64748B' }}>
                    {isLegacy ? 'No commercial payments required on the Legacy plan.' : 'No payments recorded yet.'}
                  </td>
                </tr>
              ) : (
                payments.map((p: any) => (
                  <tr key={p.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                    <td style={{ padding: '11px 16px', fontWeight: 600, color: '#1E293B' }}>{p.payment_reference}</td>
                    <td style={{ padding: '11px 14px' }}>{p.plan_code} · {p.billing_period}</td>
                    <td style={{ padding: '11px 14px', fontWeight: 700 }}>{formatCurrencyINR(p.amount, p.currency)}</td>
                    <td style={{ padding: '11px 14px', color: '#475569' }}>{formatDateDDMMYYYY(p.payment_date || p.created_at)}</td>
                    <td style={{ padding: '11px 14px', color: '#475569' }}>
                      {p.period_start && p.period_end
                        ? `${formatDateDDMMYYYY(p.period_start)} → ${formatDateDDMMYYYY(p.period_end)}`
                        : '—'}
                    </td>
                    <td style={{ padding: '11px 16px' }}>
                      <span style={{ ...getStatusBadgeStyle(p.status), padding: '3px 9px', borderRadius: 9999, fontSize: 11, fontWeight: 600 }}>
                        {formatStatusLabel(p.status)}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default MyPlanPage;
