import React from 'react';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock,
  CreditCard,
  IndianRupee,
  PlayCircle,
  Plus,
  Receipt,
  TrendingUp,
} from 'lucide-react';
import type { PlatformOverviewData } from '../../services/saasService';
import {
  formatActionLabel,
  formatCurrencyINR,
  formatDateDDMMYYYY,
  formatPlanName,
  formatRelativeTime,
  formatStatusLabel,
  getStatusBadgeStyle,
} from './portalHelpers';
import { PortalStateCard } from './PortalStateCard';

interface OverviewViewProps {
  data: PlatformOverviewData | null;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  onFilterCompanies: (status: string) => void;
  onOpenPaymentsTab: (tab: 'TO_VERIFY' | 'APPROVED' | 'REJECTED' | 'OVERDUE') => void;
  onOpenCompany: (companyId: string) => void;
  onOpenAddCompany: () => void;
  onOpenStartTrial: () => void;
  onOpenRecordPayment: () => void;
  onOpenActivityLog: () => void;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  data,
  loading,
  error,
  onRetry,
  onFilterCompanies,
  onOpenPaymentsTab,
  onOpenCompany,
  onOpenAddCompany,
  onOpenStartTrial,
  onOpenRecordPayment,
  onOpenActivityLog,
}) => {
  if (loading && !data) {
    return <PortalStateCard variant="loading" message="Loading platform overview…" />;
  }
  if (error && !data) {
    return (
      <PortalStateCard
        variant="error"
        title="Unable to Load Overview"
        message={error}
        onRetry={onRetry}
      />
    );
  }
  if (!data) {
    return (
      <PortalStateCard
        variant="empty"
        title="No Overview Data Yet"
        message="No company workspaces have been set up yet."
      />
    );
  }

  const kpis = data?.kpis || {
    activeCompanies: 0,
    trialCompanies: 0,
    monthlyRevenue: 0,
    paymentsToVerify: 0,
    currency: 'INR',
  };
  const needsAttention = data?.needsAttention || [];
  const revenueSeries = data?.revenueLast6Months || [];
  const companySeries = data?.newCompaniesLast6Months || [];
  const recentCompanies = data?.recentCompanies || [];
  const recentActivity = data?.recentActivity || [];

  const maxRev = Math.max(...revenueSeries.map((r) => r.amount), 0);
  const maxComp = Math.max(...companySeries.map((c) => c.count), 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      {/* Quick Actions Row */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700, color: '#1E293B' }}>
            What needs your attention today
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: 14, color: '#64748B' }}>
            Live summary across all customer workspaces, trials, and payments.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <button
            type="button"
            onClick={onOpenAddCompany}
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
            <Plus size={16} />
            Add Company
          </button>
          <button
            type="button"
            onClick={onOpenStartTrial}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              background: '#FFFFFF',
              color: '#1E293B',
              border: '1px solid #E7ECF3',
              borderRadius: 12,
              padding: '10px 16px',
              fontSize: 14,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <PlayCircle size={16} color="#0E7490" />
            Start Trial
          </button>
          <button
            type="button"
            onClick={onOpenRecordPayment}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              background: '#FFFFFF',
              color: '#1E293B',
              border: '1px solid #E7ECF3',
              borderRadius: 12,
              padding: '10px 16px',
              fontSize: 14,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Receipt size={16} color="#0E7490" />
            Record Payment
          </button>
        </div>
      </div>

      {/* Row 1: Four KPI cards ONLY — each opens its filtered list */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: 16,
        }}
      >
        <button
          type="button"
          onClick={() => onFilterCompanies('ACTIVE')}
          style={{
            textAlign: 'left',
            background: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: 16,
            padding: 20,
            cursor: 'pointer',
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
            transition: 'border-color 0.15s ease',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#64748B' }}>Active Companies</span>
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: '#ECFEFF',
                color: '#0E7490',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <Building2 size={18} />
            </span>
          </div>
          <div style={{ fontSize: 30, fontWeight: 700, color: '#1E293B', marginTop: 10 }}>
            {kpis.activeCompanies}
          </div>
          <div style={{ fontSize: 12, color: '#0E7490', marginTop: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
            View active companies <ArrowRight size={12} />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onFilterCompanies('TRIAL_ALL')}
          style={{
            textAlign: 'left',
            background: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: 16,
            padding: 20,
            cursor: 'pointer',
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#64748B' }}>Companies on Trial</span>
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: '#FEF3C7',
                color: '#B45309',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <Clock size={18} />
            </span>
          </div>
          <div style={{ fontSize: 30, fontWeight: 700, color: '#1E293B', marginTop: 10 }}>
            {kpis.trialCompanies}
          </div>
          <div style={{ fontSize: 12, color: '#0E7490', marginTop: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
            View trial companies <ArrowRight size={12} />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenPaymentsTab('APPROVED')}
          style={{
            textAlign: 'left',
            background: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: 16,
            padding: 20,
            cursor: 'pointer',
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#64748B' }}>Monthly Revenue</span>
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: '#DCFCE7',
                color: '#15803D',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <IndianRupee size={18} />
            </span>
          </div>
          <div style={{ fontSize: 30, fontWeight: 700, color: '#1E293B', marginTop: 10 }}>
            {formatCurrencyINR(kpis.monthlyRevenue, kpis.currency)}
          </div>
          <div style={{ fontSize: 12, color: '#0E7490', marginTop: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
            View approved payments <ArrowRight size={12} />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenPaymentsTab('TO_VERIFY')}
          style={{
            textAlign: 'left',
            background: '#FFFFFF',
            border: kpis.paymentsToVerify > 0 ? '1px solid #FDE68A' : '1px solid #E7ECF3',
            borderRadius: 16,
            padding: 20,
            cursor: 'pointer',
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#64748B' }}>Payments to Verify</span>
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: kpis.paymentsToVerify > 0 ? '#FEE2E2' : '#F1F5F9',
                color: kpis.paymentsToVerify > 0 ? '#B91C1C' : '#64748B',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <CreditCard size={18} />
            </span>
          </div>
          <div style={{ fontSize: 30, fontWeight: 700, color: '#1E293B', marginTop: 10 }}>
            {kpis.paymentsToVerify}
          </div>
          <div style={{ fontSize: 12, color: '#0E7490', marginTop: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
            Review pending payments <ArrowRight size={12} />
          </div>
        </button>
      </div>

      {/* Needs Attention List */}
      <div
        style={{
          background: '#FFFFFF',
          border: '1px solid #E7ECF3',
          borderRadius: 16,
          padding: 20,
          boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#1E293B' }}>Needs Attention</h3>
            <p style={{ margin: '2px 0 0', fontSize: 13, color: '#64748B' }}>
              Trials ending within 3 days, overdue renewals, unverified payments, employee limits, and suspended workspaces.
            </p>
          </div>
          <span
            style={{
              padding: '4px 10px',
              borderRadius: 9999,
              fontSize: 12,
              fontWeight: 600,
              background: needsAttention.length > 0 ? '#FEF3C7' : '#DCFCE7',
              color: needsAttention.length > 0 ? '#B45309' : '#15803D',
            }}
          >
            {needsAttention.length} {needsAttention.length === 1 ? 'item' : 'items'}
          </span>
        </div>

        {needsAttention.length === 0 ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: 18,
              borderRadius: 12,
              background: '#F8FAFC',
              color: '#475569',
              fontSize: 14,
            }}
          >
            <CheckCircle2 size={18} color="#15803D" />
            All caught up — no trials expiring, overdue payments, or pending approvals right now.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {needsAttention.map((item) => (
              <div
                key={item.id}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '12px 14px',
                  borderRadius: 12,
                  border: '1px solid #E7ECF3',
                  background: '#FAFBFD',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 10,
                      background: item.severity === 'high' ? '#FEE2E2' : '#FEF3C7',
                      color: item.severity === 'high' ? '#B91C1C' : '#B45309',
                      display: 'grid',
                      placeItems: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <AlertCircle size={17} />
                  </span>
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 600, color: '#1E293B' }}>
                      {item.companyName} — <span style={{ fontWeight: 500 }}>{item.title}</span>
                    </div>
                    <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>{item.subtitle}</div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (item.actionTarget === 'payments') {
                      onOpenPaymentsTab(item.type === 'OVERDUE_PAYMENT' ? 'OVERDUE' : 'TO_VERIFY');
                    } else {
                      onOpenCompany(item.companyId);
                    }
                  }}
                  style={{
                    background: '#ECFEFF',
                    color: '#0E7490',
                    border: '1px solid #A5F3FC',
                    borderRadius: 10,
                    padding: '7px 14px',
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {item.actionLabel}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Charts Row: Revenue (Last 6 Months) & New Companies per Month */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
        <div
          style={{
            background: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: 16,
            padding: 20,
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#1E293B' }}>Revenue (Last 6 Months)</h3>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748B' }}>Verified subscription payments per month</p>
            </div>
            <TrendingUp size={18} color="#0E7490" />
          </div>
          {maxRev <= 0 ? (
            <div
              style={{
                height: 160,
                display: 'grid',
                placeItems: 'center',
                background: '#F8FAFC',
                borderRadius: 12,
                color: '#64748B',
                fontSize: 13,
                textAlign: 'center',
                padding: 16,
              }}
            >
              No verified subscription revenue in the last 6 months yet.
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${revenueSeries.length}, 1fr)`, gap: 10, alignItems: 'end', height: 170, paddingTop: 18 }}>
              {revenueSeries.map((pt) => {
                const heightPct = maxRev > 0 ? Math.max(pt.amount > 0 ? 12 : 4, Math.round((pt.amount / maxRev) * 100)) : 4;
                return (
                  <div key={pt.month} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', height: '100%', justifyContent: 'flex-end', gap: 6 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: pt.amount > 0 ? '#1E293B' : '#94A3B8' }}>
                      {pt.amount > 0 ? formatCurrencyINR(pt.amount) : '₹0'}
                    </span>
                    <div
                      title={`${pt.label}: ${formatCurrencyINR(pt.amount)} (${pt.count} payments)`}
                      style={{
                        width: '72%',
                        maxWidth: 44,
                        height: `${heightPct}%`,
                        background: pt.amount > 0 ? '#0E7490' : '#E2E8F0',
                        borderRadius: '8px 8px 4px 4px',
                        transition: 'height 0.2s ease',
                      }}
                    />
                    <span style={{ fontSize: 11, color: '#64748B' }}>{pt.label}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div
          style={{
            background: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: 16,
            padding: 20,
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#1E293B' }}>New Companies per Month</h3>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748B' }}>Workspaces onboarded over the last 6 months</p>
            </div>
            <Building2 size={18} color="#0E7490" />
          </div>
          {maxComp <= 0 ? (
            <div
              style={{
                height: 160,
                display: 'grid',
                placeItems: 'center',
                background: '#F8FAFC',
                borderRadius: 12,
                color: '#64748B',
                fontSize: 13,
                textAlign: 'center',
                padding: 16,
              }}
            >
              No new companies added in the last 6 months yet.
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${companySeries.length}, 1fr)`, gap: 10, alignItems: 'end', height: 170, paddingTop: 18 }}>
              {companySeries.map((pt) => {
                const heightPct = maxComp > 0 ? Math.max(pt.count > 0 ? 16 : 4, Math.round((pt.count / maxComp) * 100)) : 4;
                return (
                  <div key={pt.month} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', height: '100%', justifyContent: 'flex-end', gap: 6 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: pt.count > 0 ? '#1E293B' : '#94A3B8' }}>
                      {pt.count}
                    </span>
                    <div
                      title={`${pt.label}: ${pt.count} new companies`}
                      style={{
                        width: '72%',
                        maxWidth: 44,
                        height: `${heightPct}%`,
                        background: pt.count > 0 ? '#0891B2' : '#E2E8F0',
                        borderRadius: '8px 8px 4px 4px',
                      }}
                    />
                    <span style={{ fontSize: 11, color: '#64748B' }}>{pt.label}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Row: Recent Companies (5) & Recent Activity (5) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
        <div
          style={{
            background: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: 16,
            padding: 20,
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#1E293B' }}>Recent Companies</h3>
            <button
              type="button"
              onClick={() => onFilterCompanies('ALL')}
              style={{ background: 'none', border: 'none', color: '#0E7490', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
            >
              View all
            </button>
          </div>
          {recentCompanies.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', color: '#64748B', fontSize: 13 }}>No companies yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {recentCompanies.slice(0, 5).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onOpenCompany(c.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    width: '100%',
                    textAlign: 'left',
                    padding: '10px 12px',
                    borderRadius: 12,
                    border: '1px solid #F1F5F9',
                    background: '#FAFBFD',
                    cursor: 'pointer',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 600, color: '#1E293B' }}>{c.name}</div>
                    <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                      {formatPlanName(c.planCode, c.planName, c.isGrandfathered)} · {c.activeEmployees} active employees
                      {c.maxEmployees ? ` / ${c.maxEmployees}` : ''}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <span
                      style={{
                        ...getStatusBadgeStyle(c.subscriptionStatus || c.status),
                        padding: '3px 9px',
                        borderRadius: 9999,
                        fontSize: 11,
                        fontWeight: 600,
                      }}
                    >
                      {formatStatusLabel(c.subscriptionStatus || c.status)}
                    </span>
                    <div style={{ fontSize: 11, color: '#94A3B8', marginTop: 4 }}>{formatDateDDMMYYYY(c.createdAt)}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div
          style={{
            background: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: 16,
            padding: 20,
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#1E293B' }}>Recent Activity</h3>
            <button
              type="button"
              onClick={onOpenActivityLog}
              style={{ background: 'none', border: 'none', color: '#0E7490', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
            >
              Full log
            </button>
          </div>
          {recentActivity.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', color: '#64748B', fontSize: 13 }}>No activity recorded yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {recentActivity.slice(0, 5).map((log) => (
                <div
                  key={log.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 12,
                    border: '1px solid #F1F5F9',
                    background: '#FAFBFD',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: '#1E293B' }}>
                      {formatActionLabel(log.action)}
                    </span>
                    <span style={{ fontSize: 11, color: '#94A3B8' }}>{formatRelativeTime(log.createdAt)}</span>
                  </div>
                  <div style={{ fontSize: 12, color: '#64748B', marginTop: 3 }}>
                    {log.actorEmail}
                    {log.targetCompanyName ? ` · ${log.targetCompanyName}` : ''}
                  </div>
                  {log.reason && (
                    <div style={{ fontSize: 12, color: '#475569', marginTop: 2 }}>{log.reason}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
