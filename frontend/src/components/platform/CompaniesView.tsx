import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
} from 'lucide-react';
import type { SaasCompanySummary } from '../../services/saasService';
import {
  downloadCsvFile,
  formatBillingCycleLabel,
  formatCurrencyINR,
  formatDateDDMMYYYY,
  formatPlanName,
  formatStatusLabel,
  getStatusBadgeStyle,
} from './portalHelpers';
import { PortalStateCard } from './PortalStateCard';

interface CompaniesViewProps {
  companies: SaasCompanySummary[];
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  initialStatusFilter?: string;
  onOpenCompany: (companyId: string) => void;
  onOpenAddCompany: () => void;
  onRequestSuspendOrReactivate: (company: SaasCompanySummary, action: 'SUSPEND' | 'REACTIVATE') => void;
  onRequestArchiveOrRestore: (company: SaasCompanySummary, action: 'ARCHIVE' | 'RESTORE') => void;
}

type SortKey = 'name' | 'employees' | 'renewal' | 'amount' | 'createdAt';

export const CompaniesView: React.FC<CompaniesViewProps> = ({
  companies,
  loading,
  error = null,
  onRetry,
  initialStatusFilter = 'ALL',
  onOpenCompany,
  onOpenAddCompany,
  onRequestSuspendOrReactivate,
  onRequestArchiveOrRestore,
}) => {
  const [search, setSearch] = useState('');
  const [planFilter, setPlanFilter] = useState('ALL');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState(initialStatusFilter);
  const [sortBy, setSortBy] = useState<SortKey>('createdAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [pageSize, setPageSize] = useState<5 | 10>(10);
  const [page, setPage] = useState(1);
  const [goToInput, setGoToInput] = useState('');

  React.useEffect(() => {
    setStatusFilter(initialStatusFilter);
    setPage(1);
  }, [initialStatusFilter]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return companies
      .filter((c) => {
        const isArchived = Boolean(c.isArchived || String(c.status || '').toUpperCase() === 'ARCHIVED');
        // Hide archived companies unless user specifically filters for ARCHIVED or ALL_INCLUDING_ARCHIVED
        if (isArchived && statusFilter !== 'ARCHIVED' && statusFilter !== 'ALL_WITH_ARCHIVED') {
          return false;
        }
        if (q) {
          const hay = `${c.name} ${c.companyCode} ${c.id} ${c.ceoEmail || c.adminEmail || ''} ${c.ceoName || c.adminName || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        if (planFilter !== 'ALL') {
          if (planFilter === 'LEGACY') {
            if (!c.isGrandfathered) return false;
          } else if ((c.planCode || '').toUpperCase() !== planFilter) {
            return false;
          }
        }
        if (paymentStatusFilter !== 'ALL') {
          const ps = String(c.paymentStatus || '').toUpperCase();
          if (ps !== paymentStatusFilter) return false;
        }
        if (statusFilter !== 'ALL' && statusFilter !== 'ALL_WITH_ARCHIVED') {
          const s = (c.subscriptionStatus || c.status || '').toUpperCase();
          const compStat = (c.status || '').toUpperCase();
          if (statusFilter === 'ARCHIVED') {
            if (!isArchived) return false;
          } else if (statusFilter === 'TRIAL_ALL') {
            if (!['TRIAL_PENDING', 'TRIAL_ACTIVE', 'TRIAL_EXPIRING', 'TRIAL_EXPIRED'].includes(s)) return false;
          } else if (s !== statusFilter && compStat !== statusFilter) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (sortBy === 'name') {
          cmp = a.name.localeCompare(b.name);
        } else if (sortBy === 'employees') {
          cmp = (a.activeEmployees || 0) - (b.activeEmployees || 0);
        } else if (sortBy === 'amount') {
          cmp = (a.amount || 0) - (b.amount || 0);
        } else if (sortBy === 'renewal') {
          const ta = a.renewalDate ? new Date(a.renewalDate).getTime() : Number.MAX_SAFE_INTEGER;
          const tb = b.renewalDate ? new Date(b.renewalDate).getTime() : Number.MAX_SAFE_INTEGER;
          cmp = ta - tb;
        } else {
          const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
          const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
          cmp = ta - tb;
        }
        return sortDir === 'asc' ? cmp : -cmp;
      });
  }, [companies, search, planFilter, paymentStatusFilter, statusFilter, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const pageRows = filtered.slice(startIdx, startIdx + pageSize);

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir('asc');
    }
  };

  const handleExportCsv = () => {
    downloadCsvFile(
      `BUSINZ_Companies_${formatDateDDMMYYYY(new Date().toISOString())}.csv`,
      [
        'Company',
        'Company Code',
        'CEO Name',
        'CEO Email',
        'Plan',
        'Billing Cycle',
        'Amount',
        'Payment Status',
        'Active Employees',
        'Employee Limit',
        'Renewal Date',
        'Company Status',
      ],
      filtered.map((c) => [
        c.name,
        c.companyCode,
        c.ceoName || c.adminName || '—',
        c.ceoEmail || c.adminEmail || '—',
        formatPlanName(c.planCode, c.planName, c.isGrandfathered),
        formatBillingCycleLabel(c.billingCycle, c.subscriptionStatus, c.isGrandfathered),
        c.isGrandfathered ? 'Legacy' : (c.amount ?? 0),
        formatStatusLabel(c.paymentStatus || (c.isGrandfathered ? 'LEGACY' : 'NOT_PAID')),
        c.activeEmployees,
        c.isGrandfathered ? 'Unlimited' : (c.maxEmployees ?? 'Custom'),
        c.isGrandfathered ? 'No expiry' : formatDateDDMMYYYY(c.renewalDate),
        formatStatusLabel(c.isArchived ? 'ARCHIVED' : (c.subscriptionStatus || c.status)),
      ])
    );
  };

  const archivedCount = companies.filter((c) => c.isArchived || String(c.status || '').toUpperCase() === 'ARCHIVED').length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Header */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700, color: '#1E293B' }}>Companies</h2>
          <p style={{ margin: '4px 0 0', fontSize: 14, color: '#64748B' }}>
            Manage all customer workspaces, plans, billing status, seat limits, and renewals. Permanent delete is disabled — use Archive with Restore.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={handleExportCsv}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              background: '#FFFFFF',
              color: '#1E293B',
              border: '1px solid #E7ECF3',
              borderRadius: 12,
              padding: '9px 14px',
              fontSize: 14,
              fontWeight: 600,
              cursor: filtered.length === 0 ? 'not-allowed' : 'pointer',
              opacity: filtered.length === 0 ? 0.6 : 1,
            }}
          >
            <Download size={15} /> Export CSV
          </button>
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
            <Plus size={16} /> Add Company
          </button>
        </div>
      </div>

      {/* Filters Card: Search, Plan, Payment Status, Company Status */}
      <div
        style={{
          background: '#FFFFFF',
          border: '1px solid #E7ECF3',
          borderRadius: 16,
          padding: 16,
          display: 'flex',
          flexWrap: 'wrap',
          gap: 12,
          alignItems: 'center',
        }}
      >
        <div style={{ position: 'relative', flex: '1 1 220px' }}>
          <Search size={16} color="#94A3B8" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)' }} />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search company, code, or CEO email…"
            style={{
              width: '100%',
              padding: '9px 12px 9px 36px',
              borderRadius: 10,
              border: '1px solid #E2E8F0',
              fontSize: 14,
              color: '#1E293B',
              boxSizing: 'border-box',
            }}
          />
        </div>

        <select
          aria-label="Filter by plan"
          value={planFilter}
          onChange={(e) => {
            setPlanFilter(e.target.value);
            setPage(1);
          }}
          style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid #E2E8F0', fontSize: 13, background: '#FFFFFF', color: '#1E293B' }}
        >
          <option value="ALL">All Plans</option>
          <option value="LEGACY">Legacy plan</option>
          <option value="BASIC">Basic Plan</option>
          <option value="STANDARD">Standard Plan</option>
          <option value="ADVANCED">Advanced Plan</option>
          <option value="CUSTOM">Custom Plan</option>
        </select>

        <select
          aria-label="Filter by payment status"
          value={paymentStatusFilter}
          onChange={(e) => {
            setPaymentStatusFilter(e.target.value);
            setPage(1);
          }}
          style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid #E2E8F0', fontSize: 13, background: '#FFFFFF', color: '#1E293B' }}
        >
          <option value="ALL">All Payment Statuses</option>
          <option value="TRIAL">Trial</option>
          <option value="PAID">Paid</option>
          <option value="NOT_PAID">Not Paid</option>
          <option value="TO_VERIFY">To Verify</option>
          <option value="DUE_SOON">Due Soon</option>
          <option value="OVERDUE">Overdue</option>
          <option value="GRACE_PERIOD">Grace Period</option>
          <option value="SUSPENDED">Suspended</option>
          <option value="LEGACY">Legacy</option>
        </select>

        <select
          aria-label="Filter by company status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid #E2E8F0', fontSize: 13, background: '#FFFFFF', color: '#1E293B' }}
        >
          <option value="ALL">All Active Workspaces</option>
          <option value="ACTIVE">Active</option>
          <option value="TRIAL_ALL">On Trial</option>
          <option value="GRACE_PERIOD">Grace Period</option>
          <option value="SUSPENDED">Suspended</option>
          <option value="ARCHIVED">Archived ({archivedCount})</option>
          <option value="ALL_WITH_ARCHIVED">All Including Archived</option>
        </select>
      </div>

      {/* Separated Loading / Error / Empty / Data Table */}
      {loading && companies.length === 0 ? (
        <PortalStateCard variant="loading" message="Loading companies…" />
      ) : error && companies.length === 0 ? (
        <PortalStateCard variant="error" title="Unable to Load Companies" message={error} onRetry={onRetry} />
      ) : filtered.length === 0 ? (
        <PortalStateCard
          variant="empty"
          title="No Companies Found"
          message="No companies match your search or selected filters."
        />
      ) : (
        <div
          style={{
            background: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: 16,
            overflow: 'hidden',
            boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
          }}
        >
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B', fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.3 }}>
                  <th style={{ padding: '10px 8px' }}>
                    <button type="button" onClick={() => toggleSort('name')} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0 }}>
                      Company <ArrowUpDown size={10} />
                    </button>
                  </th>
                  <th style={{ padding: '10px 8px' }}>CEO</th>
                  <th style={{ padding: '10px 8px' }}>Plan</th>
                  <th style={{ padding: '10px 8px' }}>Monthly / Yearly</th>
                  <th style={{ padding: '10px 8px' }}>
                    <button type="button" onClick={() => toggleSort('amount')} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0 }}>
                      Amount <ArrowUpDown size={10} />
                    </button>
                  </th>
                  <th style={{ padding: '10px 8px' }}>Payment Status</th>
                  <th style={{ padding: '10px 8px' }}>
                    <button type="button" onClick={() => toggleSort('employees')} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0 }}>
                      Employees Used / Limit <ArrowUpDown size={10} />
                    </button>
                  </th>
                  <th style={{ padding: '10px 8px' }}>
                    <button type="button" onClick={() => toggleSort('renewal')} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0 }}>
                      Renewal Date <ArrowUpDown size={10} />
                    </button>
                  </th>
                  <th style={{ padding: '10px 8px' }}>Status</th>
                  <th style={{ padding: '10px 8px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((c) => {
                  const isArchived = Boolean(c.isArchived || String(c.status || '').toUpperCase() === 'ARCHIVED');
                  const isSuspended = c.status === 'SUSPENDED' || c.subscriptionStatus === 'SUSPENDED';
                  const payStat = c.paymentStatus || (c.isGrandfathered ? 'LEGACY' : 'NOT_PAID');
                  const cycleLabel = formatBillingCycleLabel(c.billingCycle, c.subscriptionStatus, c.isGrandfathered);
                  return (
                    <tr key={c.id} style={{ borderBottom: '1px solid #F1F5F9', opacity: isArchived ? 0.72 : 1 }}>
                      {/* 1. Company */}
                      <td style={{ padding: '10px 8px', maxWidth: 155 }}>
                        <button
                          type="button"
                          onClick={() => onOpenCompany(c.id)}
                          style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer' }}
                        >
                          <div style={{ fontWeight: 700, color: '#0E7490', fontSize: 12.5, lineHeight: 1.25 }}>{c.name}</div>
                          <div style={{ fontSize: 10.5, color: '#64748B', marginTop: 2 }}>Code: {c.companyCode}</div>
                        </button>
                      </td>

                      {/* 2. CEO */}
                      <td style={{ padding: '10px 8px', maxWidth: 165 }}>
                        <div style={{ fontWeight: 600, color: '#1E293B', fontSize: 12, lineHeight: 1.25 }}>{c.ceoName || c.adminName || '—'}</div>
                        <div style={{ fontSize: 10.5, color: '#64748B', wordBreak: 'break-all' }}>{c.ceoEmail || c.adminEmail || 'Not set'}</div>
                      </td>

                      {/* 3. Plan */}
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '2px 8px',
                            borderRadius: 9999,
                            fontSize: 11,
                            fontWeight: 600,
                            background: c.isGrandfathered ? '#ECFEFF' : '#F1F5F9',
                            color: c.isGrandfathered ? '#0E7490' : '#334155',
                          }}
                        >
                          {formatPlanName(c.planCode, c.planName, c.isGrandfathered)}
                        </span>
                      </td>

                      {/* 4. Monthly / Yearly */}
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap', color: '#334155', fontWeight: 500 }}>
                        {cycleLabel}
                      </td>

                      {/* 5. Amount */}
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap', fontWeight: 600, color: '#1E293B' }}>
                        {c.isGrandfathered ? (
                          <span style={{ color: '#64748B', fontWeight: 500 }}>Legacy</span>
                        ) : c.amount && c.amount > 0 ? (
                          formatCurrencyINR(c.amount, c.currency)
                        ) : (
                          <span style={{ color: '#94A3B8', fontWeight: 500 }}>₹0</span>
                        )}
                      </td>

                      {/* 6. Payment Status */}
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            ...getStatusBadgeStyle(payStat),
                            padding: '2px 8px',
                            borderRadius: 9999,
                            fontSize: 11,
                            fontWeight: 600,
                            display: 'inline-block',
                          }}
                        >
                          {formatStatusLabel(payStat)}
                        </span>
                      </td>

                      {/* 7. Employees Used / Limit */}
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap' }}>
                        <div style={{ fontWeight: 700, color: '#1E293B' }}>
                          {c.activeEmployees} / {c.isGrandfathered ? 'Unlimited' : (c.maxEmployees ?? 'Custom')}
                        </div>
                        <div style={{ fontSize: 10.5, color: '#64748B', marginTop: 1 }}>
                          Total: {c.totalEmployees ?? c.activeEmployees} · Logins: {c.activeLoginUsers ?? 0}
                        </div>
                      </td>

                      {/* 8. Renewal Date */}
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap', color: '#334155' }}>
                        {c.isGrandfathered ? (
                          <span style={{ color: '#64748B' }}>No expiry</span>
                        ) : (
                          <div>
                            <div>{formatDateDDMMYYYY(c.renewalDate)}</div>
                            {c.daysRemaining !== null && c.daysRemaining !== undefined && (
                              <div style={{ fontSize: 10.5, color: c.daysRemaining <= 3 ? '#B91C1C' : '#64748B', marginTop: 1 }}>
                                {c.daysRemaining < 0 ? `${Math.abs(c.daysRemaining)}d overdue` : `${c.daysRemaining}d left`}
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      {/* 9. Company Status */}
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            ...getStatusBadgeStyle(isArchived ? 'ARCHIVED' : (c.subscriptionStatus || c.status)),
                            padding: '2px 8px',
                            borderRadius: 9999,
                            fontSize: 11,
                            fontWeight: 600,
                            display: 'inline-block',
                          }}
                        >
                          {formatStatusLabel(isArchived ? 'ARCHIVED' : (c.subscriptionStatus || c.status))}
                        </span>
                      </td>

                      {/* 10. Actions */}
                      <td style={{ padding: '10px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: 4 }}>
                          <button
                            type="button"
                            onClick={() => onOpenCompany(c.id)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              padding: '4px 7px',
                              borderRadius: 7,
                              border: '1px solid #CBD5E1',
                              background: '#FFFFFF',
                              color: '#1E293B',
                              fontSize: 11,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            <ExternalLink size={11} /> Open
                          </button>
                          {!c.isGrandfathered && !isArchived && (
                            <button
                              type="button"
                              onClick={() => onRequestSuspendOrReactivate(c, isSuspended ? 'REACTIVATE' : 'SUSPEND')}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                padding: '4px 7px',
                                borderRadius: 7,
                                border: isSuspended ? '1px solid #BBF7D0' : '1px solid #FECACA',
                                background: isSuspended ? '#DCFCE7' : '#FEF2F2',
                                color: isSuspended ? '#15803D' : '#B91C1C',
                                fontSize: 11,
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              {isSuspended ? <PlayCircle size={11} /> : <PauseCircle size={11} />}
                              {isSuspended ? 'Reactivate' : 'Suspend'}
                            </button>
                          )}
                          {!c.isGrandfathered && (
                            <button
                              type="button"
                              onClick={() => onRequestArchiveOrRestore(c, isArchived ? 'RESTORE' : 'ARCHIVE')}
                              title={isArchived ? 'Restore archived company' : 'Archive company (preserves all data)'}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                padding: '4px 7px',
                                borderRadius: 7,
                                border: '1px solid #E2E8F0',
                                background: isArchived ? '#ECFEFF' : '#F8FAFC',
                                color: isArchived ? '#0E7490' : '#475569',
                                fontSize: 11,
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              {isArchived ? <ArchiveRestore size={11} /> : <Archive size={11} />}
                              {isArchived ? 'Restore' : 'Archive'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Standardized Pagination Footer (rows per page strictly [5, 10]) */}
          <div
            style={{
              padding: '12px 16px',
              borderTop: '1px solid #E7ECF3',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              background: '#FAFBFD',
              fontSize: 13,
              color: '#64748B',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span>Rows:</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value) === 5 ? 5 : 10);
                  setPage(1);
                }}
                style={{ padding: '5px 8px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#1E293B', fontSize: 13 }}
              >
                <option value={5}>5</option>
                <option value={10}>10</option>
              </select>
              <span>
                Showing {filtered.length === 0 ? 0 : startIdx + 1} to {Math.min(startIdx + pageSize, filtered.length)} of {filtered.length} entries
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                style={{ padding: '5px 9px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', cursor: safePage <= 1 ? 'not-allowed' : 'pointer', opacity: safePage <= 1 ? 0.5 : 1 }}
              >
                <ChevronLeft size={14} />
              </button>
              {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPage(p)}
                  style={{
                    minWidth: 30,
                    padding: '5px 9px',
                    borderRadius: 8,
                    border: p === safePage ? '1px solid #0E7490' : '1px solid #CBD5E1',
                    background: p === safePage ? '#0E7490' : '#FFFFFF',
                    color: p === safePage ? '#FFFFFF' : '#1E293B',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {p}
                </button>
              ))}
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                style={{ padding: '5px 9px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', cursor: safePage >= totalPages ? 'not-allowed' : 'pointer', opacity: safePage >= totalPages ? 0.5 : 1 }}
              >
                <ChevronRight size={14} />
              </button>
              <span style={{ marginLeft: 8 }}>Go to page</span>
              <input
                value={goToInput}
                onChange={(e) => setGoToInput(e.target.value.replace(/\D/g, ''))}
                style={{ width: 46, padding: '4px 6px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, textAlign: 'center' }}
              />
              <button
                type="button"
                onClick={() => {
                  const n = Number(goToInput);
                  if (n >= 1 && n <= totalPages) setPage(n);
                  setGoToInput('');
                }}
                style={{ padding: '5px 10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#0E7490', fontWeight: 600, cursor: 'pointer' }}
              >
                Go ›
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
