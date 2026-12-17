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
  PORTAL_UI,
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

  const kpiCards = [
    {
      label: 'Active Companies',
      value: String(kpis.activeCompanies),
      cta: 'View active companies',
      icon: <Building2 size={17} />,
      iconBg: '#ECFEFF',
      iconColor: '#0E7490',
      border: '#E7ECF3',
      onClick: () => onFilterCompanies('ACTIVE'),
    },
    {
      label: 'Companies on Trial',
      value: String(kpis.trialCompanies),
      cta: 'View trial companies',
      icon: <Clock size={17} />,
      iconBg: '#FEF3C7',
      iconColor: '#B45309',
      border: '#E7ECF3',
      onClick: () => onFilterCompanies('TRIAL_ALL'),
    },
    {
      label: 'Monthly Revenue',
      value: formatCurrencyINR(kpis.monthlyRevenue, kpis.currency),
      cta: 'View approved payments',
      icon: <IndianRupee size={17} />,
      iconBg: '#DCFCE7',
      iconColor: '#15803D',
      border: '#E7ECF3',
      onClick: () => onOpenPaymentsTab('APPROVED'),
    },
    {
      label: 'Payments to Verify',
      value: String(kpis.paymentsToVerify),
      cta: 'Review pending payments',
      icon: <CreditCard size={17} />,
      iconBg: kpis.paymentsToVerify > 0 ? '#FEE2E2' : '#F1F5F9',
      iconColor: kpis.paymentsToVerify > 0 ? '#B91C1C' : '#64748B',
      border: kpis.paymentsToVerify > 0 ? '#FDE68A' : '#E7ECF3',
      onClick: () => onOpenPaymentsTab('TO_VERIFY'),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: PORTAL_UI.gap }}>
      {/* Single Page Title & Action Buttons in One Line */}
      <div className="sa-page-header">
        <div className="sa-page-header-left">
          <h2 style={PORTAL_UI.pageTitle}>Overview</h2>
          <p style={PORTAL_UI.pageSubtitle}>
            Live summary across customer workspaces, trials, and payments.
          </p>
        </div>
        <div className="sa-page-actions">
          <button
            type="button"
            className="sa-btn-primary"
            onClick={onOpenAddCompany}
            style={PORTAL_UI.btnPrimary}
          >
            <Plus size={16} />
            Add Company
          </button>
          <button
            type="button"
            className="sa-btn-secondary"
            onClick={onOpenStartTrial}
            style={PORTAL_UI.btnSecondary}
          >
            <PlayCircle size={16} color="#0E7490" />
            Start Trial
          </button>
          <button
            type="button"
            className="sa-btn-secondary"
            onClick={onOpenRecordPayment}
            style={PORTAL_UI.btnSecondary}
          >
            <Receipt size={16} color="#0E7490" />
            Record Payment
          </button>
        </div>
      </div>

      {/* Row 1: Four Compact, Equal-Height KPI Cards */}
      <div className="sa-kpi-grid">
        {kpiCards.map((card) => (
          <button
            key={card.label}
            type="button"
            data-testid="sa-kpi-card"
            onClick={card.onClick}
            style={{
              textAlign: 'left',
              background: '#FFFFFF',
              border: `1px solid ${card.border}`,
              borderRadius: PORTAL_UI.cardRadius,
              padding: '16px 18px',
              cursor: 'pointer',
              boxShadow: '0 1px 3px rgba(0,0,0,0.04), 0 1px 2px rgba(0,0,0,0.02)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: 10,
              height: '100%',
              boxSizing: 'border-box',
              transition: 'border-color 0.15s ease',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: '#64748B', lineHeight: 1.25 }}>
                {card.label}
              </span>
              <span
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 10,
                  background: card.iconBg,
                  color: card.iconColor,
                  display: 'grid',
                  placeItems: 'center',
                  flexShrink: 0,
                }}
              >
                {card.icon}
              </span>
            </div>
            <div
              style={{
                fontSize: 26,
                fontWeight: 700,
                color: '#1E293B',
                lineHeight: 1.15,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {card.value}
            </div>
            <div style={{ fontSize: 12, fontWeight: 600, color: '#0E7490', display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>{card.cta}</span>
              <ArrowRight size={12} />
            </div>
          </button>
        ))}
      </div>

      {/* Needs Attention: Compact Single-Line Strip when 0 items, Full Card when > 0 items */}
      {needsAttention.length === 0 ? (
        <div
          data-testid="sa-needs-attention"
          style={{
            background: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: PORTAL_UI.cardRadius,
            padding: '12px 18px',
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <CheckCircle2 size={17} color="#15803D" style={{ flexShrink: 0 }} />
            <span style={{ fontSize: 13.5, color: '#334155', lineHeight: 1.4 }}>
              <strong style={{ color: '#1E293B' }}>Needs Attention:</strong> All caught up — no expiring trials, overdue payments, or pending approvals.
            </span>
          </div>
          <span
            style={{
              padding: '3px 10px',
              borderRadius: 9999,
              fontSize: 12,
              fontWeight: 600,
              background: '#DCFCE7',
              color: '#15803D',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            0 items
          </span>
        </div>
      ) : (
        <div data-testid="sa-needs-attention" style={PORTAL_UI.card}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 14 }}>
            <div>
              <h3 style={PORTAL_UI.sectionTitle}>Needs Attention</h3>
              <p style={{ margin: '2px 0 0', fontSize: 13, color: '#64748B' }}>
                Expiring trials, overdue renewals, unverified payments, employee limits, and suspended workspaces.
              </p>
            </div>
            <span
              style={{
                padding: '4px 10px',
                borderRadius: 9999,
                fontSize: 12,
                fontWeight: 600,
                background: '#FEF3C7',
                color: '#B45309',
                whiteSpace: 'nowrap',
              }}
            >
              {needsAttention.length} {needsAttention.length === 1 ? 'item' : 'items'}
            </span>
          </div>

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
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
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
                  <div style={{ minWidth: 0 }}>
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
                    height: 36,
                    padding: '0 14px',
                    borderRadius: 10,
                    background: '#ECFEFF',
                    color: '#0E7490',
                    border: '1px solid #A5F3FC',
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {item.actionLabel}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Charts Row: Equal Height, Fully Visible Month Names, Thinner Bars, Zero Months Show NO Bar */}
      <div className="sa-two-col">
        {/* Revenue Chart */}
        <div
          data-testid="sa-chart-card"
          style={{
            ...PORTAL_UI.card,
            display: 'flex',
            flexDirection: 'column',
            height: '100%',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
            <div>
              <h3 style={PORTAL_UI.sectionTitle}>Revenue (Last 6 Months)</h3>
              <p style={{ margin: '2px 0 0', fontSize: 12.5, color: '#64748B' }}>
                Verified subscription payments per month
              </p>
            </div>
            <TrendingUp size={18} color="#0E7490" />
          </div>

          {maxRev <= 0 ? (
            <div
              style={{
                flex: 1,
                minHeight: 192,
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
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: `repeat(${revenueSeries.length}, minmax(0, 1fr))`,
                  gap: 8,
                  alignItems: 'end',
                  height: 164,
                  paddingTop: 18,
                  borderBottom: '1px solid #E2E8F0',
                }}
              >
                {revenueSeries.map((pt) => {
                  const hasValue = pt.amount > 0;
                  const heightPct = hasValue ? Math.max(14, Math.round((pt.amount / maxRev) * 100)) : 0;
                  return (
                    <div
                      key={pt.month}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'flex-end',
                        height: '100%',
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      {hasValue && (
                        <>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              color: '#1E293B',
                              whiteSpace: 'nowrap',
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {formatCurrencyINR(pt.amount)}
                          </span>
                          <div
                            data-testid="sa-chart-bar"
                            data-value={pt.amount}
                            title={`${pt.label}: ${formatCurrencyINR(pt.amount)} (${pt.count} payments)`}
                            style={{
                              width: 24,
                              height: `${heightPct}%`,
                              background: '#0E7490',
                              borderRadius: '6px 6px 0 0',
                              transition: 'height 0.2s ease',
                            }}
                          />
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: `repeat(${revenueSeries.length}, minmax(0, 1fr))`,
                  gap: 8,
                  paddingTop: 10,
                }}
              >
                {revenueSeries.map((pt) => (
                  <span
                    key={pt.month}
                    data-testid="sa-chart-month"
                    style={{
                      fontSize: 11.5,
                      fontWeight: 500,
                      color: '#64748B',
                      textAlign: 'center',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {pt.label}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* New Companies Chart */}
        <div
          data-testid="sa-chart-card"
          style={{
            ...PORTAL_UI.card,
            display: 'flex',
            flexDirection: 'column',
            height: '100%',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
            <div>
              <h3 style={PORTAL_UI.sectionTitle}>New Companies per Month</h3>
              <p style={{ margin: '2px 0 0', fontSize: 12.5, color: '#64748B' }}>
                Workspaces onboarded over the last 6 months
              </p>
            </div>
            <Building2 size={18} color="#0E7490" />
          </div>

          {maxComp <= 0 ? (
            <div
              style={{
                flex: 1,
                minHeight: 192,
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
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: `repeat(${companySeries.length}, minmax(0, 1fr))`,
                  gap: 8,
                  alignItems: 'end',
                  height: 164,
                  paddingTop: 18,
                  borderBottom: '1px solid #E2E8F0',
                }}
              >
                {companySeries.map((pt) => {
                  const hasValue = pt.count > 0;
                  const heightPct = hasValue ? Math.max(14, Math.round((pt.count / maxComp) * 100)) : 0;
                  return (
                    <div
                      key={pt.month}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'flex-end',
                        height: '100%',
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      {hasValue && (
                        <>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              color: '#1E293B',
                              whiteSpace: 'nowrap',
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {pt.count}
                          </span>
                          <div
                            data-testid="sa-chart-bar"
                            data-value={pt.count}
                            title={`${pt.label}: ${pt.count} new companies`}
                            style={{
                              width: 24,
                              height: `${heightPct}%`,
                              background: '#0891B2',
                              borderRadius: '6px 6px 0 0',
                              transition: 'height 0.2s ease',
                            }}
                          />
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: `repeat(${companySeries.length}, minmax(0, 1fr))`,
                  gap: 8,
                  paddingTop: 10,
                }}
              >
                {companySeries.map((pt) => (
                  <span
                    key={pt.month}
                    data-testid="sa-chart-month"
                    style={{
                      fontSize: 11.5,
                      fontWeight: 500,
                      color: '#64748B',
                      textAlign: 'center',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {pt.label}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Row: Recent Companies (5) & Recent Activity (5) */}
      <div className="sa-two-col">
        <div style={{ ...PORTAL_UI.card, display: 'flex', flexDirection: 'column', height: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
            <h3 style={PORTAL_UI.sectionTitle}>Recent Companies</h3>
            <button
              type="button"
              onClick={() => onFilterCompanies('ALL')}
              style={{ background: 'none', border: 'none', color: '#0E7490', fontSize: 13, fontWeight: 600, cursor: 'pointer', padding: 0 }}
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
                    padding: '10px 14px',
                    borderRadius: 12,
                    border: '1px solid #F1F5F9',
                    background: '#FAFBFD',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      title={c.name}
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        color: '#1E293B',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {c.name}
                    </div>
                    <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                      {formatPlanName(c.planCode, c.planName, c.isGrandfathered)} · {c.activeEmployees} active employees
                      {c.maxEmployees ? ` / ${c.maxEmployees}` : ''}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <span
                      style={{
                        ...getStatusBadgeStyle(c.subscriptionStatus || c.status),
                        padding: '3px 9px',
                        borderRadius: 9999,
                        fontSize: 11,
                        fontWeight: 600,
                        display: 'inline-block',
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

        <div style={{ ...PORTAL_UI.card, display: 'flex', flexDirection: 'column', height: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
            <h3 style={PORTAL_UI.sectionTitle}>Recent Activity</h3>
            <button
              type="button"
              onClick={onOpenActivityLog}
              style={{ background: 'none', border: 'none', color: '#0E7490', fontSize: 13, fontWeight: 600, cursor: 'pointer', padding: 0 }}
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
                    padding: '10px 14px',
                    borderRadius: 12,
                    border: '1px solid #F1F5F9',
                    background: '#FAFBFD',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 13.5, fontWeight: 600, color: '#1E293B' }}>
                      {formatActionLabel(log.action)}
                    </span>
                    <span style={{ fontSize: 11, color: '#94A3B8', whiteSpace: 'nowrap' }}>
                      {formatRelativeTime(log.createdAt)}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: '#64748B',
                      marginTop: 3,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={`${log.actorEmail}${log.targetCompanyName ? ` · ${log.targetCompanyName}` : ''}`}
                  >
                    {log.actorEmail}
                    {log.targetCompanyName ? ` · ${log.targetCompanyName}` : ''}
                  </div>
                  {log.reason && (
                    <div
                      style={{
                        fontSize: 12,
                        color: '#475569',
                        marginTop: 2,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={log.reason}
                    >
                      {log.reason}
                    </div>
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
