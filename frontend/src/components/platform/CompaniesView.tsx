import React, { useMemo, useState } from 'react';
import {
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
  formatDateDDMMYYYY,
  formatPlanName,
  formatRelativeTime,
  formatStatusLabel,
  getStatusBadgeStyle,
} from './portalHelpers';

interface CompaniesViewProps {
  companies: SaasCompanySummary[];
  loading: boolean;
  initialStatusFilter?: string;
  onOpenCompany: (companyId: string) => void;
  onOpenAddCompany: () => void;
  onRequestSuspendOrReactivate: (company: SaasCompanySummary, action: 'SUSPEND' | 'REACTIVATE') => void;
}

type SortKey = 'name' | 'employees' | 'renewal' | 'lastActive' | 'createdAt';

export const CompaniesView: React.FC<CompaniesViewProps> = ({
  companies,
  loading,
  initialStatusFilter = 'ALL',
  onOpenCompany,
  onOpenAddCompany,
  onRequestSuspendOrReactivate,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState(initialStatusFilter);
  const [planFilter, setPlanFilter] = useState('ALL');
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
        if (q) {
          const hay = `${c.name} ${c.companyCode} ${c.id} ${c.adminEmail || ''} ${c.adminName || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        if (statusFilter !== 'ALL') {
          const s = (c.subscriptionStatus || c.status || '').toUpperCase();
          if (statusFilter === 'TRIAL_ALL') {
            if (!['TRIAL_PENDING', 'TRIAL_ACTIVE', 'TRIAL_EXPIRING', 'TRIAL_EXPIRED'].includes(s)) return false;
          } else if (s !== statusFilter && (c.status || '').toUpperCase() !== statusFilter) {
            return false;
          }
        }
        if (planFilter !== 'ALL') {
          if (planFilter === 'LEGACY') {
            if (!c.isGrandfathered) return false;
          } else if ((c.planCode || '').toUpperCase() !== planFilter) {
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
        } else if (sortBy === 'renewal') {
          const ta = a.renewalDate ? new Date(a.renewalDate).getTime() : Number.MAX_SAFE_INTEGER;
          const tb = b.renewalDate ? new Date(b.renewalDate).getTime() : Number.MAX_SAFE_INTEGER;
          cmp = ta - tb;
        } else if (sortBy === 'lastActive') {
          const ta = a.lastActiveAt ? new Date(a.lastActiveAt).getTime() : 0;
          const tb = b.lastActiveAt ? new Date(b.lastActiveAt).getTime() : 0;
          cmp = ta - tb;
        } else {
          const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
          const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
          cmp = ta - tb;
        }
        return sortDir === 'asc' ? cmp : -cmp;
      });
  }, [companies, search, statusFilter, planFilter, sortBy, sortDir]);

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
        'Company Name',
        'Company Code',
        'Plan',
        'Status',
        'Active Employees',
        'Inactive Employees',
        'Total Employees',
        'Employee Limit',
        'Active Login Users',
        'Renewal Date',
        'Admin Contact',
        'Last Active',
      ],
      filtered.map((c) => [
        c.name,
        c.companyCode,
        formatPlanName(c.planCode, c.planName, c.isGrandfathered),
        formatStatusLabel(c.subscriptionStatus || c.status),
        c.activeEmployees,
        c.inactiveEmployees ?? 0,
        c.totalEmployees ?? c.activeEmployees,
        c.isGrandfathered ? 'Unlimited (Legacy)' : (c.maxEmployees ?? 'Custom'),
        c.activeLoginUsers ?? 0,
        c.isGrandfathered ? 'No expiry' : formatDateDDMMYYYY(c.renewalDate),
        c.adminEmail || '—',
        c.lastActiveAt ? formatDateDDMMYYYY(c.lastActiveAt) : 'Never',
      ])
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Header */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700, color: '#1E293B' }}>Companies</h2>
          <p style={{ margin: '4px 0 0', fontSize: 14, color: '#64748B' }}>
            Manage all customer workspaces, seat limits, trials, and access status.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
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
              cursor: 'pointer',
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

      {/* Filters Card */}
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
        <div style={{ position: 'relative', flex: '1 1 240px' }}>
          <Search size={16} color="#94A3B8" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)' }} />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search by company name, code, or admin email…"
            style={{
              width: '100%',
              padding: '9px 12px 9px 36px',
              borderRadius: 10,
              border: '1px solid #E2E8F0',
              fontSize: 14,
              color: '#1E293B',
            }}
          />
        </div>

        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid #E2E8F0', fontSize: 14, background: '#FFFFFF', color: '#1E293B' }}
        >
          <option value="ALL">All Statuses</option>
          <option value="ACTIVE">Active</option>
          <option value="TRIAL_ALL">On Trial</option>
          <option value="GRACE_PERIOD">Grace Period</option>
          <option value="SUSPENDED">Suspended</option>
        </select>

        <select
          aria-label="Filter by plan"
          value={planFilter}
          onChange={(e) => {
            setPlanFilter(e.target.value);
            setPage(1);
          }}
          style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid #E2E8F0', fontSize: 14, background: '#FFFFFF', color: '#1E293B' }}
        >
          <option value="ALL">All Plans</option>
          <option value="LEGACY">Legacy plan</option>
          <option value="BASIC">Basic Plan</option>
          <option value="STANDARD">Standard Plan</option>
          <option value="ADVANCED">Advanced Plan</option>
          <option value="CUSTOM">Custom Plan</option>
        </select>
      </div>

      {/* Data Table Card */}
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
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead>
              <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B', fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4 }}>
                <th style={{ padding: '13px 16px' }}>
                  <button type="button" onClick={() => toggleSort('name')} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0 }}>
                    Company <ArrowUpDown size={12} />
                  </button>
                </th>
                <th style={{ padding: '13px 14px' }}>Plan</th>
                <th style={{ padding: '13px 14px' }}>Status</th>
                <th style={{ padding: '13px 14px' }}>
                  <button type="button" onClick={() => toggleSort('employees')} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0 }}>
                    Employees Used / Limit <ArrowUpDown size={12} />
                  </button>
                </th>
                <th style={{ padding: '13px 14px' }}>
                  <button type="button" onClick={() => toggleSort('renewal')} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0 }}>
                    Renewal Date <ArrowUpDown size={12} />
                  </button>
                </th>
                <th style={{ padding: '13px 14px' }}>Admin Contact</th>
                <th style={{ padding: '13px 14px' }}>
                  <button type="button" onClick={() => toggleSort('lastActive')} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0 }}>
                    Last Active <ArrowUpDown size={12} />
                  </button>
                </th>
                <th style={{ padding: '13px 16px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && pageRows.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ padding: 36, textAlign: 'center', color: '#64748B' }}>
                    Loading companies…
                  </td>
                </tr>
              ) : pageRows.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ padding: 36, textAlign: 'center', color: '#64748B' }}>
                    No companies match your search or filters.
                  </td>
                </tr>
              ) : (
                pageRows.map((c) => {
                  const isSuspended = c.status === 'SUSPENDED' || c.subscriptionStatus === 'SUSPENDED';
                  return (
                    <tr key={c.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                      <td style={{ padding: '14px 16px' }}>
                        <button
                          type="button"
                          onClick={() => onOpenCompany(c.id)}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            textAlign: 'left',
                            cursor: 'pointer',
                          }}
                        >
                          <div style={{ fontWeight: 700, color: '#0E7490', fontSize: 14 }}>{c.name}</div>
                          <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                            Code: {c.companyCode}
                          </div>
                        </button>
                      </td>
                      <td style={{ padding: '14px 14px', whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            whiteSpace: 'nowrap',
                            padding: '3px 10px',
                            borderRadius: 9999,
                            fontSize: 12,
                            fontWeight: 600,
                            background: c.isGrandfathered ? '#ECFEFF' : '#F1F5F9',
                            color: c.isGrandfathered ? '#0E7490' : '#334155',
                          }}
                        >
                          {formatPlanName(c.planCode, c.planName, c.isGrandfathered)}
                        </span>
                      </td>
                      <td style={{ padding: '14px 14px' }}>
                        <span
                          style={{
                            ...getStatusBadgeStyle(c.subscriptionStatus || c.status),
                            padding: '4px 10px',
                            borderRadius: 9999,
                            fontSize: 12,
                            fontWeight: 600,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {formatStatusLabel(c.subscriptionStatus || c.status)}
                        </span>
                      </td>
                      <td style={{ padding: '14px 14px' }}>
                        <div style={{ fontWeight: 600, color: '#1E293B' }}>
                          {c.activeEmployees} / {c.isGrandfathered ? 'Unlimited' : (c.maxEmployees ?? 'Custom')}
                        </div>
                        <div style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>
                          Total: {c.totalEmployees ?? c.activeEmployees} · Login users: {c.activeLoginUsers ?? 0}
                        </div>
                      </td>
                      <td style={{ padding: '14px 14px', color: '#334155', whiteSpace: 'nowrap' }}>
                        {c.isGrandfathered ? (
                          <span style={{ color: '#64748B' }}>No expiry</span>
                        ) : (
                          <div>
                            <div>{formatDateDDMMYYYY(c.renewalDate)}</div>
                            {c.daysRemaining !== null && c.daysRemaining !== undefined && (
                              <div style={{ fontSize: 11, color: c.daysRemaining <= 3 ? '#B91C1C' : '#64748B', marginTop: 2 }}>
                                {c.daysRemaining < 0 ? `${Math.abs(c.daysRemaining)}d overdue` : `${c.daysRemaining}d left`}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '14px 14px' }}>
                        <div style={{ fontSize: 13, color: '#1E293B', fontWeight: 500 }}>{c.adminName || '—'}</div>
                        <div style={{ fontSize: 12, color: '#64748B' }}>{c.adminEmail || 'Not set'}</div>
                      </td>
                      <td style={{ padding: '14px 14px', color: '#64748B', fontSize: 13, whiteSpace: 'nowrap' }}>
                        {formatRelativeTime(c.lastActiveAt)}
                      </td>
                      <td style={{ padding: '14px 16px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            type="button"
                            onClick={() => onOpenCompany(c.id)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '6px 11px',
                              borderRadius: 9,
                              border: '1px solid #CBD5E1',
                              background: '#FFFFFF',
                              color: '#1E293B',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            <ExternalLink size={13} /> Open
                          </button>
                          {!c.isGrandfathered && (
                            <button
                              type="button"
                              onClick={() => onRequestSuspendOrReactivate(c, isSuspended ? 'REACTIVATE' : 'SUSPEND')}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                padding: '6px 10px',
                                borderRadius: 9,
                                border: isSuspended ? '1px solid #BBF7D0' : '1px solid #FECACA',
                                background: isSuspended ? '#DCFCE7' : '#FEF2F2',
                                color: isSuspended ? '#15803D' : '#B91C1C',
                                fontSize: 12,
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              {isSuspended ? <PlayCircle size={13} /> : <PauseCircle size={13} />}
                              {isSuspended ? 'Reactivate' : 'Suspend'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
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
    </div>
  );
};
