import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  MoreVertical,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
} from 'lucide-react';
import type { SaasCompanySummary } from '../../services/saasService';
import {
  PORTAL_UI,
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

interface OpenMenuState {
  company: SaasCompanySummary;
  top: number;
  left: number;
}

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
  const [openMenu, setOpenMenu] = useState<OpenMenuState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setStatusFilter(initialStatusFilter);
    setPage(1);
  }, [initialStatusFilter]);

  useEffect(() => {
    if (!openMenu) return;
    const handleOutside = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpenMenu(null);
    };
    const handleScrollOrResize = () => setOpenMenu(null);

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [openMenu]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return companies
      .filter((c) => {
        const isArchived = Boolean(c.isArchived || String(c.status || '').toUpperCase() === 'ARCHIVED');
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

  const sortBtnStyle = (align: 'left' | 'right' = 'left'): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: align === 'right' ? 'flex-end' : 'flex-start',
    gap: 4,
    background: 'none',
    border: 'none',
    color: 'inherit',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    fontWeight: 'inherit',
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    padding: 0,
  });

  const handleOpenRowMenu = (ev: React.MouseEvent<HTMLButtonElement>, c: SaasCompanySummary) => {
    ev.stopPropagation();
    if (openMenu?.company.id === c.id) {
      setOpenMenu(null);
      return;
    }
    const rect = ev.currentTarget.getBoundingClientRect();
    const menuWidth = 176;
    const menuHeight = 96;
    const left = Math.max(12, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 12));
    const spaceBelow = window.innerHeight - rect.bottom;
    const top = spaceBelow < menuHeight + 16 ? Math.max(12, rect.top - menuHeight - 6) : rect.bottom + 6;
    setOpenMenu({ company: c, top, left });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: PORTAL_UI.gap }}>
      {/* Single Page Title & Action Buttons in One Line */}
      <div className="sa-page-header">
        <div className="sa-page-header-left">
          <h2 style={PORTAL_UI.pageTitle}>Companies</h2>
          <p style={PORTAL_UI.pageSubtitle}>
            Manage customer workspaces, plans, billing status, seat limits, and renewals.
          </p>
        </div>
        <div className="sa-page-actions">
          <button
            type="button"
            className="sa-btn-secondary"
            disabled={filtered.length === 0}
            onClick={handleExportCsv}
            style={{
              ...PORTAL_UI.btnSecondary,
              cursor: filtered.length === 0 ? 'not-allowed' : 'pointer',
              opacity: filtered.length === 0 ? 0.55 : 1,
            }}
          >
            <Download size={15} /> Export CSV
          </button>
          <button
            type="button"
            className="sa-btn-primary"
            onClick={onOpenAddCompany}
            style={PORTAL_UI.btnPrimary}
          >
            <Plus size={16} /> Add Company
          </button>
        </div>
      </div>

      {/* Filters Card: Search, Plan, Payment Status, Company Status */}
      <div
        style={{
          ...PORTAL_UI.card,
          padding: 16,
          display: 'flex',
          flexWrap: 'wrap',
          gap: 12,
          alignItems: 'center',
        }}
      >
        <div style={{ position: 'relative', flex: '1 1 240px', minWidth: 200 }}>
          <Search size={16} color="#94A3B8" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search company, code, or CEO email…"
            style={{
              ...PORTAL_UI.input,
              paddingLeft: 36,
              border: '1px solid #E2E8F0',
            }}
          />
        </div>

        <select
          aria-label="Filter by plan"
          className="sa-filter-select"
          value={planFilter}
          onChange={(e) => {
            setPlanFilter(e.target.value);
            setPage(1);
          }}
          style={{ ...PORTAL_UI.select, width: 'auto', minWidth: 148, border: '1px solid #E2E8F0', fontSize: 13.5 }}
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
          className="sa-filter-select"
          value={paymentStatusFilter}
          onChange={(e) => {
            setPaymentStatusFilter(e.target.value);
            setPage(1);
          }}
          style={{ ...PORTAL_UI.select, width: 'auto', minWidth: 170, border: '1px solid #E2E8F0', fontSize: 13.5 }}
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
          className="sa-filter-select"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          style={{ ...PORTAL_UI.select, width: 'auto', minWidth: 180, border: '1px solid #E2E8F0', fontSize: 13.5 }}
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
        <div style={PORTAL_UI.tableCard}>
          <div style={{ overflowX: 'auto' }}>
            <table
              data-testid="sa-companies-table"
              style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}
            >
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3' }}>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 10px 12px 14px' }}>
                    <button type="button" onClick={() => toggleSort('name')} style={sortBtnStyle('left')}>
                      Company <ArrowUpDown size={11} />
                    </button>
                  </th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 8px' }}>CEO</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 8px' }}>Plan</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 8px' }}>Billing</th>
                  <th style={{ ...PORTAL_UI.thRight, padding: '12px 8px' }}>
                    <button type="button" onClick={() => toggleSort('amount')} style={sortBtnStyle('right')}>
                      Amount <ArrowUpDown size={11} />
                    </button>
                  </th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 8px' }}>Payment</th>
                  <th style={{ ...PORTAL_UI.thRight, padding: '12px 8px' }}>
                    <button type="button" onClick={() => toggleSort('employees')} style={sortBtnStyle('right')}>
                      Employees <ArrowUpDown size={11} />
                    </button>
                  </th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 8px' }}>
                    <button type="button" onClick={() => toggleSort('renewal')} style={sortBtnStyle('left')}>
                      Renewal <ArrowUpDown size={11} />
                    </button>
                  </th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 8px' }}>Status</th>
                  <th style={{ ...PORTAL_UI.thRight, padding: '12px 14px 12px 8px' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((c) => {
                  const isArchived = Boolean(c.isArchived || String(c.status || '').toUpperCase() === 'ARCHIVED');
                  const payStat = c.paymentStatus || (c.isGrandfathered ? 'LEGACY' : 'NOT_PAID');
                  const cycleLabel = formatBillingCycleLabel(c.billingCycle, c.subscriptionStatus, c.isGrandfathered);
                  const ceoEmail = c.ceoEmail || c.adminEmail || 'Not set';
                  return (
                    <tr
                      key={c.id}
                      style={{
                        height: 62,
                        borderBottom: '1px solid #F1F5F9',
                        opacity: isArchived ? 0.72 : 1,
                      }}
                    >
                      {/* 1. Company (Left aligned, single-line ellipsis with hover title) */}
                      <td style={{ padding: '10px 10px 10px 14px', maxWidth: 165, verticalAlign: 'middle' }}>
                        <button
                          type="button"
                          onClick={() => onOpenCompany(c.id)}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            textAlign: 'left',
                            cursor: 'pointer',
                            maxWidth: '100%',
                            display: 'block',
                          }}
                        >
                          <div
                            title={c.name}
                            style={{
                              fontWeight: 700,
                              color: '#0E7490',
                              fontSize: 12.5,
                              lineHeight: 1.3,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              maxWidth: 148,
                            }}
                          >
                            {c.name}
                          </div>
                          <div style={{ fontSize: 11, color: '#64748B', marginTop: 2, whiteSpace: 'nowrap' }}>
                            {c.companyCode}
                          </div>
                        </button>
                      </td>

                      {/* 2. CEO (Left aligned, email strictly 1 line with ellipsis & full email on hover) */}
                      <td style={{ padding: '10px 8px', maxWidth: 158, verticalAlign: 'middle' }}>
                        <div
                          title={c.ceoName || c.adminName || '—'}
                          style={{
                            fontWeight: 600,
                            color: '#1E293B',
                            fontSize: 12.5,
                            lineHeight: 1.3,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            maxWidth: 142,
                          }}
                        >
                          {c.ceoName || c.adminName || '—'}
                        </div>
                        <div
                          data-testid="sa-company-email"
                          title={ceoEmail}
                          style={{
                            fontSize: 11,
                            color: '#64748B',
                            marginTop: 2,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            maxWidth: 142,
                          }}
                        >
                          {ceoEmail}
                        </div>
                      </td>

                      {/* 3. Plan */}
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap', verticalAlign: 'middle' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '2px 8px',
                            borderRadius: 9999,
                            fontSize: 11,
                            fontWeight: 600,
                            background: c.isGrandfathered ? '#ECFEFF' : '#F1F5F9',
                            color: c.isGrandfathered ? '#0E7490' : '#334155',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {formatPlanName(c.planCode, c.planName, c.isGrandfathered)}
                        </span>
                      </td>

                      {/* 4. Billing Cycle */}
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap', color: '#334155', fontWeight: 500, verticalAlign: 'middle' }}>
                        {cycleLabel}
                      </td>

                      {/* 5. Amount (Right aligned, tabular numerals) */}
                      <td
                        data-testid="sa-col-amount"
                        style={{
                          padding: '10px 8px',
                          whiteSpace: 'nowrap',
                          textAlign: 'right',
                          fontWeight: 600,
                          color: '#1E293B',
                          fontVariantNumeric: 'tabular-nums',
                          verticalAlign: 'middle',
                        }}
                      >
                        {c.isGrandfathered ? (
                          <span style={{ color: '#64748B', fontWeight: 500 }}>Legacy</span>
                        ) : c.amount && c.amount > 0 ? (
                          formatCurrencyINR(c.amount, c.currency)
                        ) : (
                          <span style={{ color: '#94A3B8', fontWeight: 500 }}>₹0</span>
                        )}
                      </td>

                      {/* 6. Payment Status */}
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap', verticalAlign: 'middle' }}>
                        <span
                          style={{
                            ...getStatusBadgeStyle(payStat),
                            padding: '2px 8px',
                            borderRadius: 9999,
                            fontSize: 11,
                            fontWeight: 600,
                            display: 'inline-block',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {formatStatusLabel(payStat)}
                        </span>
                      </td>

                      {/* 7. Employees Used / Limit (Right aligned, tabular numerals) */}
                      <td
                        data-testid="sa-col-employees"
                        style={{
                          padding: '10px 8px',
                          whiteSpace: 'nowrap',
                          textAlign: 'right',
                          fontVariantNumeric: 'tabular-nums',
                          verticalAlign: 'middle',
                        }}
                      >
                        <div style={{ fontWeight: 700, color: '#1E293B', lineHeight: 1.3 }}>
                          {c.activeEmployees} / {c.isGrandfathered ? 'Unlimited' : (c.maxEmployees ?? 'Custom')}
                        </div>
                        <div style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>
                          Total {c.totalEmployees ?? c.activeEmployees} · Logins {c.activeLoginUsers ?? 0}
                        </div>
                      </td>

                      {/* 8. Renewal Date */}
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap', color: '#334155', verticalAlign: 'middle' }}>
                        {c.isGrandfathered ? (
                          <span style={{ color: '#64748B' }}>No expiry</span>
                        ) : (
                          <div>
                            <div style={{ lineHeight: 1.3, fontVariantNumeric: 'tabular-nums' }}>
                              {formatDateDDMMYYYY(c.renewalDate)}
                            </div>
                            {c.daysRemaining !== null && c.daysRemaining !== undefined && (
                              <div style={{ fontSize: 11, color: c.daysRemaining <= 3 ? '#B91C1C' : '#64748B', marginTop: 2 }}>
                                {c.daysRemaining < 0 ? `${Math.abs(c.daysRemaining)}d overdue` : `${c.daysRemaining}d left`}
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      {/* 9. Company Status */}
                      <td style={{ padding: '10px 8px', whiteSpace: 'nowrap', verticalAlign: 'middle' }}>
                        <span
                          style={{
                            ...getStatusBadgeStyle(isArchived ? 'ARCHIVED' : (c.subscriptionStatus || c.status)),
                            padding: '2px 8px',
                            borderRadius: 9999,
                            fontSize: 11,
                            fontWeight: 600,
                            display: 'inline-block',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {formatStatusLabel(isArchived ? 'ARCHIVED' : (c.subscriptionStatus || c.status))}
                        </span>
                      </td>

                      {/* 10. Actions: Open + 3-dot menu for Suspend / Archive */}
                      <td style={{ padding: '10px 14px 10px 8px', textAlign: 'right', whiteSpace: 'nowrap', verticalAlign: 'middle' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: 5 }}>
                          <button
                            type="button"
                            className="sa-btn-secondary"
                            onClick={() => onOpenCompany(c.id)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              height: 30,
                              padding: '0 9px',
                              borderRadius: 8,
                              border: '1px solid #CBD5E1',
                              background: '#FFFFFF',
                              color: '#1E293B',
                              fontSize: 11.5,
                              fontWeight: 600,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <ExternalLink size={11} /> Open
                          </button>
                          {!c.isGrandfathered && (
                            <button
                              type="button"
                              data-testid="sa-row-more-btn"
                              aria-label={`More actions for ${c.name}`}
                              aria-haspopup="menu"
                              aria-expanded={openMenu?.company.id === c.id}
                              className="sa-btn-secondary"
                              onClick={(ev) => handleOpenRowMenu(ev, c)}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                width: 30,
                                height: 30,
                                borderRadius: 8,
                                border: openMenu?.company.id === c.id ? '1px solid #0E7490' : '1px solid #E2E8F0',
                                background: openMenu?.company.id === c.id ? '#ECFEFF' : '#FFFFFF',
                                color: '#475569',
                                cursor: 'pointer',
                              }}
                            >
                              <MoreVertical size={14} />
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
                style={{ height: 32, padding: '0 8px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#1E293B', fontSize: 13 }}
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
                style={{ height: 32, padding: '0 9px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', cursor: safePage <= 1 ? 'not-allowed' : 'pointer', opacity: safePage <= 1 ? 0.5 : 1, display: 'inline-flex', alignItems: 'center' }}
              >
                <ChevronLeft size={14} />
              </button>
              {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPage(p)}
                  style={{
                    minWidth: 32,
                    height: 32,
                    padding: '0 9px',
                    borderRadius: 8,
                    border: p === safePage ? '1px solid #0E7490' : '1px solid #CBD5E1',
                    background: p === safePage ? '#0E7490' : '#FFFFFF',
                    color: p === safePage ? '#FFFFFF' : '#1E293B',
                    fontWeight: 600,
                    fontSize: 13,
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
                style={{ height: 32, padding: '0 9px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', cursor: safePage >= totalPages ? 'not-allowed' : 'pointer', opacity: safePage >= totalPages ? 0.5 : 1, display: 'inline-flex', alignItems: 'center' }}
              >
                <ChevronRight size={14} />
              </button>
              <span style={{ marginLeft: 8 }}>Go to page</span>
              <input
                value={goToInput}
                onChange={(e) => setGoToInput(e.target.value.replace(/\D/g, ''))}
                style={{ width: 46, height: 32, padding: '0 6px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, textAlign: 'center', boxSizing: 'border-box' }}
              />
              <button
                type="button"
                onClick={() => {
                  const n = Number(goToInput);
                  if (n >= 1 && n <= totalPages) setPage(n);
                  setGoToInput('');
                }}
                style={{ height: 32, padding: '0 10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#0E7490', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
              >
                Go ›
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating 3-Dot Row Action Menu (Portal-safe fixed positioning, never clipped) */}
      {openMenu && (() => {
        const c = openMenu.company;
        const isArchived = Boolean(c.isArchived || String(c.status || '').toUpperCase() === 'ARCHIVED');
        const isSuspended = c.status === 'SUSPENDED' || c.subscriptionStatus === 'SUSPENDED';
        return (
          <div
            ref={menuRef}
            role="menu"
            data-testid="sa-row-more-menu"
            style={{
              position: 'fixed',
              top: openMenu.top,
              left: openMenu.left,
              width: 176,
              background: '#FFFFFF',
              border: '1px solid #E7ECF3',
              borderRadius: 12,
              padding: 6,
              boxShadow: '0 16px 24px -4px rgba(15, 23, 42, 0.14), 0 6px 10px -4px rgba(15, 23, 42, 0.06)',
              zIndex: 80,
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
            }}
          >
            {!isArchived && (
              <button
                type="button"
                role="menuitem"
                className={isSuspended ? 'sa-menu-item' : 'sa-menu-item-danger'}
                onClick={() => {
                  setOpenMenu(null);
                  onRequestSuspendOrReactivate(c, isSuspended ? 'REACTIVATE' : 'SUSPEND');
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 9,
                  width: '100%',
                  padding: '9px 10px',
                  borderRadius: 8,
                  border: 'none',
                  background: 'transparent',
                  color: isSuspended ? '#15803D' : '#B91C1C',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                {isSuspended ? <PlayCircle size={14} /> : <PauseCircle size={14} />}
                {isSuspended ? 'Reactivate' : 'Suspend'}
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="sa-menu-item"
              onClick={() => {
                setOpenMenu(null);
                onRequestArchiveOrRestore(c, isArchived ? 'RESTORE' : 'ARCHIVE');
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                width: '100%',
                padding: '9px 10px',
                borderRadius: 8,
                border: 'none',
                background: 'transparent',
                color: isArchived ? '#0E7490' : '#334155',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              {isArchived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
              {isArchived ? 'Restore' : 'Archive'}
            </button>
          </div>
        );
      })()}
    </div>
  );
};
