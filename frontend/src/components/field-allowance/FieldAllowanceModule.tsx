// VRM Enterprise HRMS - Finance and Claims Module (Workflow A No-Advance & Workflow B Advance)
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  Check,
  Clock,
  Eye,
  FileText,
  Loader2,
  MapPin,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  TrendingDown,
  Upload,
  Users,
  WalletCards,
  X,
} from 'lucide-react';
import { useHRMS } from '../../context/HRMSContext';
import { fieldAllowanceService } from '../../services/fieldAllowanceService';
import type {
  FieldAllowanceCategory,
  FieldAllowanceDetail,
  FieldAllowanceDistribution,
  FieldAllowanceRequest,
  FieldAllowanceRequestPayload,
  FieldAllowanceSummary,
} from '../../types/fieldAllowance';
import { StandardTablePagination } from '../common/StandardTablePagination';
import { ExportDropdown } from '../common/ExportDropdown';
import {
  CalendarMonthYearFilter,
  getCurrentCalendarMonthYear,
  matchesCalendarMonthYear,
  matchesCalendarMonthYearRange,
} from '../common/CalendarMonthYearFilter';
import { downloadCSV, downloadExcel, downloadPDF, ExportColumn } from '../../utils/exportUtils';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import { ProofViewerModal } from '../petty-cash/ProofViewerModal';
import { StandardFloatingActionBar } from '../common/StandardFloatingActionBar';
import { FieldAllowanceAccountsDesk } from './FieldAllowanceAccountsDesk';
import { FieldAllowanceDetailModal } from './FieldAllowanceDetailModal';
import {
  CATEGORY_OPTIONS,
  STATUS_LABELS,
  canUserReviewRequest,
  formatInr,
  formatSignedInr,
  generateIdempotencyKey,
  getStatusPillClass,
  isActiveVisitStatus,
  isClosedStatus,
  isOwnerOfRequest,
  isPendingReviewStatus,
  isPendingSettlementStatus,
  readReceiptFile,
  todayIso,
} from './fieldAllowanceHelpers';
import '../petty-cash/PettyCash.css';
import './FieldAllowance.css';
import { isCeoRole, isCeoOrHrRole, isAccountsRole } from '../../utils/roleAccess';

export const FieldAllowanceModule: React.FC = () => {
  const { currentUser } = useHRMS();
  const isCeo = isCeoRole(currentUser);
  const isManagement = isCeoOrHrRole(currentUser);
  const isAccountsUser = isAccountsRole(currentUser);

  // Role mode: Accounts defaults to Accounts Desk; HR defaults to All Claims (can switch to My Visits); CEO sees All Claims only; Employee sees My Visits
  const [viewScope, setViewScope] = useState<'ACCOUNTS' | 'ALL' | 'MINE'>(() =>
    isAccountsUser && !isManagement ? 'ACCOUNTS' : isManagement ? 'ALL' : 'MINE'
  );

  const [rows, setRows] = useState<FieldAllowanceRequest[]>([]);
  const [distributions, setDistributions] = useState<FieldAllowanceDistribution[]>([]);
  const [summary, setSummary] = useState<FieldAllowanceSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const initialCalendarPeriod = useMemo(() => getCurrentCalendarMonthYear(), []);
  const [search, setSearch] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [selectedMonth, setSelectedMonth] = useState<string>(initialCalendarPeriod.month);
  const [selectedYear, setSelectedYear] = useState<string>(initialCalendarPeriod.year);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [selectedTripIds, setSelectedTripIds] = useState<Set<string>>(new Set());

  const [isRequestModalOpen, setIsRequestModalOpen] = useState<boolean>(false);
  const [editingDetail, setEditingDetail] = useState<FieldAllowanceDetail | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<FieldAllowanceDetail | null>(null);
  const [proofViewer, setProofViewer] = useState<{ isOpen: boolean; url: string; title: string }>({
    isOpen: false,
    url: '',
    title: '',
  });

  const showToast = useCallback((type: 'success' | 'error', text: string) => {
    setFeedback({ type, text });
    window.setTimeout(() => setFeedback(null), 4500);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const fetchMineOnly = viewScope === 'MINE';
      const [requestRows, summaryData, distHistory] = await Promise.all([
        fieldAllowanceService.list(fetchMineOnly ? { scope: 'mine' } : {}),
        isManagement || isAccountsUser
          ? fieldAllowanceService.summary().catch(() => null)
          : Promise.resolve(null),
        isAccountsUser || isManagement
          ? fieldAllowanceService.distributions().catch(() => [])
          : Promise.resolve([]),
      ]);
      setRows(requestRows || []);
      setSummary(summaryData);
      setDistributions(distHistory || []);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Unable to load Finance and Claims records.');
    } finally {
      setLoading(false);
    }
  }, [isAccountsUser, isManagement, viewScope, showToast]);

  useEffect(() => {
    const handle = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(handle);
  }, [refresh]);

  const openDetailModal = async (row: FieldAllowanceRequest) => {
    try {
      setBusy(true);
      const freshDetail = await fieldAllowanceService.detail(row.id);
      setSelectedDetail(freshDetail);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Unable to load visit details.');
    } finally {
      setBusy(false);
    }
  };

  const openEditModal = async (rowOrDetail: FieldAllowanceRequest | FieldAllowanceDetail) => {
    try {
      setBusy(true);
      const full =
        'approvals' in rowOrDetail ? rowOrDetail : await fieldAllowanceService.detail(rowOrDetail.id);
      setEditingDetail(full);
      setSelectedDetail(null);
      setIsRequestModalOpen(true);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Unable to load request for editing.');
    } finally {
      setBusy(false);
    }
  };

  const isAllPeriodSelected = selectedMonth === 'ALL' && selectedYear === 'ALL';

  const monthScopedRows = useMemo(() => {
    if (isAllPeriodSelected) return rows;
    return rows.filter((row) =>
      matchesCalendarMonthYearRange(row.start_date, row.end_date, selectedMonth, selectedYear, row.created_at)
    );
  }, [rows, selectedMonth, selectedYear, isAllPeriodSelected]);

  const monthScopedDistributions = useMemo(() => {
    if (isAllPeriodSelected) return distributions;
    return distributions.filter((d) =>
      matchesCalendarMonthYear(d.distribution_date || d.created_at, selectedMonth, selectedYear)
    );
  }, [distributions, selectedMonth, selectedYear, isAllPeriodSelected]);

  const kpiMetrics = useMemo(() => {
    const useSummary = viewScope === 'ALL' && summary !== null && isAllPeriodSelected;
    const totalAllocated = useSummary
      ? Number(summary.total_distributed_amount || 0)
      : monthScopedRows.reduce((sum, r) => sum + Number(r.allocated_amount || 0), 0);
    const totalSpent = useSummary
      ? Number(summary.total_spent_amount || 0)
      : monthScopedRows.reduce((sum, r) => sum + Number(r.total_spent || 0), 0);
    const pendingApproval = useSummary
      ? Number(summary.pending_approval || 0)
      : monthScopedRows.filter((r) => isPendingReviewStatus(r.status)).length;
    const allocatedMembers = useSummary
      ? Number(summary.total_allocated_members || 0)
      : new Set(monthScopedRows.filter((r) => Number(r.allocated_amount || 0) > 0).map((r) => r.employee_id)).size;

    // Exact signed balance: Allocated Amount - Spent Amount (never clamped to 0!)
    const netBalance = Math.round((totalAllocated - totalSpent) * 100) / 100;

    return {
      allocatedMembers,
      totalAllocated,
      totalSpent,
      netBalance,
      pendingApproval,
    };
  }, [monthScopedRows, summary, viewScope, isAllPeriodSelected]);

  const filteredRows = useMemo(() => {
    return monthScopedRows.filter((row) => {
      const term = search.trim().toLowerCase();
      const matchesSearch =
        !term ||
        [row.employee_name, row.employee_id, row.trip_code, row.purpose, row.destination, row.department_name].some(
          (val) => val?.toLowerCase().includes(term)
        );
      if (!matchesSearch) return false;

      if (statusFilter === 'ALL' || !statusFilter) return true;
      if (statusFilter === 'ACTIVE_VISITS') return isActiveVisitStatus(row.status);
      if (statusFilter === 'PENDING_REVIEW') return isPendingReviewStatus(row.status);
      if (statusFilter === 'PENDING_SETTLEMENT') return isPendingSettlementStatus(row.status);
      if (statusFilter === 'CLOSED') return isClosedStatus(row.status);
      return row.status === statusFilter;
    });
  }, [monthScopedRows, search, statusFilter]);

  const paginatedRows = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, currentPage, pageSize]);

  const exportColumns: ExportColumn[] = [
    { label: 'Trip #', key: 'trip_code' },
    { label: 'Employee Name', key: 'employee_name' },
    { label: 'Employee ID', key: 'employee_id' },
    { label: 'Department', key: 'department_name' },
    { label: 'Purpose', key: 'purpose' },
    { label: 'Destination', key: 'destination' },
    { label: 'Start Date', key: 'start_date_fmt' },
    { label: 'End Date', key: 'end_date_fmt' },
    { label: 'Advance Type', key: 'advance_type' },
    { label: 'Requested (₹)', key: 'requested_fmt' },
    { label: 'Allocated (₹)', key: 'allocated_fmt' },
    { label: 'Spent (₹)', key: 'spent_fmt' },
    { label: 'Balance (₹)', key: 'balance_fmt' },
    { label: 'Status', key: 'status_label' },
  ];

  const getExportData = () =>
    filteredRows.map((r) => ({
      ...r,
      start_date_fmt: formatDateDDMMYYYY(r.start_date),
      end_date_fmt: formatDateDDMMYYYY(r.end_date),
      advance_type: r.advance_required ? 'Advance Required' : 'No Advance',
      requested_fmt: Number(r.requested_amount || 0).toFixed(2),
      allocated_fmt: Number(r.allocated_amount || 0).toFixed(2),
      spent_fmt: Number(r.total_spent || 0).toFixed(2),
      balance_fmt: Number(r.balance || 0).toFixed(2),
      status_label: STATUS_LABELS[r.status] || r.status,
    }));

  const handleExportCSV = () =>
    downloadCSV(getExportData(), `Finance_and_Claims_${todayIso()}`, exportColumns);
  const handleExportExcel = () =>
    downloadExcel(getExportData(), `Finance_and_Claims_${todayIso()}`, exportColumns);
  const handleExportPDF = () =>
    downloadPDF(
      getExportData(),
      'Finance and Claims Report',
      `Finance_and_Claims_${todayIso()}`,
      exportColumns
    );

  const canCreateNewRequest = !isCeo && (viewScope === 'MINE' || (!isManagement && !isAccountsUser));
  const showEmployeeColumn = viewScope === 'ALL';

  const pageHeading =
    viewScope === 'ACCOUNTS'
      ? 'Finance and Claims — Accounts'
      : viewScope === 'ALL'
      ? 'Finance and Claims Management'
      : 'My Finance and Claims';

  return (
    <div className="petty-cash-container fa-root">
      {/* Toast Notification */}
      {feedback && (
        <div
          role="status"
          style={{
            position: 'fixed',
            top: '84px',
            right: '16px',
            left: 'auto',
            maxWidth: 'calc(100vw - 32px)',
            zIndex: 25000,
            background: feedback.type === 'success' ? '#0F766E' : '#B91C1C',
            color: '#FFFFFF',
            padding: '12px 16px',
            borderRadius: '12px',
            boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.2)',
            fontSize: '0.86rem',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          {feedback.type === 'success' ? <Check size={16} /> : <AlertTriangle size={16} />}
          <span style={{ wordBreak: 'break-word' }}>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            style={{ background: 'transparent', border: 'none', color: '#FFFFFF', cursor: 'pointer', padding: 0 }}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="fa-header">
        <div className="fa-title-wrap">
          <h1>
            <span>{pageHeading}</span>
          </h1>
        </div>

        <div className="fa-header-actions">
          {/* Role Workspace Switcher (HR can switch All / My Visits; Accounts can switch Accounts Desk / My Visits; CEO sees All only) */}
          {!isCeo && isAccountsUser && !isManagement && (
            <div className="fa-view-switcher">
              <button
                type="button"
                className={`fa-view-switch-btn ${viewScope === 'ACCOUNTS' ? 'active' : ''}`}
                onClick={() => setViewScope('ACCOUNTS')}
              >
                Accounts Desk
              </button>
              <button
                type="button"
                className={`fa-view-switch-btn ${viewScope === 'MINE' ? 'active' : ''}`}
                onClick={() => setViewScope('MINE')}
              >
                My Visits
              </button>
            </div>
          )}

          {!isCeo && isManagement && (
            <div className="fa-view-switcher">
              <button
                type="button"
                className={`fa-view-switch-btn ${viewScope === 'ALL' ? 'active' : ''}`}
                onClick={() => setViewScope('ALL')}
              >
                Team Claims
              </button>
              <button
                type="button"
                className={`fa-view-switch-btn ${viewScope === 'MINE' ? 'active' : ''}`}
                onClick={() => setViewScope('MINE')}
              >
                My Visits
              </button>
            </div>
          )}

          <CalendarMonthYearFilter
            variant="icon"
            month={selectedMonth}
            year={selectedYear}
            onMonthChange={(m) => {
              setSelectedMonth(m);
              setCurrentPage(1);
            }}
            onYearChange={(y) => {
              setSelectedYear(y);
              setCurrentPage(1);
            }}
            allowAll
          />

          {canCreateNewRequest && (
            <button
              type="button"
              className="btn-primary"
              onClick={() => {
                setEditingDetail(null);
                setIsRequestModalOpen(true);
              }}
            >
              <Plus size={18} strokeWidth={2.5} />
              <span>New Request</span>
            </button>
          )}

          <ExportDropdown
            onExportExcel={handleExportExcel}
            onExportPDF={handleExportPDF}
            onExportCSV={handleExportCSV}
            label="Download Report"
            variant="secondary"
          />
        </div>
      </div>

      {/* ACCOUNTS WORKSPACE */}
      {viewScope === 'ACCOUNTS' ? (
        <FieldAllowanceAccountsDesk
          requests={monthScopedRows}
          distributions={monthScopedDistributions}
          busy={busy}
          onRefresh={refresh}
          onOpenDetail={openDetailModal}
          onViewProof={(url, title) => setProofViewer({ isOpen: true, url, title })}
          onToast={showToast}
        />
      ) : (
        <>
          {/* KPI Cards — Executive (CEO/HR) vs Employee */}
          {viewScope === 'ALL' ? (
            <div className="fa-kpi-grid">
              <div className="kpi-card" style={{ border: '1px solid #E7ECF3', backgroundColor: '#FFFFFF' }}>
                <div className="kpi-card-header">
                  <span style={{ fontWeight: 700, color: '#64748B' }}>TOTAL ALLOCATED MEMBERS</span>
                  <div className="kpi-icon-wrapper" style={{ color: '#0E7490' }}>
                    <Users size={16} />
                  </div>
                </div>
                <div className="kpi-card-body">
                  <div className="kpi-value" style={{ color: '#0F172A' }}>
                    {kpiMetrics.allocatedMembers}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: '2px' }}>
                    Employees with Confirmed Advances
                  </div>
                </div>
              </div>

              <div className="kpi-card" style={{ border: '1px solid #E7ECF3', backgroundColor: '#FFFFFF' }}>
                <div className="kpi-card-header">
                  <span style={{ fontWeight: 700, color: '#64748B' }}>TOTAL ALLOCATED AMOUNT</span>
                  <div className="kpi-icon-wrapper emerald" style={{ color: '#10B981' }}>
                    <ShieldCheck size={16} />
                  </div>
                </div>
                <div className="kpi-card-body">
                  <div className="kpi-value" style={{ color: '#059669' }}>
                    {formatInr(kpiMetrics.totalAllocated)}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: '2px' }}>
                    Confirmed Advance Disbursements
                  </div>
                </div>
              </div>

              <div
                className="kpi-card"
                onClick={() => {
                  setStatusFilter((prev) => (prev === 'PENDING_REVIEW' ? 'ALL' : 'PENDING_REVIEW'));
                  setCurrentPage(1);
                }}
                style={{
                  cursor: 'pointer',
                  border: statusFilter === 'PENDING_REVIEW' ? '2px solid #F59E0B' : '1px solid #E7ECF3',
                  backgroundColor: statusFilter === 'PENDING_REVIEW' ? '#FFFBEB' : '#FFFFFF',
                }}
              >
                <div className="kpi-card-header">
                  <span style={{ fontWeight: 700, color: '#64748B' }}>PENDING APPROVALS</span>
                  <div className="kpi-icon-wrapper amber" style={{ color: '#D97706' }}>
                    <Clock size={16} />
                  </div>
                </div>
                <div className="kpi-card-body">
                  <div className="kpi-value" style={{ color: '#D97706' }}>
                    {kpiMetrics.pendingApproval}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: '#92400E', marginTop: '2px' }}>
                    Advances, Claims & Settlements
                  </div>
                </div>
              </div>

              <div className="kpi-card" style={{ border: '1px solid #E7ECF3', backgroundColor: '#FFFFFF' }}>
                <div className="kpi-card-header">
                  <span style={{ fontWeight: 700, color: '#64748B' }}>TOTAL SPENT AMOUNT</span>
                  <div className="kpi-icon-wrapper" style={{ color: '#0E7490' }}>
                    <TrendingDown size={16} />
                  </div>
                </div>
                <div className="kpi-card-body">
                  <div className="kpi-value" style={{ color: '#0E7490' }}>
                    {formatInr(kpiMetrics.totalSpent)}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: '2px' }}>
                    Sum of Recorded Daily Expenses
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="fa-kpi-grid">
              <div className="kpi-card" style={{ border: '1px solid #E7ECF3', backgroundColor: '#FFFFFF' }}>
                <div className="kpi-card-header">
                  <span style={{ fontWeight: 700, color: '#64748B' }}>ALLOCATED AMOUNT</span>
                  <div className="kpi-icon-wrapper emerald" style={{ color: '#10B981' }}>
                    <ShieldCheck size={16} />
                  </div>
                </div>
                <div className="kpi-card-body">
                  <div className="kpi-value" style={{ color: '#059669' }}>
                    {formatInr(kpiMetrics.totalAllocated)}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: '2px' }}>
                    Confirmed Advance Disbursements
                  </div>
                </div>
              </div>

              <div className="kpi-card" style={{ border: '1px solid #E7ECF3', backgroundColor: '#FFFFFF' }}>
                <div className="kpi-card-header">
                  <span style={{ fontWeight: 700, color: '#64748B' }}>SPENT AMOUNT</span>
                  <div className="kpi-icon-wrapper" style={{ color: '#0E7490' }}>
                    <TrendingDown size={16} />
                  </div>
                </div>
                <div className="kpi-card-body">
                  <div className="kpi-value" style={{ color: '#0E7490' }}>
                    {formatInr(kpiMetrics.totalSpent)}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: '2px' }}>
                    Sum of Recorded Expenses
                  </div>
                </div>
              </div>

              <div className="kpi-card" style={{ border: '1px solid #E7ECF3', backgroundColor: '#FFFFFF' }}>
                <div className="kpi-card-header">
                  <span style={{ fontWeight: 700, color: '#64748B' }}>BALANCE</span>
                  <div className="kpi-icon-wrapper" style={{ color: kpiMetrics.netBalance < 0 ? '#DC2626' : '#0E7490' }}>
                    <WalletCards size={16} />
                  </div>
                </div>
                <div className="kpi-card-body">
                  <div
                    className="kpi-value"
                    style={{ color: kpiMetrics.netBalance < 0 ? '#DC2626' : '#0E7490' }}
                  >
                    {formatSignedInr(kpiMetrics.netBalance)}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: '2px' }}>
                    {kpiMetrics.netBalance < 0
                      ? 'Reimbursement Due (Company Owes)'
                      : kpiMetrics.netBalance > 0
                      ? 'Unspent Advance Balance'
                      : 'Balanced'}
                  </div>
                </div>
              </div>

              <div
                className="kpi-card"
                onClick={() => {
                  setStatusFilter((prev) => (prev === 'PENDING_REVIEW' ? 'ALL' : 'PENDING_REVIEW'));
                  setCurrentPage(1);
                }}
                style={{
                  cursor: 'pointer',
                  border: statusFilter === 'PENDING_REVIEW' ? '2px solid #F59E0B' : '1px solid #E7ECF3',
                  backgroundColor: statusFilter === 'PENDING_REVIEW' ? '#FFFBEB' : '#FFFFFF',
                }}
              >
                <div className="kpi-card-header">
                  <span style={{ fontWeight: 700, color: '#64748B' }}>PENDING REVIEW</span>
                  <div className="kpi-icon-wrapper amber" style={{ color: '#D97706' }}>
                    <Clock size={16} />
                  </div>
                </div>
                <div className="kpi-card-body">
                  <div className="kpi-value" style={{ color: '#D97706' }}>
                    {kpiMetrics.pendingApproval}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: '#92400E', marginTop: '2px' }}>
                    Awaiting CEO / HR Approval
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Main Field Visits & Claims Register */}
          <div className="petty-cash-section-card">
            <div className="section-card-header" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '12px' }}>
              <div className="fa-filter-bar">
                <h3 className="section-card-title" style={{ margin: 0 }}>
                  <FileText size={20} color="var(--color-primary-blue)" />
                  <span>{viewScope === 'ALL' ? 'Employee-wise Field Visits & Approvals' : 'My Field Visits'}</span>
                </h3>

                <div className="fa-filter-pills">
                  {[
                    { key: 'ALL', label: `All (${monthScopedRows.length})` },
                    {
                      key: 'ACTIVE_VISITS',
                      label: `Active Visits (${monthScopedRows.filter((r) => isActiveVisitStatus(r.status)).length})`,
                    },
                    {
                      key: 'PENDING_REVIEW',
                      label: `Pending Approval (${monthScopedRows.filter((r) => isPendingReviewStatus(r.status)).length})`,
                    },
                    {
                      key: 'PENDING_SETTLEMENT',
                      label: `Pending Settlement (${monthScopedRows.filter((r) => isPendingSettlementStatus(r.status)).length})`,
                    },
                    {
                      key: 'CLOSED',
                      label: `Settled / Closed (${monthScopedRows.filter((r) => isClosedStatus(r.status)).length})`,
                    },
                  ].map((pill) => (
                    <button
                      key={pill.key}
                      type="button"
                      className={`fa-filter-pill ${statusFilter === pill.key ? 'active' : ''}`}
                      onClick={() => {
                        setStatusFilter(pill.key);
                        setCurrentPage(1);
                      }}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="fa-search-controls">
                <div className="fa-search-box">
                  <Search
                    size={16}
                    color="var(--color-text-secondary)"
                    style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}
                  />
                  <input
                    type="text"
                    className="petty-cash-input"
                    style={{ paddingLeft: '36px', height: '38px' }}
                    placeholder="Search employee, trip #, purpose, city..."
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setCurrentPage(1);
                    }}
                  />
                </div>

                <select
                  className="petty-cash-select"
                  style={{ height: '38px' }}
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setCurrentPage(1);
                  }}
                >
                  <option value="ALL">All Statuses</option>
                  <option value="ACTIVE_VISITS">Active Visits</option>
                  <option value="PENDING_ADVANCE_APPROVAL">Pending Advance Approval</option>
                  <option value="PENDING_DISTRIBUTION">Pending Distribution</option>
                  <option value="CLAIM_SUBMITTED">Claim Submitted</option>
                  <option value="PENDING_SETTLEMENT_VERIFICATION">Settlement Verification</option>
                  <option value="PENDING_REIMBURSEMENT">Pending Reimbursement</option>
                  <option value="PENDING_RETURN">Pending Return to Accounts</option>
                  <option value="SETTLED">Settled</option>
                  <option value="COMPLETED_NO_CLAIM">Completed — No Claim</option>
                  <option value="CORRECTION_REQUESTED">Correction Requested</option>
                  <option value="REJECTED">Rejected</option>
                  <option value="CANCELLED">Cancelled</option>
                </select>
              </div>
            </div>

            {loading && rows.length === 0 ? (
              <div style={{ padding: '44px 20px', textAlign: 'center', color: 'var(--color-text-secondary)' }}>
                <Loader2 size={24} className="fa-spin" style={{ margin: '0 auto 10px', display: 'block' }} />
                Loading Finance and Claims records...
              </div>
            ) : (
              <>
                {/* Desktop Table */}
                <div className="petty-cash-table-wrapper fa-desktop-table">
                  <table className="petty-cash-table">
                    <thead>
                      <tr>
                        <th style={{ width: '40px', textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            checked={
                              paginatedRows.length > 0 && paginatedRows.every((r) => selectedTripIds.has(r.id))
                            }
                            onChange={() => {
                              if (paginatedRows.length > 0 && paginatedRows.every((r) => selectedTripIds.has(r.id))) {
                                setSelectedTripIds(new Set());
                              } else {
                                setSelectedTripIds(new Set(paginatedRows.map((r) => r.id)));
                              }
                            }}
                            style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px' }}
                            aria-label="Select all field visits"
                          />
                        </th>
                        <th style={{ width: '42px', textAlign: 'center' }}>#</th>
                        <th style={{ whiteSpace: 'nowrap' }}>Trip #</th>
                        {showEmployeeColumn && <th style={{ minWidth: '175px' }}>Employee</th>}
                        <th style={{ minWidth: '170px' }}>Purpose & Destination</th>
                        <th style={{ whiteSpace: 'nowrap' }}>Trip Dates</th>
                        <th style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>Requested</th>
                        <th style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>Allocated</th>
                        <th style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>Spent</th>
                        <th style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>Balance</th>
                        <th style={{ whiteSpace: 'nowrap' }}>Status</th>
                        <th style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paginatedRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={showEmployeeColumn ? 12 : 11}
                            style={{ textAlign: 'center', padding: '38px 20px', color: 'var(--color-text-secondary)' }}
                          >
                            No field visits or claims found matching your filters.
                          </td>
                        </tr>
                      ) : (
                        paginatedRows.map((row, index) => {
                          const isSelected = selectedTripIds.has(row.id);
                          const serialNo = (currentPage - 1) * pageSize + index + 1;
                          const owner = isOwnerOfRequest(row, currentUser);
                          const reviewPerm = canUserReviewRequest(row, currentUser, isManagement, isCeo);
                          const canAddExp =
                            owner &&
                            (row.advance_required
                              ? row.allocated_amount > 0 &&
                                ['AMOUNT_DISTRIBUTED', 'IN_PROGRESS', 'CORRECTION_REQUESTED'].includes(row.status)
                              : ['ACTIVE_VISIT', 'IN_PROGRESS', 'CORRECTION_REQUESTED'].includes(row.status));

                          return (
                            <tr
                              key={row.id}
                              style={{
                                backgroundColor: isSelected ? '#ECFEFF' : undefined,
                                borderLeft: isSelected ? '4px solid #0E7490' : undefined,
                              }}
                            >
                              <td style={{ textAlign: 'center' }}>
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  onChange={() => {
                                    const next = new Set(selectedTripIds);
                                    if (next.has(row.id)) next.delete(row.id);
                                    else next.add(row.id);
                                    setSelectedTripIds(next);
                                  }}
                                  style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px' }}
                                  aria-label={`Select ${row.trip_code}`}
                                />
                              </td>
                              <td style={{ textAlign: 'center', color: '#0E7490', fontWeight: 700, fontSize: '0.82rem' }}>
                                {serialNo}
                              </td>
                              <td style={{ fontWeight: 700, fontFamily: 'monospace', color: '#0F172A', whiteSpace: 'nowrap' }}>
                                {row.trip_code}
                              </td>
                              {showEmployeeColumn && (
                                <td style={{ minWidth: '175px' }}>
                                  <div style={{ fontWeight: 700, color: '#0F172A' }}>{row.employee_name}</div>
                                  <div style={{ fontSize: '0.74rem', color: 'var(--color-text-secondary)', whiteSpace: 'nowrap' }}>
                                    {row.employee_id} • {row.department_name || 'Operations'}
                                  </div>
                                </td>
                              )}
                              <td style={{ minWidth: '170px' }}>
                                <div style={{ fontWeight: 650, color: '#1E293B' }}>{row.purpose}</div>
                                <div
                                  style={{
                                    fontSize: '0.74rem',
                                    color: 'var(--color-text-secondary)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    marginTop: '2px',
                                  }}
                                >
                                  <MapPin size={12} color="#0E7490" />
                                  <span>{row.destination}</span>
                                </div>
                              </td>
                              <td style={{ whiteSpace: 'nowrap', fontSize: '0.82rem' }}>
                                <div style={{ fontWeight: 600 }}>{formatDateDDMMYYYY(row.start_date)}</div>
                                <div style={{ fontSize: '0.73rem', color: '#64748B' }}>
                                  to {formatDateDDMMYYYY(row.end_date)}
                                </div>
                              </td>
                              <td style={{ textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                                {row.advance_required ? formatInr(row.requested_amount) : 'No Advance'}
                              </td>
                              <td style={{ textAlign: 'right', fontWeight: 700, color: '#0E7490', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                                {formatInr(row.allocated_amount)}
                              </td>
                              <td style={{ textAlign: 'right', fontWeight: 700, color: '#DC2626', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                                {formatInr(row.total_spent)}
                              </td>
                              <td
                                style={{
                                  textAlign: 'right',
                                  fontWeight: 800,
                                  color: row.balance < 0 ? '#DC2626' : '#15803D',
                                  whiteSpace: 'nowrap',
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                {formatSignedInr(row.balance)}
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '3px' }}>
                                  <span className={`status-pill ${getStatusPillClass(row.status)}`}>
                                    {STATUS_LABELS[row.status] || row.status}
                                  </span>
                                  {row.status === 'PENDING_REIMBURSEMENT' && Number(row.outstanding_reimbursement || 0) > 0 && (
                                    <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#B45309' }}>
                                      Due: {formatInr(row.outstanding_reimbursement)}
                                    </span>
                                  )}
                                  {row.status === 'PENDING_RETURN' && Number(row.outstanding_return || 0) > 0 && (
                                    <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#059669' }}>
                                      Return: {formatInr(row.outstanding_return)}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                                <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px' }}>
                                  {reviewPerm.allowed ? (
                                    <button
                                      type="button"
                                      className="btn-primary btn-sm"
                                      disabled={busy}
                                      onClick={() => openDetailModal(row)}
                                    >
                                      Review & Decide
                                    </button>
                                  ) : canAddExp ? (
                                    <button
                                      type="button"
                                      className="btn-primary btn-sm"
                                      disabled={busy}
                                      onClick={() => openDetailModal(row)}
                                    >
                                      <Plus size={13} /> Add Expense
                                    </button>
                                  ) : owner && row.status === 'PENDING_RETURN' && Number(row.outstanding_return || 0) > 0 ? (
                                    <button
                                      type="button"
                                      className="btn-primary btn-sm"
                                      disabled={busy}
                                      onClick={() => openDetailModal(row)}
                                    >
                                      <Send size={13} /> Return Balance
                                    </button>
                                  ) : owner && ['DRAFT', 'CORRECTION_REQUESTED'].includes(row.status) ? (
                                    <button
                                      type="button"
                                      className="btn-primary btn-sm"
                                      disabled={busy}
                                      onClick={() => openEditModal(row)}
                                    >
                                      Edit & Submit
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      className="btn-secondary btn-sm"
                                      disabled={busy}
                                      onClick={() => openDetailModal(row)}
                                    >
                                      <Eye size={13} /> View Details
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

                {/* Mobile Cards View (<= 768px) */}
                <div className="fa-mobile-cards">
                  {paginatedRows.length === 0 ? (
                    <div
                      style={{
                        padding: '28px 16px',
                        textAlign: 'center',
                        color: '#94A3B8',
                        background: '#FFFFFF',
                        borderRadius: '12px',
                        border: '1px solid #E2E8F0',
                      }}
                    >
                      No field visits or claims found.
                    </div>
                  ) : (
                    paginatedRows.map((row) => {
                      const owner = isOwnerOfRequest(row, currentUser);
                      const reviewPerm = canUserReviewRequest(row, currentUser, isManagement, isCeo);
                      const canAddExp =
                        owner &&
                        (row.advance_required
                          ? row.allocated_amount > 0 &&
                            ['AMOUNT_DISTRIBUTED', 'IN_PROGRESS', 'CORRECTION_REQUESTED'].includes(row.status)
                          : ['ACTIVE_VISIT', 'IN_PROGRESS', 'CORRECTION_REQUESTED'].includes(row.status));

                      return (
                        <div key={row.id} className="fa-mobile-card">
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: '0.72rem', fontFamily: 'monospace', fontWeight: 700, color: '#0E7490' }}>
                                {row.trip_code}
                              </div>
                              <div style={{ fontWeight: 800, fontSize: '0.94rem', color: '#0F172A', marginTop: '2px', wordBreak: 'break-word' }}>
                                {row.purpose}
                              </div>
                              {showEmployeeColumn && (
                                <div style={{ fontSize: '0.76rem', color: '#64748B', marginTop: '2px' }}>
                                  {row.employee_name} ({row.employee_id})
                                </div>
                              )}
                            </div>
                            <span className={`status-pill ${getStatusPillClass(row.status)}`}>
                              {STATUS_LABELS[row.status] || row.status}
                            </span>
                          </div>

                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', fontSize: '0.78rem', color: '#475569' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              <MapPin size={13} color="#0E7490" /> {row.destination}
                            </span>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              <CalendarDays size={13} color="#64748B" /> {formatDateDDMMYYYY(row.start_date)} –{' '}
                              {formatDateDDMMYYYY(row.end_date)}
                            </span>
                          </div>

                          <div className="fa-metrics-3">
                            <div className="fa-metric-tile" style={{ padding: '8px' }}>
                              <div style={{ fontSize: '0.66rem', color: '#64748B', fontWeight: 700 }}>Allocated</div>
                              <div style={{ fontSize: '0.84rem', fontWeight: 800, color: '#0E7490' }}>
                                {formatInr(row.allocated_amount)}
                              </div>
                            </div>
                            <div className="fa-metric-tile" style={{ padding: '8px' }}>
                              <div style={{ fontSize: '0.66rem', color: '#64748B', fontWeight: 700 }}>Spent</div>
                              <div style={{ fontSize: '0.84rem', fontWeight: 800, color: '#DC2626' }}>
                                {formatInr(row.total_spent)}
                              </div>
                            </div>
                            <div className="fa-metric-tile" style={{ padding: '8px' }}>
                              <div style={{ fontSize: '0.66rem', color: '#64748B', fontWeight: 700 }}>Balance</div>
                              <div
                                style={{
                                  fontSize: '0.84rem',
                                  fontWeight: 800,
                                  color: row.balance < 0 ? '#DC2626' : '#15803D',
                                }}
                              >
                                {formatSignedInr(row.balance)}
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            className={reviewPerm.allowed || canAddExp ? 'btn-primary' : 'btn-secondary'}
                            style={{ width: '100%' }}
                            onClick={() => openDetailModal(row)}
                          >
                            {reviewPerm.allowed
                              ? 'Review & Decide'
                              : canAddExp
                              ? 'Add Daily Expense / Complete Visit'
                              : owner && row.status === 'PENDING_RETURN'
                              ? `Return Balance (${formatInr(row.outstanding_return || 0)})`
                              : 'View Visit Details'}
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Standardized Pagination Footer ([5, 10]) */}
                <StandardTablePagination
                  currentPage={currentPage}
                  totalEntries={filteredRows.length}
                  pageSize={pageSize}
                  onPageChange={setCurrentPage}
                  onPageSizeChange={(s) => {
                    setPageSize(s);
                    setCurrentPage(1);
                  }}
                  pageSizeOptions={[5, 10]}
                />
              </>
            )}
          </div>
        </>
      )}

      {/* Modal 1: Create / Edit Visit Request */}
      {isRequestModalOpen && (
        <FieldAllowanceRequestModal
          user={currentUser}
          initial={editingDetail}
          busy={busy}
          onClose={() => {
            setIsRequestModalOpen(false);
            setEditingDetail(null);
          }}
          onViewProof={(url, title) => setProofViewer({ isOpen: true, url, title })}
          onSave={async (payload) => {
            setBusy(true);
            try {
              const saved = editingDetail
                ? await fieldAllowanceService.update(editingDetail.id, payload)
                : await fieldAllowanceService.create(payload);
              showToast(
                'success',
                editingDetail
                  ? 'Finance and Claims request updated.'
                  : payload.advanceRequired
                  ? 'Advance request submitted for CEO / HR approval.'
                  : payload.initialExpense
                  ? 'Visit & initial expense claim submitted for CEO / HR approval.'
                  : 'Field visit created and Active immediately — you can now add daily expenses.'
              );
              setIsRequestModalOpen(false);
              setEditingDetail(null);
              await refresh();
              // Only auto-open details when creating a legacy No-Advance visit without an initial expense
              if (!editingDetail && !payload.advanceRequired && !payload.initialExpense && saved?.id) {
                const detail = await fieldAllowanceService.detail(saved.id);
                setSelectedDetail(detail);
              }
            } catch (err) {
              showToast('error', err instanceof Error ? err.message : 'Unable to save request.');
            } finally {
              setBusy(false);
            }
          }}
        />
      )}

      {/* Modal 2: Unified Workflow-Aware Visit & Claims Detail Modal */}
      {selectedDetail && (
        <FieldAllowanceDetailModal
          detail={selectedDetail}
          isManagement={isManagement}
          isCeo={isCeo}
          isAccounts={isAccountsUser}
          busy={busy}
          onClose={() => setSelectedDetail(null)}
          onEdit={() => openEditModal(selectedDetail)}
          onViewProof={(url, title) => setProofViewer({ isOpen: true, url, title })}
          onActionSuccess={async (message) => {
            try {
              setBusy(true);
              const fresh = await fieldAllowanceService.detail(selectedDetail.id);
              setSelectedDetail(fresh);
              await refresh();
              showToast('success', message);
            } catch (err) {
              showToast('error', err instanceof Error ? err.message : 'Unable to refresh visit details.');
            } finally {
              setBusy(false);
            }
          }}
          onActionError={(msg) => showToast('error', msg)}
        />
      )}

      {/* Modal 3: Bill / Receipt Proof Viewer */}
      <ProofViewerModal
        isOpen={proofViewer.isOpen}
        onClose={() => setProofViewer({ isOpen: false, url: '', title: '' })}
        title={proofViewer.title}
        fileUrl={proofViewer.url}
      />

      <StandardFloatingActionBar
        selectedCount={selectedTripIds.size}
        onClearSelection={() => setSelectedTripIds(new Set())}
      />
    </div>
  );
};

// ============================================================================
// CREATE / EDIT VISIT REQUEST MODAL
// ============================================================================
interface FieldAllowanceRequestModalProps {
  user: any;
  initial?: FieldAllowanceDetail | null;
  busy: boolean;
  onClose: () => void;
  onViewProof: (url: string, title: string) => void;
  onSave: (payload: FieldAllowanceRequestPayload) => Promise<void> | void;
}

const PURPOSE_OPTIONS = [
  'Food Expenses',
  'Travel Expenses',
  'Purchase',
  'Inward',
  'Outward',
  'Porter Charges',
  'Other',
] as const;

const FieldAllowanceRequestModal: React.FC<FieldAllowanceRequestModalProps> = ({
  user,
  initial,
  busy,
  onClose,
  onViewProof,
  onSave,
}) => {
  const initialPurpose = (initial?.purpose || '').trim();
  const matchedPreset = PURPOSE_OPTIONS.find(
    (opt) => opt !== 'Other' && opt.toLowerCase() === initialPurpose.toLowerCase()
  );
  const [selectedPurpose, setSelectedPurpose] = useState<string>(
    matchedPreset ? matchedPreset : initialPurpose ? 'Other' : ''
  );
  const [customPurpose, setCustomPurpose] = useState<string>(
    matchedPreset ? '' : initialPurpose
  );
  const [form, setForm] = useState({
    purpose: initial?.purpose || '',
    customerSiteName: initial?.customer_site_name || '',
    destination: initial?.destination || '',
    startDate: initial?.start_date || todayIso(),
    endDate: initial?.end_date || todayIso(),
    travelMode: initial?.travel_mode || '',
    description: initial?.description || '',
    advanceRequired: initial?.advance_required ?? false,
    requestedAmount: initial?.advance_required ? String(initial.requested_amount) : '',
  });
  // Initial Expense Claim state (shown & required when creating a new No-Advance request)
  const [expenseCategory, setExpenseCategory] = useState<FieldAllowanceCategory>('TRAVEL');
  const [expenseAmount, setExpenseAmount] = useState<string>('');
  const [expenseDescription, setExpenseDescription] = useState<string>('');
  const [receiptDataUrl, setReceiptDataUrl] = useState<string>('');
  const [receiptName, setReceiptName] = useState<string>('');
  const [receiptUploading, setReceiptUploading] = useState<boolean>(false);
  const [receiptError, setReceiptError] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [idempotencyKey] = useState<string>(() => generateIdempotencyKey('fa_req', 'new'));
  const submittingRef = useRef<boolean>(false);
  const [validationError, setValidationError] = useState<string>('');

  const isNewNoAdvance = !initial && !form.advanceRequired;
  const updateField = (key: string, value: any) => setForm((prev) => ({ ...prev, [key]: value }));

  const handleReceiptChange = async (file?: File | null) => {
    if (!file) return;
    setReceiptUploading(true);
    setReceiptError('');
    try {
      const loaded = await readReceiptFile(file);
      setReceiptDataUrl(loaded.dataUrl);
      setReceiptName(loaded.name);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to read receipt file.';
      setReceiptError(msg);
      setReceiptDataUrl('');
      setReceiptName('');
    } finally {
      setReceiptUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSubmit = async () => {
    if (busy || submittingRef.current || receiptUploading) return;
    const resolvedPurpose =
      selectedPurpose === 'Other' ? customPurpose.trim() : selectedPurpose.trim();
    if (!resolvedPurpose) {
      setValidationError(
        selectedPurpose === 'Other'
          ? 'Please enter a custom purpose.'
          : 'Please complete Purpose, Destination, Start Date, and End Date.'
      );
      return;
    }
    if (resolvedPurpose.length < 3) {
      setValidationError('Purpose must be at least 3 characters.');
      return;
    }
    if (!form.destination.trim() || !form.startDate || !form.endDate) {
      setValidationError('Please complete Purpose, Destination, Start Date, and End Date.');
      return;
    }
    if (form.endDate < form.startDate) {
      setValidationError('End date cannot be earlier than Start date.');
      return;
    }
    const amount = form.advanceRequired ? Number(form.requestedAmount) : 0;
    if (form.advanceRequired && (isNaN(amount) || amount <= 0)) {
      setValidationError('Enter a valid positive advance amount.');
      return;
    }

    let initialExpense: FieldAllowanceRequestPayload['initialExpense'];
    if (isNewNoAdvance) {
      const claimAmt = Number(expenseAmount);
      if (isNaN(claimAmt) || claimAmt <= 0) {
        setValidationError('Enter a valid Initial Expense Claim amount greater than ₹0.');
        return;
      }
      if (expenseDescription.trim().length < 2) {
        setValidationError('Enter a short description / purpose for the initial expense claim.');
        return;
      }
      if (!receiptDataUrl || receiptError) {
        setValidationError('Bill / receipt proof is mandatory for the initial expense claim.');
        return;
      }
      initialExpense = {
        expenseDate: form.startDate,
        category: expenseCategory,
        amount: claimAmt,
        description: expenseDescription.trim(),
        attachmentPath: receiptDataUrl,
      };
    }

    setValidationError('');
    submittingRef.current = true;
    try {
      await onSave({
        ...form,
        purpose: resolvedPurpose,
        requestedAmount: amount,
        submit: true,
        ...(!initial ? { idempotencyKey } : {}),
        ...(initialExpense ? { initialExpense } : {}),
      });
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <div className="petty-cash-modal-overlay" onClick={onClose}>
      <div className="petty-cash-modal fa-modal-shell compact" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">
            <WalletCards size={20} color="var(--color-primary-blue)" />
            <span>{initial ? `Update Visit — ${initial.trip_code}` : 'New Finance and Claims Visit'}</span>
          </h3>
          <button type="button" className="modal-close-btn" onClick={onClose} title="Close">
            <X size={20} />
          </button>
        </div>

        <div className="modal-body">
          {validationError && (
            <div
              style={{
                background: '#FEE2E2',
                border: '1px solid #FCA5A5',
                color: '#991B1B',
                borderRadius: '10px',
                padding: '10px 14px',
                fontSize: '0.84rem',
                marginBottom: '14px',
              }}
            >
              {validationError}
            </div>
          )}

          {/* Employee Context */}
          <div className="fa-metrics-3" style={{ marginBottom: '14px' }}>
            <div className="fa-metric-tile" style={{ background: '#F8FAFC' }}>
              <div style={{ fontSize: '0.66rem', color: '#64748B', fontWeight: 700 }}>EMPLOYEE</div>
              <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#0F172A' }}>{user.name}</div>
            </div>
            <div className="fa-metric-tile" style={{ background: '#F8FAFC' }}>
              <div style={{ fontSize: '0.66rem', color: '#64748B', fontWeight: 700 }}>EMPLOYEE ID</div>
              <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#0F172A' }}>{user.employeeId || '—'}</div>
            </div>
            <div className="fa-metric-tile" style={{ background: '#F8FAFC' }}>
              <div style={{ fontSize: '0.66rem', color: '#64748B', fontWeight: 700 }}>DEPARTMENT</div>
              <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#0F172A' }}>
                {user.department || 'Operations'}
              </div>
            </div>
          </div>

          <div className="form-group">
            <label>
              Purpose <span className="required">*</span>
            </label>
            <select
              className="petty-cash-select"
              style={{ width: '100%' }}
              value={selectedPurpose}
              onChange={(e) => {
                const next = e.target.value;
                setSelectedPurpose(next);
                if (next !== 'Other') {
                  setCustomPurpose('');
                  updateField('purpose', next);
                } else {
                  updateField('purpose', customPurpose);
                }
              }}
            >
              <option value="">Select Purpose</option>
              {PURPOSE_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
            {selectedPurpose === 'Other' && (
              <input
                type="text"
                className="petty-cash-input"
                style={{ width: '100%', marginTop: '10px' }}
                maxLength={200}
                autoFocus
                value={customPurpose}
                onChange={(e) => {
                  setCustomPurpose(e.target.value);
                  updateField('purpose', e.target.value);
                }}
                placeholder="Type custom purpose"
              />
            )}
          </div>

          <div className="fa-form-grid-2">
            <div className="form-group">
              <label>
                Destination <span className="required">*</span>
              </label>
              <input
                type="text"
                className="petty-cash-input"
                style={{ width: '100%' }}
                value={form.destination}
                onChange={(e) => updateField('destination', e.target.value)}
                placeholder="e.g. Chennai / Trichy"
              />
            </div>
            <div className="form-group">
              <label>Customer / Site Name</label>
              <input
                type="text"
                className="petty-cash-input"
                style={{ width: '100%' }}
                value={form.customerSiteName}
                onChange={(e) => updateField('customerSiteName', e.target.value)}
                placeholder="Optional site name"
              />
            </div>
          </div>

          <div className="fa-form-grid-2">
            <div className="form-group">
              <label>
                Start Date <span className="required">*</span>
              </label>
              <input
                type="date"
                className="petty-cash-input"
                style={{ width: '100%' }}
                value={form.startDate}
                onChange={(e) => updateField('startDate', e.target.value)}
              />
            </div>
            <div className="form-group">
              <label>
                End Date <span className="required">*</span>
              </label>
              <input
                type="date"
                min={form.startDate}
                className="petty-cash-input"
                style={{ width: '100%' }}
                value={form.endDate}
                onChange={(e) => updateField('endDate', e.target.value)}
              />
            </div>
          </div>

          <div className="fa-form-grid-2">
            <div className="form-group">
              <label>Travel Mode</label>
              <select
                className="petty-cash-select"
                style={{ width: '100%' }}
                value={form.travelMode}
                onChange={(e) => updateField('travelMode', e.target.value)}
              >
                <option value="">Select Travel Mode</option>
                <option value="Company Vehicle">Company Vehicle</option>
                <option value="Train">Train</option>
                <option value="Flight">Flight</option>
                <option value="Bus">Bus</option>
                <option value="Taxi">Taxi</option>
                <option value="Own Vehicle">Own Vehicle</option>
                <option value="Other">Other</option>
              </select>
            </div>
            <div className="form-group">
              <label>
                Advance Required? <span className="required">*</span>
              </label>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  className={!form.advanceRequired ? 'btn-primary' : 'btn-secondary'}
                  style={{ flex: 1 }}
                  onClick={() => {
                    updateField('advanceRequired', false);
                    updateField('requestedAmount', '');
                  }}
                >
                  No
                </button>
                <button
                  type="button"
                  className={form.advanceRequired ? 'btn-primary' : 'btn-secondary'}
                  style={{ flex: 1 }}
                  onClick={() => updateField('advanceRequired', true)}
                >
                  Yes
                </button>
              </div>
            </div>
          </div>

          {form.advanceRequired ? (
            <div className="form-group">
              <label>
                Requested Advance Amount (₹) <span className="required">*</span>
              </label>
              <input
                type="number"
                min="1"
                step="0.01"
                className="petty-cash-input"
                style={{ width: '100%', fontSize: '1rem', fontWeight: 700 }}
                value={form.requestedAmount}
                onChange={(e) => updateField('requestedAmount', e.target.value)}
                placeholder="e.g. 6000"
              />
              <div style={{ fontSize: '0.75rem', color: '#64748B', marginTop: '4px' }}>
                Sent to CEO/HR for advance approval, then Accounts distributes the approved amount before daily expenses.
              </div>
            </div>
          ) : isNewNoAdvance ? (
            <div
              style={{
                background: '#F8FAFC',
                border: '1px solid #CBD5E1',
                borderRadius: '12px',
                padding: '12px 14px',
                marginBottom: '12px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  marginBottom: '10px',
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ fontSize: '0.86rem', fontWeight: 800, color: '#0E7490' }}>
                  Initial Expense Claim
                </span>
                <span style={{ fontSize: '0.73rem', color: '#64748B', fontWeight: 600 }}>
                  Saved with visit → goes directly to CEO/HR approval
                </span>
              </div>

              <div className="fa-form-grid-2">
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>
                    Expense Category <span className="required">*</span>
                  </label>
                  <select
                    className="petty-cash-select"
                    style={{ width: '100%' }}
                    value={expenseCategory}
                    onChange={(e) => setExpenseCategory(e.target.value as FieldAllowanceCategory)}
                  >
                    {CATEGORY_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>
                    Claim Amount (₹) <span className="required">*</span>
                  </label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    className="petty-cash-input"
                    style={{ width: '100%', fontWeight: 700 }}
                    value={expenseAmount}
                    onChange={(e) => setExpenseAmount(e.target.value)}
                    placeholder="e.g. 1000"
                  />
                </div>
              </div>

              <div className="form-group" style={{ marginBottom: '10px' }}>
                <label>
                  Description / Purpose <span className="required">*</span>
                </label>
                <input
                  type="text"
                  className="petty-cash-input"
                  style={{ width: '100%' }}
                  maxLength={500}
                  value={expenseDescription}
                  onChange={(e) => setExpenseDescription(e.target.value)}
                  placeholder="e.g. Auto fare, lunch bill, lodge stay receipt"
                />
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>
                  Upload Bill / Receipt Proof <span className="required">*</span>
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*,application/pdf"
                  style={{ display: 'none' }}
                  onChange={(e) => void handleReceiptChange(e.target.files?.[0])}
                />
                {!receiptDataUrl ? (
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={busy || receiptUploading}
                    onClick={() => fileInputRef.current?.click()}
                    style={{ width: '100%', justifyContent: 'center', height: '38px' }}
                  >
                    {receiptUploading ? (
                      <>
                        <Loader2 size={14} className="spin" /> Processing receipt...
                      </>
                    ) : (
                      <>
                        <Upload size={14} /> Upload Bill / Receipt (JPG, PNG, PDF)
                      </>
                    )}
                  </button>
                ) : (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      background: '#FFFFFF',
                      border: '1px solid #CBD5E1',
                      borderRadius: '10px',
                      padding: '8px 10px',
                    }}
                  >
                    {receiptDataUrl.startsWith('data:image/') ? (
                      <img
                        src={receiptDataUrl}
                        alt="Receipt preview"
                        style={{
                          width: '40px',
                          height: '40px',
                          borderRadius: '6px',
                          objectFit: 'cover',
                          border: '1px solid #E2E8F0',
                          flexShrink: 0,
                          cursor: 'pointer',
                        }}
                        onClick={() => onViewProof(receiptDataUrl, receiptName || 'Initial Expense Receipt')}
                      />
                    ) : (
                      <div
                        style={{
                          width: '40px',
                          height: '40px',
                          borderRadius: '6px',
                          background: '#ECFEFF',
                          color: '#0E7490',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                          cursor: 'pointer',
                        }}
                        onClick={() => onViewProof(receiptDataUrl, receiptName || 'Initial Expense Receipt')}
                      >
                        <FileText size={18} />
                      </div>
                    )}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: '0.8rem',
                          fontWeight: 700,
                          color: '#0F172A',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {receiptName || 'Receipt attached'}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#059669', fontWeight: 600 }}>
                        ✓ Proof attached
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        title="Preview receipt"
                        onClick={() => onViewProof(receiptDataUrl, receiptName || 'Initial Expense Receipt')}
                      >
                        <Eye size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        title="Replace receipt"
                        disabled={busy || receiptUploading}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        Replace
                      </button>
                      <button
                        type="button"
                        className="btn-danger btn-sm"
                        title="Remove receipt"
                        disabled={busy || receiptUploading}
                        onClick={() => {
                          setReceiptDataUrl('');
                          setReceiptName('');
                          setReceiptError('');
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                )}
                {receiptError && (
                  <div style={{ fontSize: '0.75rem', color: '#DC2626', marginTop: '4px', fontWeight: 600 }}>
                    {receiptError}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div
              style={{
                background: '#ECFEFF',
                border: '1px solid #A5F3FC',
                color: '#0E7490',
                borderRadius: '10px',
                padding: '10px 12px',
                fontSize: '0.8rem',
                marginBottom: '12px',
              }}
            >
              <strong>No Advance Visit:</strong> Expenses are verified by CEO/HR and reimbursed directly by Accounts.
            </div>
          )}

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label>Remarks</label>
            <textarea
              className="form-textarea"
              rows={2}
              value={form.description}
              onChange={(e) => updateField('description', e.target.value)}
              placeholder="Optional visit notes..."
            />
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void handleSubmit()}
            disabled={busy || receiptUploading}
          >
            <Send size={15} />{' '}
            {busy
              ? 'Submitting...'
              : initial
              ? 'Update Request'
              : form.advanceRequired
              ? 'Submit Advance Request'
              : 'Submit Request'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default FieldAllowanceModule;
