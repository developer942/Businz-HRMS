import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  Loader2,
  MessageSquarePlus,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Timer,
  Trophy,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  callTrackingService,
  type CallAccessMeta,
  type CallLogItem,
  type CallNoteRecord,
  type CallRankingSettings,
  type CallResult,
  type CallRetentionPreview,
  type CallSettingsRecord,
  type CallSummaryAnalytics,
} from '../../services/callTrackingService';
import { DailyReportSettingsPanel } from './DailyReportSettingsPanel';
import { RankingSettingsPanel } from './RankingSettingsPanel';
import { TopCallerRankingPanel } from './TopCallerRankingPanel';
import { CallRecordingPlayer } from './CallRecordingPlayer';
import { CallRecordingSettingsPanel } from './CallRecordingSettingsPanel';
import { ExcludedNumbersPanel } from './ExcludedNumbersPanel';
import './call-tracking.css';

type TabKey = 'overview' | 'employees' | 'ranking' | 'calls' | 'missed' | 'excluded' | 'settings';
type DatePreset = 'today' | '7d' | '30d' | 'month';

const ALL_WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const CALL_RESULT_LABELS: Record<CallResult, string> = {
  interested: 'Interested',
  not_interested: 'Not Interested',
  call_back: 'Call Back',
  wrong_number: 'Wrong Number',
};

function getIstTodayYmd(): string {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
}

function getPresetRange(preset: DatePreset): { from: string; to: string } {
  const nowIstMs = Date.now() + 5.5 * 60 * 60 * 1000;
  const toDate = new Date(nowIstMs);
  const fmt = (d: Date) =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  const to = fmt(toDate);

  if (preset === 'today') return { from: to, to };
  if (preset === '7d') return { from: fmt(new Date(nowIstMs - 6 * 86400000)), to };
  if (preset === 'month') {
    return {
      from: `${toDate.getUTCFullYear()}-${String(toDate.getUTCMonth() + 1).padStart(2, '0')}-01`,
      to,
    };
  }
  return { from: fmt(new Date(nowIstMs - 29 * 86400000)), to };
}

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function formatIstShort(iso?: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = ist.getUTCFullYear();
  let h = ist.getUTCHours();
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${dd}-${mm}-${yyyy} ${String(h).padStart(2, '0')}:${min} ${ampm}`;
}

export const CallTrackingModule: React.FC = () => {
  const initialRange = useMemo(() => getPresetRange('30d'), []);
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [preset, setPreset] = useState<DatePreset | 'custom'>('30d');
  const [dateFrom, setDateFrom] = useState<string>(initialRange.from);
  const [dateTo, setDateTo] = useState<string>(initialRange.to);
  const [selectedEmployee, setSelectedEmployee] = useState<string>('all');

  // Summary state
  const [summary, setSummary] = useState<CallSummaryAnalytics | null>(null);
  const [accessMeta, setAccessMeta] = useState<CallAccessMeta>({
    scope: 'own',
    canManageSettings: false,
    canExport: false,
  });
  const [summaryLoading, setSummaryLoading] = useState<boolean>(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  // Call list filters & pagination
  const [calls, setCalls] = useState<CallLogItem[]>([]);
  const [callsTotal, setCallsTotal] = useState<number>(0);
  const [callsLoading, setCallsLoading] = useState<boolean>(false);
  const [callsError, setCallsError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [callTypeFilter, setCallTypeFilter] = useState<string>('all');
  const [resultFilter, setResultFilter] = useState<string>('all');
  const [minDuration, setMinDuration] = useState<string>('');
  const [maxDuration, setMaxDuration] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);

  // Selected call modal (details + note/follow-up + add as lead)
  const [detailModal, setDetailModal] = useState<{
    call: CallLogItem;
    notes: CallNoteRecord[];
    loading: boolean;
  } | null>(null);
  const [noteText, setNoteText] = useState<string>('');
  const [noteResult, setNoteResult] = useState<string>('');
  const [noteFollowUp, setNoteFollowUp] = useState<string>('');
  const [savingNote, setSavingNote] = useState<boolean>(false);
  const [addingLeadId, setAddingLeadId] = useState<string | null>(null);

  // Settings (CEO only) & dry-run retention preview
  const [settingsForm, setSettingsForm] = useState<CallSettingsRecord | null>(null);
  const [savingSettings, setSavingSettings] = useState<boolean>(false);
  const [retentionPreview, setRetentionPreview] = useState<CallRetentionPreview | null>(null);
  const [rankingSettings, setRankingSettings] = useState<CallRankingSettings | null>(null);

  // Export & feedback banner
  const [exportBusy, setExportBusy] = useState<boolean>(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const showNotice = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    window.setTimeout(() => {
      setNotice((curr) => (curr?.text === text ? null : curr));
    }, 4500);
  }, []);

  const loadSummary = useCallback(async () => {
    if (dateFrom && dateTo && dateFrom > dateTo) {
      setSummaryError('From date cannot be after To date.');
      return;
    }
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const res = await callTrackingService.getSummary({
        dateFrom,
        dateTo,
        employeeId: selectedEmployee,
      });
      setSummary(res.data);
      setSettingsForm(res.data.settings);
      if (res.meta) {
        setAccessMeta(res.meta);
        if (!res.meta.canManageSettings && activeTab === 'settings') {
          setActiveTab('overview');
        }
      }
    } catch (err: any) {
      setSummaryError(err?.message || 'Unable to load Call Tracking summary.');
    } finally {
      setSummaryLoading(false);
    }
  }, [dateFrom, dateTo, selectedEmployee, activeTab]);

  const loadCalls = useCallback(async () => {
    if (dateFrom && dateTo && dateFrom > dateTo) return;
    setCallsLoading(true);
    setCallsError(null);
    try {
      const res = await callTrackingService.listCalls({
        dateFrom,
        dateTo,
        employeeId: selectedEmployee,
        callType: callTypeFilter,
        result: resultFilter,
        minDuration,
        maxDuration,
        search: searchTerm,
        page,
        pageSize,
      });
      setCalls(res.data);
      setCallsTotal(res.meta?.total ?? res.data.length);
    } catch (err: any) {
      setCallsError(err?.message || 'Unable to load call logs.');
    } finally {
      setCallsLoading(false);
    }
  }, [dateFrom, dateTo, selectedEmployee, callTypeFilter, resultFilter, minDuration, maxDuration, searchTerm, page, pageSize]);

  useEffect(() => {
    void loadSummary();
    callTrackingService
      .getRankingSettings()
      .then((res) => setRankingSettings(res.data))
      .catch(() => {});
  }, [loadSummary]);

  useEffect(() => {
    if (activeTab === 'calls') {
      void loadCalls();
    }
  }, [activeTab, loadCalls]);

  useEffect(() => {
    if (activeTab === 'settings' && accessMeta.canManageSettings) {
      callTrackingService
        .getRetentionPreview()
        .then((res) => setRetentionPreview(res.data))
        .catch(() => {});
    }
  }, [activeTab, accessMeta.canManageSettings]);

  const applyPreset = (nextPreset: DatePreset) => {
    const r = getPresetRange(nextPreset);
    setPreset(nextPreset);
    setDateFrom(r.from);
    setDateTo(r.to);
    setPage(1);
  };

  const openCallDetails = async (call: CallLogItem) => {
    setDetailModal({ call, notes: [], loading: true });
    setNoteText('');
    setNoteResult(call.latestResult || '');
    setNoteFollowUp('');
    try {
      const res = await callTrackingService.getCallById(call.id);
      setDetailModal({ call: res.data.call, notes: res.data.notes, loading: false });
    } catch (err: any) {
      showNotice('error', err?.message || 'Failed to load call details.');
      setDetailModal(null);
    }
  };

  const openCallDetailsById = async (callId: string) => {
    try {
      const res = await callTrackingService.getCallById(callId);
      setDetailModal({ call: res.data.call, notes: res.data.notes, loading: false });
      setNoteText('');
      setNoteResult(res.data.call.latestResult || '');
      setNoteFollowUp('');
    } catch (err: any) {
      showNotice('error', err?.message || 'Failed to load call details.');
    }
  };

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailModal) return;
    if (!noteText.trim() && !noteResult && !noteFollowUp) {
      showNotice('error', 'Enter a note, pick a result, or choose a follow-up date.');
      return;
    }
    setSavingNote(true);
    try {
      const res = await callTrackingService.addCallNote(detailModal.call.id, {
        note: noteText.trim(),
        callResult: (noteResult || null) as CallResult | null,
        followUpDate: noteFollowUp || null,
      });
      setDetailModal((prev) =>
        prev
          ? {
              ...prev,
              notes: [res.data.note, ...prev.notes],
              call: {
                ...prev.call,
                latestNote: res.data.note.note || prev.call.latestNote,
                latestResult: res.data.note.callResult || prev.call.latestResult,
                latestFollowUpDate: res.data.note.followUpDate || prev.call.latestFollowUpDate,
              },
            }
          : null
      );
      setNoteText('');
      setNoteFollowUp('');
      showNotice(
        'success',
        res.data.reminderCreated
          ? 'Note saved and follow-up reminder created in Tasks & Notifications.'
          : 'Call note saved.'
      );
      if (activeTab === 'calls') void loadCalls();
    } catch (err: any) {
      showNotice('error', err?.message || 'Failed to save call note.');
    } finally {
      setSavingNote(false);
    }
  };

  const handleAddAsLead = async (callId: string, contactName?: string | null) => {
    setAddingLeadId(callId);
    try {
      const res = await callTrackingService.addCallAsLead(callId, {
        name: contactName || undefined,
        category: 'Customers',
      });
      showNotice(
        'success',
        res.data.created
          ? `Lead "${res.data.lead.name}" added to WhatsApp CRM and linked to ${res.data.linkedCallsCount} call(s).`
          : `Matched existing CRM lead "${res.data.lead.name}" and linked ${res.data.linkedCallsCount} call(s).`
      );
      if (detailModal && detailModal.call.id === callId) {
        setDetailModal({
          ...detailModal,
          call: { ...detailModal.call, leadId: res.data.lead.id, leadName: res.data.lead.name },
        });
      }
      void loadSummary();
      if (activeTab === 'calls') void loadCalls();
    } catch (err: any) {
      showNotice('error', err?.message || 'Could not add number as lead.');
    } finally {
      setAddingLeadId(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settingsForm) return;
    setSavingSettings(true);
    try {
      const res = await callTrackingService.updateSettings({
        workingHoursStart: settingsForm.workingHoursStart,
        workingHoursEnd: settingsForm.workingHoursEnd,
        workingDays: settingsForm.workingDays,
        dailyCallTarget: Number(settingsForm.dailyCallTarget),
        retentionDays: Number(settingsForm.retentionDays),
      });
      setSettingsForm(res.data);
      showNotice('success', 'Call Tracking settings saved.');
      void loadSummary();
      callTrackingService
        .getRetentionPreview()
        .then((p) => setRetentionPreview(p.data))
        .catch(() => {});
    } catch (err: any) {
      showNotice('error', err?.message || 'Could not update settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleExport = async (format: 'xlsx' | 'pdf') => {
    setExportBusy(true);
    try {
      const reportType =
        activeTab === 'employees'
          ? 'employee_wise'
          : activeTab === 'missed'
            ? 'missed_calls'
            : 'daily_call';
      await callTrackingService.exportReport(reportType, format, {
        dateFrom,
        dateTo,
        employeeId: selectedEmployee,
      });
      showNotice('success', `Downloaded ${format.toUpperCase()} report (export logged for audit).`);
    } catch (err: any) {
      showNotice('error', err?.message || 'Export failed.');
    } finally {
      setExportBusy(false);
    }
  };

  const scopeLabel =
    accessMeta.scope === 'all'
      ? 'Company-wide View'
      : accessMeta.scope === 'team'
        ? 'My Team View'
        : 'My Calls Only';

  const kpis = summary?.kpis;
  const maxDayCalls = Math.max(1, ...(summary?.callsPerDay || []).map((d) => d.total));
  const maxHourCalls = Math.max(1, ...(summary?.callsPerHour || []).map((h) => h.total));
  const maxEmpCalls = Math.max(1, ...(summary?.employeeComparison || []).map((e) => e.totalCalls));
  const totalPages = Math.max(1, Math.ceil(callsTotal / pageSize));
  const startEntry = callsTotal === 0 ? 0 : (page - 1) * pageSize + 1;
  const endEntry = Math.min(callsTotal, page * pageSize);

  return (
    <div className="ct-page" data-testid="call-tracking-module">
      {/* Header */}
      <div className="ct-header">
        <div>
          <div className="ct-title-row">
            <h1 className="ct-title">Call Tracking</h1>
            <span className="ct-scope-badge" data-testid="ct-scope-badge">
              <Shield size={13} /> {scopeLabel}
            </span>
          </div>
          <p className="ct-subtitle">
            SIM call analytics, employee targets, missed callbacks, and WhatsApp CRM lead links (IST).
          </p>
        </div>

        <div className="ct-actions-bar">
          <button
            type="button"
            className="ct-btn"
            onClick={() => {
              void loadSummary();
              if (activeTab === 'calls') void loadCalls();
            }}
            disabled={summaryLoading}
          >
            <RefreshCw size={15} className={summaryLoading ? 'animate-spin' : ''} />
            Refresh
          </button>

          {accessMeta.canExport && (
            <>
              <button
                type="button"
                className="ct-btn"
                onClick={() => handleExport('xlsx')}
                disabled={exportBusy || summaryLoading}
              >
                <FileSpreadsheet size={15} color="#0E7490" />
                Excel
              </button>
              <button
                type="button"
                className="ct-btn ct-btn-primary"
                onClick={() => handleExport('pdf')}
                disabled={exportBusy || summaryLoading}
              >
                <FileText size={15} />
                PDF
              </button>
            </>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {notice && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 12,
            fontSize: '0.86rem',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: notice.type === 'success' ? '#DCFCE7' : '#FEE2E2',
            color: notice.type === 'success' ? '#166534' : '#991B1B',
            border: `1px solid ${notice.type === 'success' ? '#86EFAC' : '#FECACA'}`,
          }}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit' }}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Global Period & Employee Filter Bar */}
      <div className="ct-filter-bar">
        <div className="ct-preset-group">
          {(
            [
              { id: 'today', label: 'Today' },
              { id: '7d', label: 'Last 7 Days' },
              { id: '30d', label: 'Last 30 Days' },
              { id: 'month', label: 'This Month' },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              className={`ct-preset-btn ${preset === p.id ? 'active' : ''}`}
              onClick={() => applyPreset(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="ct-date-inputs">
          <input
            type="date"
            className="ct-input"
            aria-label="From date"
            value={dateFrom}
            max={dateTo || getIstTodayYmd()}
            onChange={(e) => {
              setPreset('custom');
              setDateFrom(e.target.value);
              setPage(1);
            }}
          />
          <span style={{ color: '#64748B', fontSize: '0.82rem' }}>to</span>
          <input
            type="date"
            className="ct-input"
            aria-label="To date"
            value={dateTo}
            min={dateFrom}
            onChange={(e) => {
              setPreset('custom');
              setDateTo(e.target.value);
              setPage(1);
            }}
          />
          {accessMeta.scope !== 'own' && (summary?.employeeComparison?.length || 0) > 0 && (
            <select
              className="ct-select"
              aria-label="Filter by employee"
              value={selectedEmployee}
              onChange={(e) => {
                setSelectedEmployee(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">
                {accessMeta.scope === 'team' ? 'All Team Members' : 'All Employees'}
              </option>
              {summary?.employeeComparison.map((emp) => (
                <option key={emp.employeeId} value={emp.employeeId}>
                  {emp.employeeName} {emp.employeeCode ? `(${emp.employeeCode})` : ''}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* 24-Hour Stale Phone Warning */}
      {!summaryLoading && !summaryError && summary && summary.staleDevices.length > 0 && (
        <div className="ct-warning-banner" data-testid="ct-stale-warning">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>
                {summary.staleDevices.length} phone{summary.staleDevices.length > 1 ? 's have' : ' has'} not synced for over 24 hours:
              </strong>{' '}
              {summary.staleDevices
                .slice(0, 5)
                .map((d) => `${d.employeeName} (${d.hoursSinceSync !== null ? `${d.hoursSinceSync}h ago` : 'never synced'})`)
                .join(', ')}
              {summary.staleDevices.length > 5 ? ` +${summary.staleDevices.length - 5} more` : ''}.
            </div>
          </div>
        </div>
      )}

      {/* Loading / Error State */}
      {summaryLoading && !summary ? (
        <div className="ct-state-box" data-testid="ct-loading-state">
          <Loader2 size={28} color="#0E7490" className="animate-spin" />
          <p className="ct-state-title">Loading Call Tracking dashboard...</p>
          <p className="ct-state-desc">Fetching synced SIM call logs, KPIs, and team sync health.</p>
        </div>
      ) : summaryError ? (
        <div className="ct-state-box" data-testid="ct-error-state">
          <AlertTriangle size={28} color="#DC2626" />
          <p className="ct-state-title">Unable to load Call Tracking</p>
          <p className="ct-state-desc">{summaryError}</p>
          <button type="button" className="ct-btn ct-btn-primary" onClick={() => void loadSummary()}>
            <RefreshCw size={15} /> Retry
          </button>
        </div>
      ) : (
        <>
          {/* 8 KPI Cards */}
          <div className="ct-kpi-grid" data-testid="ct-kpi-grid">
            <div className="ct-kpi-card">
              <div className="ct-kpi-top">
                <span className="ct-kpi-label">Total Calls</span>
                <span className="ct-kpi-icon" style={{ background: '#ECFEFF', color: '#0E7490' }}>
                  <Phone size={17} />
                </span>
              </div>
              <div className="ct-kpi-value">{kpis?.totalCalls ?? 0}</div>
            </div>

            <div className="ct-kpi-card">
              <div className="ct-kpi-top">
                <span className="ct-kpi-label">Incoming</span>
                <span className="ct-kpi-icon" style={{ background: '#DCFCE7', color: '#15803D' }}>
                  <PhoneIncoming size={17} />
                </span>
              </div>
              <div className="ct-kpi-value">{kpis?.incomingCalls ?? 0}</div>
            </div>

            <div className="ct-kpi-card">
              <div className="ct-kpi-top">
                <span className="ct-kpi-label">Outgoing</span>
                <span className="ct-kpi-icon" style={{ background: '#E0F2FE', color: '#0369A1' }}>
                  <PhoneOutgoing size={17} />
                </span>
              </div>
              <div className="ct-kpi-value">{kpis?.outgoingCalls ?? 0}</div>
            </div>

            <div className="ct-kpi-card">
              <div className="ct-kpi-top">
                <span className="ct-kpi-label">Missed</span>
                <span className="ct-kpi-icon" style={{ background: '#FEE2E2', color: '#DC2626' }}>
                  <PhoneMissed size={17} />
                </span>
              </div>
              <div className="ct-kpi-value">{kpis?.missedCalls ?? 0}</div>
            </div>

            <div className="ct-kpi-card">
              <div className="ct-kpi-top">
                <span className="ct-kpi-label">Connected Calls</span>
                <span className="ct-kpi-icon" style={{ background: '#DCFCE7', color: '#0E7490' }}>
                  <PhoneCall size={17} />
                </span>
              </div>
              <div className="ct-kpi-value">{kpis?.connectedCalls ?? 0}</div>
            </div>

            <div className="ct-kpi-card">
              <div className="ct-kpi-top">
                <span className="ct-kpi-label">Total Talk Time</span>
                <span className="ct-kpi-icon" style={{ background: '#F3E8FF', color: '#7C3AED' }}>
                  <Clock size={17} />
                </span>
              </div>
              <div className="ct-kpi-value">{formatDuration(kpis?.totalTalkTimeSeconds ?? 0)}</div>
            </div>

            <div className="ct-kpi-card">
              <div className="ct-kpi-top">
                <span className="ct-kpi-label">Average Duration</span>
                <span className="ct-kpi-icon" style={{ background: '#FEF3C7', color: '#D97706' }}>
                  <Timer size={17} />
                </span>
              </div>
              <div className="ct-kpi-value">{formatDuration(kpis?.avgDurationSeconds ?? 0)}</div>
            </div>

            <div className="ct-kpi-card">
              <div className="ct-kpi-top">
                <span className="ct-kpi-label">Unique Numbers</span>
                <span className="ct-kpi-icon" style={{ background: '#ECFEFF', color: '#0891B2' }}>
                  <Users size={17} />
                </span>
              </div>
              <div className="ct-kpi-value">{kpis?.uniqueNumbersCalled ?? 0}</div>
            </div>
          </div>

          {/* Section Tabs */}
          <div className="ct-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'overview'}
              className={`ct-tab ${activeTab === 'overview' ? 'active' : ''}`}
              onClick={() => setActiveTab('overview')}
            >
              <BarChart3 size={16} /> Overview & Charts
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'employees'}
              className={`ct-tab ${activeTab === 'employees' ? 'active' : ''}`}
              onClick={() => setActiveTab('employees')}
            >
              <Users size={16} /> Employee Table
            </button>
            {(rankingSettings?.enabled || accessMeta.canManageSettings) && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'ranking'}
                className={`ct-tab ${activeTab === 'ranking' ? 'active' : ''}`}
                onClick={() => setActiveTab('ranking')}
                data-testid="ct-ranking-tab"
              >
                <Trophy size={16} /> Top Callers
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'calls'}
              className={`ct-tab ${activeTab === 'calls' ? 'active' : ''}`}
              onClick={() => setActiveTab('calls')}
            >
              <Phone size={16} /> Call List
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'missed'}
              className={`ct-tab ${activeTab === 'missed' ? 'active' : ''}`}
              onClick={() => setActiveTab('missed')}
            >
              <PhoneMissed size={16} /> Missed, Not Called Back
              {(summary?.missedNotCalledBack.length || 0) > 0 && (
                <span className="ct-tab-badge">{summary?.missedNotCalledBack.length}</span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'excluded'}
              className={`ct-tab ${activeTab === 'excluded' ? 'active' : ''}`}
              onClick={() => setActiveTab('excluded')}
              data-testid="ct-excluded-tab"
            >
              <Shield size={16} /> Excluded Numbers
            </button>
            {accessMeta.canManageSettings && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'settings'}
                className={`ct-tab ${activeTab === 'settings' ? 'active' : ''}`}
                onClick={() => setActiveTab('settings')}
                data-testid="ct-settings-tab"
              >
                <Settings size={16} /> Settings
              </button>
            )}
          </div>

          {/* TAB 1: OVERVIEW & CHARTS */}
          {activeTab === 'overview' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="ct-charts-grid">
                {/* Chart 1: Calls Per Day */}
                <div className="ct-card">
                  <div className="ct-card-header">
                    <div>
                      <h3 className="ct-card-title">Calls per Day</h3>
                      <p className="ct-card-subtitle">Daily synced call volume in IST</p>
                    </div>
                  </div>
                  {(summary?.callsPerDay.length || 0) === 0 ? (
                    <div className="ct-state-box" style={{ border: 'none', padding: '24px 10px' }}>
                      <p className="ct-state-desc">No calls recorded in the selected date range.</p>
                    </div>
                  ) : (
                    <div className="ct-bar-chart" data-testid="ct-chart-per-day">
                      {summary?.callsPerDay.map((d) => {
                        const pct = d.total > 0 ? Math.max(8, Math.round((d.total / maxDayCalls) * 100)) : 0;
                        return (
                          <div
                            key={d.date}
                            className="ct-bar-col"
                            title={`${d.label}: ${d.total} total (${d.incoming} in, ${d.outgoing} out, ${d.missed} missed)`}
                          >
                            <span className="ct-bar-count">{d.total > 0 ? d.total : ''}</span>
                            <div className="ct-bar-track">
                              {d.total > 0 && (
                                <div
                                  className="ct-bar-fill"
                                  style={{ height: `${pct}%`, background: '#0E7490' }}
                                />
                              )}
                            </div>
                            <span className="ct-bar-label">{d.label.slice(0, 5)}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Chart 2: Calls Per Hour (IST) */}
                <div className="ct-card">
                  <div className="ct-card-header">
                    <div>
                      <h3 className="ct-card-title">Calls per Hour (IST)</h3>
                      <p className="ct-card-subtitle">Peak calling hours from 00:00 to 23:00</p>
                    </div>
                  </div>
                  {(summary?.kpis.totalCalls || 0) === 0 ? (
                    <div className="ct-state-box" style={{ border: 'none', padding: '24px 10px' }}>
                      <p className="ct-state-desc">No hourly call activity for this period.</p>
                    </div>
                  ) : (
                    <div className="ct-bar-chart" data-testid="ct-chart-per-hour">
                      {summary?.callsPerHour
                        .filter((h) => h.hour >= 7 && h.hour <= 22 || h.total > 0)
                        .map((h) => {
                          const pct = h.total > 0 ? Math.max(8, Math.round((h.total / maxHourCalls) * 100)) : 0;
                          return (
                            <div
                              key={h.hour}
                              className="ct-bar-col"
                              title={`${h.label} IST: ${h.total} calls (${h.incoming} in, ${h.outgoing} out, ${h.missed} missed)`}
                            >
                              <span className="ct-bar-count">{h.total > 0 ? h.total : ''}</span>
                              <div className="ct-bar-track">
                                {h.total > 0 && (
                                  <div
                                    className="ct-bar-fill"
                                    style={{ height: `${pct}%`, background: '#0891B2' }}
                                  />
                                )}
                              </div>
                              <span className="ct-bar-label">{String(h.hour).padStart(2, '0')}h</span>
                            </div>
                          );
                        })}
                    </div>
                  )}
                </div>
              </div>

              {/* Tracking OFF Periods Alert Table */}
              {(summary?.trackingOffPeriods?.length || 0) > 0 && (
                <div className="ct-card" data-testid="ct-tracking-off-periods">
                  <div className="ct-card-header">
                    <div>
                      <h3 className="ct-card-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: '#9A3412' }}>
                        <AlertTriangle size={16} color="#EA580C" />
                        Tracking OFF Periods ({summary?.trackingOffPeriods?.length})
                      </h3>
                      <p className="ct-card-subtitle">
                        Managers are notified when Call Tracking is stopped or restarted. Calls made during OFF periods are never collected or shown.
                      </p>
                    </div>
                  </div>
                  <div className="ct-table-wrap">
                    <table className="ct-table">
                      <thead>
                        <tr>
                          <th>Employee</th>
                          <th>Turned OFF (IST)</th>
                          <th>Restarted (IST)</th>
                          <th>Duration OFF</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summary?.trackingOffPeriods?.map((off) => (
                          <tr key={off.id}>
                            <td>
                              <div style={{ fontWeight: 600 }}>{off.employeeName}</div>
                              <div style={{ fontSize: '0.74rem', color: '#64748B' }}>
                                {off.employeeCode || '—'} · {off.department}
                              </div>
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>{off.stoppedAtIst}</td>
                            <td style={{ whiteSpace: 'nowrap' }}>{off.restartedAtIst || 'Still OFF'}</td>
                            <td style={{ fontWeight: 600 }}>{off.durationFormatted}</td>
                            <td>
                              {off.isCurrentlyOff ? (
                                <span className="ct-pill ct-pill-missed">Tracking OFF</span>
                              ) : (
                                <span className="ct-pill ct-pill-ok">Restarted</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Chart 3: Employee Comparison */}
              <div className="ct-card">
                <div className="ct-card-header">
                  <div>
                    <h3 className="ct-card-title">Employee Comparison</h3>
                    <p className="ct-card-subtitle">Total calls vs connected calls and talk time</p>
                  </div>
                </div>
                {(summary?.employeeComparison.length || 0) === 0 ? (
                  <div className="ct-state-box" style={{ border: 'none', padding: '24px 10px' }}>
                    <p className="ct-state-desc">No employee call records found for this period.</p>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="ct-chart-employee-comparison">
                    {summary?.employeeComparison.slice(0, 12).map((emp) => {
                      const totalPct = Math.max(4, Math.round((emp.totalCalls / maxEmpCalls) * 100));
                      const connPct = Math.round((emp.connectedCalls / maxEmpCalls) * 100);
                      return (
                        <div key={emp.employeeId} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem', gap: 8, flexWrap: 'wrap' }}>
                            <strong style={{ color: '#1E293B' }}>
                              {emp.employeeName} <span style={{ fontWeight: 500, color: '#64748B' }}>({emp.department})</span>
                            </strong>
                            <span style={{ color: '#475569' }}>
                              <strong>{emp.totalCalls}</strong> calls · {emp.connectedCalls} connected · {formatDuration(emp.talkTimeSeconds)}
                            </span>
                          </div>
                          <div style={{ height: 10, borderRadius: 9999, background: '#F1F5F9', overflow: 'hidden', position: 'relative' }}>
                            <div
                              style={{
                                position: 'absolute',
                                left: 0,
                                top: 0,
                                bottom: 0,
                                width: `${totalPct}%`,
                                background: '#BAE6FD',
                                borderRadius: 9999,
                              }}
                            />
                            <div
                              style={{
                                position: 'absolute',
                                left: 0,
                                top: 0,
                                bottom: 0,
                                width: `${connPct}%`,
                                background: '#0E7490',
                                borderRadius: 9999,
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: EMPLOYEE PERFORMANCE TABLE */}
          {activeTab === 'employees' && (
            <div className="ct-card" data-testid="ct-employees-table">
              <div className="ct-card-header">
                <div>
                  <h3 className="ct-card-title">Employee Call Summary</h3>
                  <p className="ct-card-subtitle">
                    Daily target: {summary?.settings.dailyCallTarget ?? 30} calls/day · Sync warnings highlight phones idle 24h+
                  </p>
                </div>
              </div>

              {(summary?.employeeComparison.length || 0) === 0 ? (
                <div className="ct-state-box" style={{ border: 'none' }}>
                  <Users size={26} color="#94A3B8" />
                  <p className="ct-state-title">No employee call data yet</p>
                  <p className="ct-state-desc">Once employees accept consent and sync calls from the BUSINZ HRMS mobile app, their summary appears here.</p>
                </div>
              ) : (
                <div className="ct-table-wrap">
                  <table className="ct-table">
                    <thead>
                      <tr>
                        <th>Employee</th>
                        <th>Total Calls</th>
                        <th>Connected</th>
                        <th>Missed</th>
                        <th>Talk Time</th>
                        <th>Target vs Actual</th>
                        <th>Last Sync (IST)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary?.employeeComparison.map((emp) => (
                        <tr key={emp.employeeId}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{emp.employeeName}</div>
                            <div style={{ fontSize: '0.75rem', color: '#64748B' }}>
                              {emp.employeeCode || '—'} · {emp.department}
                            </div>
                          </td>
                          <td><strong>{emp.totalCalls}</strong></td>
                          <td style={{ color: '#15803D', fontWeight: 600 }}>{emp.connectedCalls}</td>
                          <td style={{ color: emp.missedCalls > 0 ? '#DC2626' : '#64748B', fontWeight: 600 }}>
                            {emp.missedCalls}
                          </td>
                          <td>{formatDuration(emp.talkTimeSeconds)}</td>
                          <td style={{ minWidth: 150 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', marginBottom: 4 }}>
                              <span>{emp.totalCalls} / {emp.periodTarget}</span>
                              <strong>{emp.targetAchievementPct}%</strong>
                            </div>
                            <div style={{ height: 6, borderRadius: 9999, background: '#E2E8F0', overflow: 'hidden' }}>
                              <div
                                style={{
                                  height: '100%',
                                  width: `${Math.min(100, emp.targetAchievementPct)}%`,
                                  background: emp.targetAchievementPct >= 100 ? '#22C55E' : '#0E7490',
                                }}
                              />
                            </div>
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              <span>{formatIstShort(emp.lastSyncAt)}</span>
                              {emp.syncStale24h ? (
                                <span className="ct-pill ct-pill-stale">
                                  <AlertTriangle size={12} /> Not synced 24h+
                                </span>
                              ) : (
                                <span className="ct-pill ct-pill-ok">Synced</span>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 2B: TOP CALLER RANKING (PART C) */}
          {activeTab === 'ranking' && (
            <TopCallerRankingPanel
              canManageSettings={accessMeta.canManageSettings}
              onOpenSettings={() => setActiveTab('settings')}
            />
          )}

          {/* TAB 3: CALL LIST WITH FILTERS & PAGINATION */}
          {activeTab === 'calls' && (
            <div className="ct-card" data-testid="ct-call-list">
              <div className="ct-card-header" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                  <div>
                    <h3 className="ct-card-title">Call Log List</h3>
                    <p className="ct-card-subtitle">Search by number or contact, filter by call type, duration, and result.</p>
                  </div>
                  <button
                    type="button"
                    className="ct-btn ct-btn-sm"
                    onClick={() => {
                      setSearchTerm('');
                      setCallTypeFilter('all');
                      setResultFilter('all');
                      setMinDuration('');
                      setMaxDuration('');
                      setPage(1);
                    }}
                  >
                    <Filter size={13} /> Clear Filters
                  </button>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6, alignItems: 'center' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      flex: '1 1 220px',
                      height: 38,
                      padding: '0 11px',
                      borderRadius: 10,
                      border: '1px solid #E2E8F0',
                      background: '#FFFFFF',
                      boxSizing: 'border-box',
                    }}
                  >
                    <Search size={15} color="#94A3B8" style={{ flexShrink: 0 }} />
                    <input
                      type="text"
                      style={{
                        border: 'none',
                        outline: 'none',
                        width: '100%',
                        fontSize: '0.85rem',
                        color: '#1E293B',
                        background: 'transparent',
                      }}
                      placeholder="Search number, contact, lead, employee..."
                      value={searchTerm}
                      onChange={(e) => {
                        setSearchTerm(e.target.value);
                        setPage(1);
                      }}
                    />
                  </div>

                  <select
                    className="ct-select"
                    aria-label="Filter by call type"
                    value={callTypeFilter}
                    onChange={(e) => {
                      setCallTypeFilter(e.target.value);
                      setPage(1);
                    }}
                  >
                    <option value="all">All Call Types</option>
                    <option value="incoming">Incoming</option>
                    <option value="outgoing">Outgoing</option>
                    <option value="missed">Missed</option>
                    <option value="rejected">Rejected</option>
                  </select>

                  <select
                    className="ct-select"
                    aria-label="Filter by call result"
                    value={resultFilter}
                    onChange={(e) => {
                      setResultFilter(e.target.value);
                      setPage(1);
                    }}
                  >
                    <option value="all">All Results</option>
                    <option value="interested">Interested</option>
                    <option value="not_interested">Not Interested</option>
                    <option value="call_back">Call Back</option>
                    <option value="wrong_number">Wrong Number</option>
                  </select>

                  <input
                    type="number"
                    min={0}
                    className="ct-input"
                    style={{ width: 112 }}
                    placeholder="Min sec"
                    value={minDuration}
                    onChange={(e) => {
                      setMinDuration(e.target.value);
                      setPage(1);
                    }}
                  />
                  <input
                    type="number"
                    min={0}
                    className="ct-input"
                    style={{ width: 112 }}
                    placeholder="Max sec"
                    value={maxDuration}
                    onChange={(e) => {
                      setMaxDuration(e.target.value);
                      setPage(1);
                    }}
                  />
                </div>
              </div>

              {callsLoading ? (
                <div className="ct-state-box" style={{ border: 'none' }}>
                  <Loader2 size={24} color="#0E7490" className="animate-spin" />
                  <p className="ct-state-desc">Loading call records...</p>
                </div>
              ) : callsError ? (
                <div className="ct-state-box" style={{ border: 'none' }}>
                  <AlertTriangle size={24} color="#DC2626" />
                  <p className="ct-state-desc">{callsError}</p>
                  <button type="button" className="ct-btn ct-btn-primary ct-btn-sm" onClick={() => void loadCalls()}>
                    Retry
                  </button>
                </div>
              ) : calls.length === 0 ? (
                <div className="ct-state-box" style={{ border: 'none' }}>
                  <Phone size={26} color="#94A3B8" />
                  <p className="ct-state-title">No matching calls found</p>
                  <p className="ct-state-desc">Try widening your date range or clearing active filters.</p>
                </div>
              ) : (
                <>
                  <div className="ct-table-wrap">
                    <table className="ct-table">
                      <thead>
                        <tr>
                          <th>Date & Time (IST)</th>
                          <th>Employee</th>
                          <th>Phone / Contact</th>
                          <th>Type</th>
                          <th>Duration</th>
                          <th>SIM</th>
                          <th>Recording</th>
                          <th>CRM Lead</th>
                          <th>Result / Note</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {calls.map((c) => (
                          <tr key={c.id}>
                            <td style={{ whiteSpace: 'nowrap', fontSize: '0.82rem' }}>{c.startedAtIst}</td>
                            <td>
                              <div style={{ fontWeight: 600 }}>{c.employeeName}</div>
                              <div style={{ fontSize: '0.74rem', color: '#64748B' }}>{c.employeeCode || '—'}</div>
                            </td>
                            <td>
                              <div style={{ fontWeight: 600 }}>{c.phoneNumber}</div>
                              {c.contactName && (
                                <div style={{ fontSize: '0.75rem', color: '#64748B' }}>{c.contactName}</div>
                              )}
                            </td>
                            <td>
                              <span className={`ct-pill ct-pill-${c.callType}`}>
                                {c.callType.charAt(0).toUpperCase() + c.callType.slice(1)}
                              </span>
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>{formatDuration(c.durationSeconds)}</td>
                            <td style={{ whiteSpace: 'nowrap', fontSize: '0.8rem', color: '#475569' }}>{c.simSlot}</td>
                            <td style={{ minWidth: 130 }}>
                              <CallRecordingPlayer
                                callLogId={c.id}
                                hasRecording={c.hasRecording}
                                recording={c.recording}
                                compact
                              />
                            </td>
                            <td>
                              {c.leadId ? (
                                <span className="ct-pill ct-pill-ok">{c.leadName || 'Linked Lead'}</span>
                              ) : (
                                <button
                                  type="button"
                                  className="ct-btn ct-btn-sm"
                                  disabled={addingLeadId === c.id}
                                  onClick={() => void handleAddAsLead(c.id, c.contactName)}
                                >
                                  <UserPlus size={13} color="#0E7490" />
                                  {addingLeadId === c.id ? 'Adding...' : 'Add as Lead'}
                                </button>
                              )}
                            </td>
                            <td style={{ maxWidth: 190 }}>
                              {c.latestResult && (
                                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#0E7490' }}>
                                  {CALL_RESULT_LABELS[c.latestResult]}
                                </div>
                              )}
                              <div
                                style={{
                                  fontSize: '0.78rem',
                                  color: '#64748B',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                                title={c.latestNote || ''}
                              >
                                {c.latestNote || '—'}
                              </div>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="ct-btn ct-btn-sm"
                                onClick={() => void openCallDetails(c)}
                              >
                                <MessageSquarePlus size={13} color="#0E7490" /> Note
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Standardized Pagination Footer */}
                  <div className="ct-pagination">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <span>Rows per page:</span>
                      <select
                        className="ct-select"
                        style={{ height: 32 }}
                        value={pageSize}
                        onChange={(e) => {
                          setPageSize(Number(e.target.value));
                          setPage(1);
                        }}
                      >
                        <option value={5}>5</option>
                        <option value={10}>10</option>
                      </select>
                      <span>
                        Showing <strong>{startEntry}</strong> to <strong>{endEntry}</strong> of{' '}
                        <strong>{callsTotal}</strong> entries
                      </span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <button
                        type="button"
                        className="ct-btn ct-btn-sm"
                        disabled={page <= 1}
                        onClick={() => setPage(1)}
                      >
                        «
                      </button>
                      <button
                        type="button"
                        className="ct-btn ct-btn-sm"
                        disabled={page <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                      >
                        ‹
                      </button>
                      <span style={{ padding: '0 8px', fontWeight: 600, color: '#0E7490' }}>
                        Page {page} of {totalPages}
                      </span>
                      <button
                        type="button"
                        className="ct-btn ct-btn-sm"
                        disabled={page >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      >
                        ›
                      </button>
                      <button
                        type="button"
                        className="ct-btn ct-btn-sm"
                        disabled={page >= totalPages}
                        onClick={() => setPage(totalPages)}
                      >
                        »
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 4: MISSED, NOT CALLED BACK */}
          {activeTab === 'missed' && (
            <div className="ct-card" data-testid="ct-missed-list">
              <div className="ct-card-header">
                <div>
                  <h3 className="ct-card-title">Missed Calls — Not Called Back</h3>
                  <p className="ct-card-subtitle">
                    Missed calls in the selected period with no outgoing or answered incoming call afterward.
                  </p>
                </div>
              </div>

              {(summary?.missedNotCalledBack.length || 0) === 0 ? (
                <div className="ct-state-box" style={{ border: 'none' }}>
                  <PhoneCall size={26} color="#22C55E" />
                  <p className="ct-state-title">All missed calls have been followed up</p>
                  <p className="ct-state-desc">There are no pending unreturned missed calls in this date range.</p>
                </div>
              ) : (
                <div className="ct-table-wrap">
                  <table className="ct-table">
                    <thead>
                      <tr>
                        <th>Missed At (IST)</th>
                        <th>Employee</th>
                        <th>Phone Number</th>
                        <th>Contact / CRM Lead</th>
                        <th>SIM</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary?.missedNotCalledBack.map((m) => (
                        <tr key={m.id}>
                          <td style={{ whiteSpace: 'nowrap' }}>{m.startedAtIst}</td>
                          <td style={{ fontWeight: 600 }}>{m.employeeName}</td>
                          <td style={{ fontWeight: 600 }}>{m.phoneNumber}</td>
                          <td>
                            {m.leadId ? (
                              <span className="ct-pill ct-pill-ok">{m.leadName || 'CRM Lead'}</span>
                            ) : (
                              <span>{m.contactName || 'Unknown Number'}</span>
                            )}
                          </td>
                          <td>{m.simSlot}</td>
                          <td>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="ct-btn ct-btn-sm"
                                onClick={() => void openCallDetailsById(m.id)}
                              >
                                <MessageSquarePlus size={13} color="#0E7490" /> Follow-Up
                              </button>
                              {!m.leadId && (
                                <button
                                  type="button"
                                  className="ct-btn ct-btn-sm"
                                  disabled={addingLeadId === m.id}
                                  onClick={() => void handleAddAsLead(m.id, m.contactName)}
                                >
                                  <UserPlus size={13} color="#0E7490" /> Add as Lead
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 4B: EXCLUDED NUMBERS (COMPANY INTERNAL + PERSONAL) */}
          {activeTab === 'excluded' && <ExcludedNumbersPanel onNotice={showNotice} />}

          {/* TAB 5: SETTINGS (CEO ONLY) */}
          {activeTab === 'settings' && accessMeta.canManageSettings && settingsForm && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }} data-testid="ct-settings-panel">
              <form className="ct-card" onSubmit={handleSaveSettings}>
                <div className="ct-card-header">
                  <div>
                    <h3 className="ct-card-title">Call Tracking Company Settings</h3>
                    <p className="ct-card-subtitle">
                      Configure office working hours, daily call targets, and retention period (CEO only).
                    </p>
                  </div>
                </div>

                <div className="ct-form-grid">
                  <div className="ct-field">
                    <label>Working Hours Start (IST)</label>
                    <input
                      type="time"
                      className="ct-input"
                      value={settingsForm.workingHoursStart}
                      onChange={(e) =>
                        setSettingsForm({ ...settingsForm, workingHoursStart: e.target.value })
                      }
                      required
                    />
                  </div>
                  <div className="ct-field">
                    <label>Working Hours End (IST)</label>
                    <input
                      type="time"
                      className="ct-input"
                      value={settingsForm.workingHoursEnd}
                      onChange={(e) =>
                        setSettingsForm({ ...settingsForm, workingHoursEnd: e.target.value })
                      }
                      required
                    />
                  </div>
                  <div className="ct-field">
                    <label>Daily Call Target (per employee)</label>
                    <input
                      type="number"
                      min={0}
                      max={2000}
                      className="ct-input"
                      value={settingsForm.dailyCallTarget}
                      onChange={(e) =>
                        setSettingsForm({ ...settingsForm, dailyCallTarget: Number(e.target.value) })
                      }
                      required
                    />
                  </div>
                  <div className="ct-field">
                    <label>Data Retention (Days, default 180)</label>
                    <input
                      type="number"
                      min={7}
                      max={3650}
                      className="ct-input"
                      value={settingsForm.retentionDays}
                      onChange={(e) =>
                        setSettingsForm({ ...settingsForm, retentionDays: Number(e.target.value) })
                      }
                      required
                    />
                  </div>
                </div>

                <div className="ct-field" style={{ marginTop: 14 }}>
                  <label>Working Days</label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {ALL_WEEKDAYS.map((day) => {
                      const active = settingsForm.workingDays.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          className={`ct-preset-btn ${active ? 'active' : ''}`}
                          onClick={() => {
                            const next = active
                              ? settingsForm.workingDays.filter((d) => d !== day)
                              : [...settingsForm.workingDays, day];
                            if (next.length > 0) {
                              setSettingsForm({ ...settingsForm, workingDays: next });
                            }
                          }}
                        >
                          {day}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div style={{ marginTop: 18, display: 'flex', alignItems: 'center', gap: 12 }}>
                  <button type="submit" className="ct-btn ct-btn-primary" disabled={savingSettings}>
                    {savingSettings ? 'Saving...' : 'Save Settings'}
                  </button>
                  {settingsForm.updatedByName && (
                    <span style={{ fontSize: '0.78rem', color: '#64748B' }}>
                      Last updated by {settingsForm.updatedByName} ({formatIstShort(settingsForm.updatedAt)})
                    </span>
                  )}
                </div>
              </form>

              {/* Retention Dry-Run Status Card */}
              <div className="ct-card">
                <div className="ct-card-header">
                  <div>
                    <h3 className="ct-card-title">Data Retention Cleanup Preview</h3>
                    <p className="ct-card-subtitle">
                      Automatic deletion stays OFF until approved. Preview shows call records older than{' '}
                      <strong>{settingsForm.retentionDays} days</strong>.
                    </p>
                  </div>
                  <span className="ct-pill ct-pill-stale">
                    {retentionPreview?.autoDeleteEnabled ? 'Auto-Delete ON' : 'Auto-Delete OFF (Preview Only)'}
                  </span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, fontSize: '0.86rem', color: '#334155' }}>
                  <div>
                    Call logs eligible for cleanup:{' '}
                    <strong>{retentionPreview?.totalWouldDeleteCallLogs ?? 0}</strong>
                  </div>
                  <div>
                    Call notes eligible for cleanup:{' '}
                    <strong>{retentionPreview?.totalWouldDeleteCallNotes ?? 0}</strong>
                  </div>
                  <div>
                    Protected records (never deleted):{' '}
                    <strong>CRM Leads, Tasks, Notifications</strong>
                  </div>
                </div>
              </div>

              {/* PART B: Daily Call Summary Report Settings & CEO Preview */}
              <DailyReportSettingsPanel onNotice={showNotice} />

              {/* PART C: Top Caller Ranking Settings */}
              <RankingSettingsPanel
                onNotice={showNotice}
                onSettingsChanged={(next) => setRankingSettings(next)}
              />

              {/* PART D: Call Recording Sync Settings & Storage Used */}
              <CallRecordingSettingsPanel onNotice={showNotice} />
            </div>
          )}
        </>
      )}

      {/* CALL DETAILS & ADD NOTE / FOLLOW-UP MODAL */}
      {detailModal && (
        <div className="ct-modal-backdrop" onClick={() => setDetailModal(null)}>
          <div className="ct-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.1rem', color: '#1E293B' }}>
                  {detailModal.call.contactName || detailModal.call.phoneNumber}
                </h3>
                <p style={{ margin: '3px 0 0', fontSize: '0.82rem', color: '#64748B' }}>
                  {detailModal.call.phoneNumber} · {detailModal.call.startedAtIst} ·{' '}
                  {formatDuration(detailModal.call.durationSeconds)} · {detailModal.call.simSlot}
                </p>
              </div>
              <button
                type="button"
                className="ct-btn ct-btn-sm"
                onClick={() => setDetailModal(null)}
                aria-label="Close modal"
              >
                <X size={15} />
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span className={`ct-pill ct-pill-${detailModal.call.callType}`}>
                {detailModal.call.callType.toUpperCase()} · {detailModal.call.employeeName}
              </span>
              {detailModal.call.leadId ? (
                <span className="ct-pill ct-pill-ok">
                  CRM Lead: {detailModal.call.leadName || 'Linked'}
                </span>
              ) : (
                <button
                  type="button"
                  className="ct-btn ct-btn-sm"
                  disabled={addingLeadId === detailModal.call.id}
                  onClick={() => void handleAddAsLead(detailModal.call.id, detailModal.call.contactName)}
                >
                  <UserPlus size={13} color="#0E7490" /> Add as Lead
                </button>
              )}
            </div>

            {/* PART D: Call Recording Player & Who Listened Audit Log */}
            <CallRecordingPlayer
              callLogId={detailModal.call.id}
              hasRecording={detailModal.call.hasRecording}
              recording={detailModal.call.recording}
            />

            <form onSubmit={handleSaveNote} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="ct-form-grid">
                <div className="ct-field">
                  <label>Call Result</label>
                  <select
                    className="ct-select"
                    value={noteResult}
                    onChange={(e) => setNoteResult(e.target.value)}
                  >
                    <option value="">Select result (optional)</option>
                    <option value="interested">Interested</option>
                    <option value="not_interested">Not Interested</option>
                    <option value="call_back">Call Back</option>
                    <option value="wrong_number">Wrong Number</option>
                  </select>
                </div>
                <div className="ct-field">
                  <label>Follow-up Date (creates Task & Notification)</label>
                  <input
                    type="date"
                    className="ct-input"
                    value={noteFollowUp}
                    onChange={(e) => setNoteFollowUp(e.target.value)}
                  />
                </div>
              </div>

              <div className="ct-field">
                <label>Note</label>
                <textarea
                  className="ct-textarea"
                  placeholder="Write call outcome or follow-up details..."
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ct-btn" onClick={() => setDetailModal(null)}>
                  Close
                </button>
                <button type="submit" className="ct-btn ct-btn-primary" disabled={savingNote}>
                  {savingNote ? 'Saving...' : 'Save Note'}
                </button>
              </div>
            </form>

            {/* Previous Notes History */}
            <div style={{ borderTop: '1px solid #E7ECF3', paddingTop: 12 }}>
              <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#475569', marginBottom: 8 }}>
                Notes History ({detailModal.notes.length})
              </div>
              {detailModal.loading ? (
                <p style={{ fontSize: '0.82rem', color: '#64748B' }}>Loading notes...</p>
              ) : detailModal.notes.length === 0 ? (
                <p style={{ fontSize: '0.82rem', color: '#64748B' }}>No notes recorded yet for this call.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {detailModal.notes.map((n) => (
                    <div
                      key={n.id}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: '#F8FAFC',
                        border: '1px solid #E7ECF3',
                        fontSize: '0.82rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                        <strong>{n.employeeName || 'Staff'}</strong>
                        <span style={{ color: '#64748B', fontSize: '0.75rem' }}>{formatIstShort(n.createdAt)}</span>
                      </div>
                      {n.callResult && (
                        <div style={{ color: '#0E7490', fontWeight: 600, fontSize: '0.76rem', marginBottom: 3 }}>
                          Result: {CALL_RESULT_LABELS[n.callResult]}
                        </div>
                      )}
                      {n.note && <div style={{ color: '#1E293B' }}>{n.note}</div>}
                      {n.followUpDate && (
                        <div style={{ marginTop: 4, fontSize: '0.76rem', color: '#B45309', fontWeight: 600 }}>
                          Follow-up: {formatIstShort(n.followUpDate)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CallTrackingModule;
