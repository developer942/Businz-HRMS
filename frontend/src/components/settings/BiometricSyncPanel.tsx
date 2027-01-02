import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Key,
  Copy,
  Check,
  RefreshCw,
  ShieldAlert,
  Users,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Clock,
  Fingerprint,
  Search,
  Save,
  Trash2,
  ClipboardList,
  Cpu,
  Wand2,
  X,
} from 'lucide-react';
import { API_BASE_URL } from '../../config/api';
import { authService } from '../../services/authService';
import { AdmsDevicesSection } from './AdmsDevicesSection';

export type AllowedPunchSource = 'BOTH' | 'MOBILE_ONLY' | 'BIOMETRIC_ONLY';

interface SyncOverview {
  activeKey: {
    id: string;
    keyPrefix: string;
    label: string;
    createdBy: string | null;
    createdAt: string;
    lastUsedAt: string | null;
  } | null;
  settings: {
    syncStartDate: string;
    doubleTapGapMinutes: number;
    isEnabled: boolean;
    lastSyncAt: string | null;
    lastSuccessAt: string | null;
    lastSourceType: string | null;
    lastBatchReceived: number;
    lastBatchInserted: number;
    lastBatchDuplicates: number;
    lastBatchUnmatched: number;
    lastBatchReview: number;
    lastBatchProtected: number;
    lastError: string | null;
    lastErrorAt: string | null;
  };
  counts: {
    mappedEmployees: number;
    totalActiveEmployees: number;
    unmatchedPunches: number;
    unmatchedCodes: number;
    pendingReviews: number;
    skippedProtected: number;
    skippedBeforeStartDate: number;
    totalProcessedPunches: number;
  };
}

interface EmployeeMappingRow {
  id: string;
  employeeCode: string;
  fullName: string;
  department: string;
  designation: string;
  attendanceMethod: string;
  biometricCode: string | null;
  allowedPunchSource: AllowedPunchSource;
  updatedAt: string | null;
}

interface UnmatchedCodeItem {
  biometricCode: string;
  punchCount: number;
  firstPunchAt: string;
  lastPunchAt: string;
  deviceId: string | null;
}

interface AutoMatchReadyItem {
  employeeId: string;
  employeeCode: string;
  fullName: string;
  department: string;
  suggestedBiometricCode: string;
  unmatchedPunchCount: number;
}

interface AutoMatchConflictGroup {
  suggestedBiometricCode: string;
  unmatchedPunchCount: number;
  employees: Array<{
    employeeId: string;
    employeeCode: string;
    fullName: string;
    department: string;
  }>;
}

interface AutoMatchPreviewResult {
  readyToMap: AutoMatchReadyItem[];
  conflicts: AutoMatchConflictGroup[];
  alreadyMapped: Array<{
    employeeId: string;
    employeeCode: string;
    fullName: string;
    department: string;
    biometricCode: string;
  }>;
  skipped: Array<{
    employeeId: string;
    employeeCode: string;
    fullName: string;
    department: string;
    reason: string;
  }>;
}

interface SourceReviewItem {
  id: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  allowedPunchSource: AllowedPunchSource;
  punchSource: 'Mobile' | 'Biometric';
  punchType: string | null;
  punchTime: string;
  shiftDate: string;
  reviewReasonCode: string;
  reviewReason: string;
  status: 'PENDING' | 'APPROVED' | 'DISMISSED';
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
}

interface RawPunchRow {
  id: string;
  source: string;
  sourceTable: string;
  sourceLogId: string;
  biometricCode: string;
  punchTime: string;
  punchLocalDate: string;
  shiftDate: string;
  direction: string | null;
  deviceId: string | null;
  employeeCode: string | null;
  employeeName: string | null;
  processingStatus: string;
  statusReason: string | null;
  receivedAt: string;
}

function formatIstDateTime(iso?: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function statusBadgeStyle(status: string): { bg: string; color: string; label: string } {
  switch (status) {
    case 'PROCESSED':
    case 'APPROVED':
      return { bg: '#DCFCE7', color: '#15803D', label: status === 'APPROVED' ? 'Approved' : 'Processed' };
    case 'UNMATCHED':
      return { bg: '#FEF3C7', color: '#B45309', label: 'Unmatched' };
    case 'REVIEW_REQUIRED':
    case 'PENDING':
      return { bg: '#DBEAFE', color: '#1D4ED8', label: 'HR Review' };
    case 'SKIPPED_PROTECTED':
      return { bg: '#FEE2E2', color: '#B91C1C', label: 'Skipped (Protected)' };
    case 'SKIPPED_BEFORE_START_DATE':
      return { bg: '#F1F5F9', color: '#475569', label: 'Before Start Date' };
    case 'SKIPPED_DOUBLE_TAP':
      return { bg: '#F3E8FF', color: '#6D28D9', label: 'Double-Tap' };
    case 'DISMISSED':
      return { bg: '#F1F5F9', color: '#64748B', label: 'Dismissed' };
    default:
      return { bg: '#F1F5F9', color: '#334155', label: status };
  }
}

export const BiometricSyncPanel: React.FC<{
  mode?: 'adms' | 'etimetracklite';
  onDataChanged?: () => void;
}> = ({ mode = 'adms', onDataChanged }) => {
  const [subTab, setSubTab] = useState<'overview' | 'mappings' | 'reviews' | 'logs'>('overview');
  const [overview, setOverview] = useState<SyncOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Settings form state
  const [syncStartDate, setSyncStartDate] = useState('');
  const [doubleTapGapMinutes, setDoubleTapGapMinutes] = useState<number>(2);
  const [isEnabled, setIsEnabled] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);

  // One-time revealed sync key
  const [newlyGeneratedKey, setNewlyGeneratedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [busyKeyAction, setBusyKeyAction] = useState(false);

  // Employee mapping state
  const [mappings, setMappings] = useState<EmployeeMappingRow[]>([]);
  const [unmatchedCodes, setUnmatchedCodes] = useState<UnmatchedCodeItem[]>([]);
  const [mappingSearch, setMappingSearch] = useState('');
  const [mappingStatusFilter, setMappingStatusFilter] = useState<'ALL' | 'MAPPED' | 'UNMAPPED'>('ALL');
  const [refreshDevicesTick, setRefreshDevicesTick] = useState(0);
  const [draftMappings, setDraftMappings] = useState<
    Record<string, { biometricCode: string; allowedPunchSource: AllowedPunchSource }>
  >({});
  const [savingEmpId, setSavingEmpId] = useState<string | null>(null);
  const [reprocessing, setReprocessing] = useState(false);

  // Auto-match preview & HR confirmation state
  const [autoMatchLoading, setAutoMatchLoading] = useState(false);
  const [autoMatchPreview, setAutoMatchPreview] = useState<AutoMatchPreviewResult | null>(null);
  const [autoMatchSelectedReady, setAutoMatchSelectedReady] = useState<Record<string, boolean>>({});
  const [autoMatchConflictChoice, setAutoMatchConflictChoice] = useState<Record<string, string>>({});
  const [autoMatchApplying, setAutoMatchApplying] = useState(false);
  const [showAutoMatchDetails, setShowAutoMatchDetails] = useState(false);

  // Reviews state
  const [reviews, setReviews] = useState<SourceReviewItem[]>([]);
  const [reviewFilter, setReviewFilter] = useState<'PENDING' | 'ALL'>('PENDING');
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  // Raw / Protected punch logs state
  const [rawPunches, setRawPunches] = useState<RawPunchRow[]>([]);
  const [rawStatusFilter, setRawStatusFilter] = useState<string>('ALL');
  const [rawSearch, setRawSearch] = useState('');

  const authHeaders = useCallback((): HeadersInit => {
    const token = authService.getToken();
    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }, []);

  const loadOverview = useCallback(async () => {
    try {
      setError(null);
      const res = await fetch(`${API_BASE_URL}/biometric-sync/overview`, {
        headers: authHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Unable to load biometric sync overview.');
      }
      const data: SyncOverview = json.data;
      setOverview(data);
      setSyncStartDate(data.settings.syncStartDate || '');
      setDoubleTapGapMinutes(data.settings.doubleTapGapMinutes ?? 2);
      setIsEnabled(Boolean(data.settings.isEnabled));
    } catch (e: any) {
      setError(e?.message || 'Failed to load eTimeTrackLite sync status.');
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  const loadMappings = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/biometric-sync/mappings`, {
        headers: authHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) return;
      const emps: EmployeeMappingRow[] = json.data?.employees || [];
      setMappings(emps);
      setUnmatchedCodes(json.data?.unmatchedCodes || []);
      const drafts: Record<string, { biometricCode: string; allowedPunchSource: AllowedPunchSource }> = {};
      for (const e of emps) {
        drafts[e.id] = {
          biometricCode: e.biometricCode || '',
          allowedPunchSource: e.allowedPunchSource || 'BOTH',
        };
      }
      setDraftMappings(drafts);
    } catch {
      // ignore
    }
  }, [authHeaders]);

  const loadReviews = useCallback(async () => {
    try {
      const res = await fetch(
        `${API_BASE_URL}/biometric-sync/reviews?status=${encodeURIComponent(reviewFilter)}`,
        { headers: authHeaders() }
      );
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success) {
        setReviews(json.data?.items || []);
      }
    } catch {
      // ignore
    }
  }, [authHeaders, reviewFilter]);

  const loadRawPunches = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (rawStatusFilter !== 'ALL') qs.set('status', rawStatusFilter);
      if (rawSearch.trim()) qs.set('search', rawSearch.trim());
      qs.set('limit', '100');
      const res = await fetch(`${API_BASE_URL}/biometric-sync/punches?${qs.toString()}`, {
        headers: authHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success) {
        setRawPunches(json.data?.items || []);
      }
    } catch {
      // ignore
    }
  }, [authHeaders, rawStatusFilter, rawSearch]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (subTab === 'mappings') loadMappings();
    if (subTab === 'reviews') loadReviews();
    if (subTab === 'logs') loadRawPunches();
  }, [subTab, loadMappings, loadReviews, loadRawPunches]);

  const handleGenerateKey = async () => {
    if (
      overview?.activeKey &&
      !window.confirm(
        'Regenerating the sync key will immediately revoke the old key. Your office PC sync tool must be updated with the new key. Continue?'
      )
    ) {
      return;
    }
    setBusyKeyAction(true);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE_URL}/biometric-sync/keys/generate`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ label: 'eTimeTrackLite Office Sync' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Failed to generate sync key.');
      }
      setNewlyGeneratedKey(json.data.apiKey);
      setCopiedKey(false);
      setNotice({
        type: 'success',
        text: 'New biometric sync key generated. Copy and store it now — it will not be shown again.',
      });
      await loadOverview();
    } catch (e: any) {
      setNotice({ type: 'error', text: e?.message || 'Could not generate sync key.' });
    } finally {
      setBusyKeyAction(false);
    }
  };

  const handleRevokeKey = async () => {
    if (!window.confirm('Revoke the active sync key? Office PC biometric uploads will stop until a new key is generated.')) {
      return;
    }
    setBusyKeyAction(true);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE_URL}/biometric-sync/keys/revoke`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Failed to revoke key.');
      }
      setNewlyGeneratedKey(null);
      setNotice({ type: 'success', text: 'Biometric sync key revoked.' });
      await loadOverview();
    } catch (e: any) {
      setNotice({ type: 'error', text: e?.message || 'Could not revoke key.' });
    } finally {
      setBusyKeyAction(false);
    }
  };

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE_URL}/biometric-sync/settings`, {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify({
          syncStartDate,
          doubleTapGapMinutes: Number(doubleTapGapMinutes),
          isEnabled,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Failed to save sync settings.');
      }
      setNotice({ type: 'success', text: 'Biometric sync rules saved.' });
      await loadOverview();
    } catch (e: any) {
      setNotice({ type: 'error', text: e?.message || 'Failed to save sync settings.' });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveMapping = async (emp: EmployeeMappingRow) => {
    const draft = draftMappings[emp.id];
    if (!draft) return;
    setSavingEmpId(emp.id);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE_URL}/biometric-sync/mappings/${encodeURIComponent(emp.id)}`, {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({
          biometricCode: draft.biometricCode.trim() || null,
          allowedPunchSource: draft.allowedPunchSource,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Failed to save employee mapping.');
      }
      const rep = json.data?.reprocessed;
      const repMsg =
        rep && rep.total > 0
          ? ` Reprocessed ${rep.total} pending punch(es): ${rep.processed} applied, ${rep.reviewRequired} sent to HR Review.`
          : '';
      setNotice({
        type: 'success',
        text: `Updated ${emp.fullName} (${emp.employeeCode}).${repMsg}`,
      });
      await Promise.all([loadMappings(), loadOverview()]);
      onDataChanged?.();
    } catch (e: any) {
      setNotice({ type: 'error', text: e?.message || 'Failed to update employee mapping.' });
    } finally {
      setSavingEmpId(null);
    }
  };

  const handleReprocessAll = async () => {
    setReprocessing(true);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE_URL}/biometric-sync/reprocess-unmatched`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Reprocess failed.');
      }
      const d = json.data;
      setNotice({
        type: 'success',
        text: `Checked ${d.total} unmatched punch(es): ${d.processed} processed, ${d.reviewRequired} HR Review, ${d.stillUnmatched} still unmatched.`,
      });
      await Promise.all([loadMappings(), loadOverview()]);
      onDataChanged?.();
    } catch (e: any) {
      setNotice({ type: 'error', text: e?.message || 'Failed to reprocess unmatched punches.' });
    } finally {
      setReprocessing(false);
    }
  };

  const handleLoadAutoMatchPreview = async () => {
    setAutoMatchLoading(true);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE_URL}/biometric-sync/mappings/auto-match-preview`, {
        headers: authHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Failed to generate auto-match preview.');
      }
      const data: AutoMatchPreviewResult = json.data;
      setAutoMatchPreview(data);
      const readyMap: Record<string, boolean> = {};
      for (const item of data.readyToMap) {
        readyMap[item.employeeId] = true;
      }
      setAutoMatchSelectedReady(readyMap);
      // Conflicts NEVER auto-guess — default every conflict to empty ("Do not assign")
      const conflictMap: Record<string, string> = {};
      for (const c of data.conflicts) {
        conflictMap[c.suggestedBiometricCode] = '';
      }
      setAutoMatchConflictChoice(conflictMap);
      setShowAutoMatchDetails(false);
    } catch (e: any) {
      setNotice({ type: 'error', text: e?.message || 'Failed to load auto-match suggestions.' });
    } finally {
      setAutoMatchLoading(false);
    }
  };

  const selectedAutoMatchPayload = useMemo(() => {
    if (!autoMatchPreview) return [] as Array<{ employeeId: string; biometricCode: string }>;
    const list: Array<{ employeeId: string; biometricCode: string }> = [];
    for (const item of autoMatchPreview.readyToMap) {
      if (autoMatchSelectedReady[item.employeeId]) {
        list.push({
          employeeId: item.employeeId,
          biometricCode: item.suggestedBiometricCode,
        });
      }
    }
    for (const group of autoMatchPreview.conflicts) {
      const chosenEmpId = autoMatchConflictChoice[group.suggestedBiometricCode];
      if (chosenEmpId) {
        list.push({
          employeeId: chosenEmpId,
          biometricCode: group.suggestedBiometricCode,
        });
      }
    }
    return list;
  }, [autoMatchPreview, autoMatchSelectedReady, autoMatchConflictChoice]);

  const handleConfirmAutoMatch = async () => {
    if (selectedAutoMatchPayload.length === 0) return;
    setAutoMatchApplying(true);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE_URL}/biometric-sync/mappings/auto-match-apply`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ mappings: selectedAutoMatchPayload }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Failed to save auto-matched mappings.');
      }
      const d = json.data;
      const parts: string[] = [`Saved ${d.applied} biometric mapping(s).`];
      if (d.skippedAlreadyMapped > 0) {
        parts.push(`${d.skippedAlreadyMapped} already-mapped employee(s) kept untouched.`);
      }
      if (d.skippedCodeInUse > 0) {
        parts.push(`${d.skippedCodeInUse} skipped because the code is already in use.`);
      }
      if (d.reprocessed?.total > 0) {
        parts.push(
          `Reprocessed ${d.reprocessed.total} pending punch(es): ${d.reprocessed.processed} applied, ${d.reprocessed.reviewRequired} HR Review.`
        );
      }
      setNotice({ type: 'success', text: parts.join(' ') });
      setAutoMatchPreview(null);
      await Promise.all([loadMappings(), loadOverview()]);
      onDataChanged?.();
    } catch (e: any) {
      setNotice({ type: 'error', text: e?.message || 'Could not apply auto-matched mappings.' });
    } finally {
      setAutoMatchApplying(false);
    }
  };

  const handleResolveReview = async (review: SourceReviewItem, action: 'APPROVE' | 'DISMISS') => {
    setResolvingId(review.id);
    setNotice(null);
    try {
      const res = await fetch(
        `${API_BASE_URL}/biometric-sync/reviews/${encodeURIComponent(review.id)}/resolve`,
        {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ action }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Could not update review item.');
      }
      setNotice({
        type: 'success',
        text:
          action === 'APPROVE'
            ? `Approved ${review.punchSource} punch for ${review.employeeName} (${review.shiftDate}) into attendance.`
            : `Dismissed punch review for ${review.employeeName}.`,
      });
      await Promise.all([loadReviews(), loadOverview()]);
      onDataChanged?.();
    } catch (e: any) {
      setNotice({ type: 'error', text: e?.message || 'Action failed.' });
    } finally {
      setResolvingId(null);
    }
  };

  const mappedCount = useMemo(
    () => mappings.filter((m) => Boolean(m.biometricCode && m.biometricCode.trim())).length,
    [mappings]
  );

  const filteredMappings = useMemo(() => {
    const q = mappingSearch.trim().toLowerCase();
    return mappings.filter((m) => {
      const isMapped = Boolean(m.biometricCode && m.biometricCode.trim());
      if (mappingStatusFilter === 'MAPPED' && !isMapped) return false;
      if (mappingStatusFilter === 'UNMAPPED' && isMapped) return false;
      if (!q) return true;
      return (
        m.fullName.toLowerCase().includes(q) ||
        m.employeeCode.toLowerCase().includes(q) ||
        m.department.toLowerCase().includes(q) ||
        (m.biometricCode || '').toLowerCase().includes(q)
      );
    });
  }, [mappings, mappingSearch, mappingStatusFilter]);

  if (loading) {
    return (
      <div
        style={{
          padding: '40px 24px',
          textAlign: 'center',
          color: '#64748B',
          fontSize: '0.86rem',
          backgroundColor: '#FFFFFF',
          borderRadius: '16px',
          border: '1px solid #E7ECF3',
        }}
      >
        Loading biometric sync status…
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Clean Segmented Sub-Navigation Toolbar + Single Global Refresh */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            flexWrap: 'wrap',
            gap: '4px',
            padding: '4px',
            backgroundColor: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: '12px',
            boxShadow: '0 1px 2px rgba(15, 23, 42, 0.03)',
          }}
        >
          {(
            [
              {
                id: 'overview',
                label: mode === 'adms' ? 'Devices & Rules' : 'Key & Settings',
                icon: mode === 'adms' ? Cpu : Key,
                badge: 0,
                badgeTone: 'slate' as const,
              },
              {
                id: 'mappings',
                label: 'Employee Mapping',
                icon: Users,
                badge: overview?.counts.unmatchedCodes || 0,
                badgeTone: 'amber' as const,
              },
              {
                id: 'reviews',
                label: 'HR Review',
                icon: ShieldAlert,
                badge: overview?.counts.pendingReviews || 0,
                badgeTone: 'blue' as const,
              },
              {
                id: 'logs',
                label: 'Punch Logs',
                icon: ClipboardList,
                badge: overview?.counts.skippedProtected || 0,
                badgeTone: 'red' as const,
              },
            ] as const
          ).map((tab) => {
            const active = subTab === tab.id;
            const Icon = tab.icon;
            const badgeBg = active
              ? 'rgba(255,255,255,0.22)'
              : tab.badgeTone === 'amber'
                ? '#FEF3C7'
                : tab.badgeTone === 'blue'
                  ? '#DBEAFE'
                  : tab.badgeTone === 'red'
                    ? '#FEE2E2'
                    : '#F1F5F9';
            const badgeColor = active
              ? '#FFFFFF'
              : tab.badgeTone === 'amber'
                ? '#B45309'
                : tab.badgeTone === 'blue'
                  ? '#1D4ED8'
                  : tab.badgeTone === 'red'
                    ? '#B91C1C'
                    : '#475569';
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '7px',
                  height: '34px',
                  padding: '0 13px',
                  borderRadius: '9px',
                  border: 'none',
                  backgroundColor: active ? '#0E7490' : 'transparent',
                  color: active ? '#FFFFFF' : '#475569',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  transition: 'background-color 0.15s ease, color 0.15s ease',
                  whiteSpace: 'nowrap',
                }}
              >
                <Icon size={14} />
                <span>{tab.label}</span>
                {tab.badge > 0 && (
                  <span
                    style={{
                      padding: '1px 7px',
                      borderRadius: '9999px',
                      fontSize: '0.7rem',
                      fontWeight: 800,
                      lineHeight: 1.4,
                      backgroundColor: badgeBg,
                      color: badgeColor,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => {
            loadOverview();
            setRefreshDevicesTick((t) => t + 1);
            if (subTab === 'mappings') loadMappings();
            if (subTab === 'reviews') loadReviews();
            if (subTab === 'logs') loadRawPunches();
          }}
          style={{
            height: '36px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '0 13px',
            borderRadius: '10px',
            border: '1px solid #E2E8F0',
            backgroundColor: '#FFFFFF',
            color: '#475569',
            fontSize: '0.78rem',
            fontWeight: 600,
            cursor: 'pointer',
            boxShadow: '0 1px 2px rgba(15, 23, 42, 0.03)',
          }}
        >
          <RefreshCw size={13} /> Refresh
        </button>
      </div>

      {error && (
        <div
          style={{
            padding: '11px 14px',
            borderRadius: '12px',
            backgroundColor: '#FEE2E2',
            border: '1px solid #FECACA',
            color: '#B91C1C',
            fontSize: '0.8rem',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            <AlertTriangle size={15} /> {error}
          </span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: '2px', display: 'inline-flex' }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {notice && (
        <div
          style={{
            padding: '11px 14px',
            borderRadius: '12px',
            backgroundColor: notice.type === 'success' ? '#DCFCE7' : '#FEE2E2',
            border: `1px solid ${notice.type === 'success' ? '#BBF7D0' : '#FECACA'}`,
            color: notice.type === 'success' ? '#15803D' : '#B91C1C',
            fontSize: '0.8rem',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            {notice.type === 'success' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
            <span>{notice.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss notice"
            style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: '2px', display: 'inline-flex' }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* TAB 1: OVERVIEW (KPI SUMMARY + ADMS DEVICES + SYNC RULES) */}
      {subTab === 'overview' && overview && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* Status Summary KPI Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: '10px' }}>
            {[
              {
                label: 'Last Sync',
                value: formatIstDateTime(overview.settings.lastSyncAt),
                tone: '#0F172A',
                isDate: true,
                onClick: undefined,
                hint: overview.settings.isEnabled ? 'Sync active' : 'Sync paused',
              },
              {
                label: 'Mapped Staff',
                value: `${overview.counts.mappedEmployees} / ${overview.counts.totalActiveEmployees}`,
                tone: '#0E7490',
                isDate: false,
                onClick: () => setSubTab('mappings'),
                hint: 'Open mapping →',
              },
              {
                label: 'Unmatched Punches',
                value: String(overview.counts.unmatchedPunches),
                tone: overview.counts.unmatchedPunches > 0 ? '#D97706' : '#15803D',
                isDate: false,
                onClick: () => setSubTab('mappings'),
                hint: overview.counts.unmatchedCodes > 0 ? `${overview.counts.unmatchedCodes} code(s) waiting` : 'All matched',
              },
              {
                label: 'Pending HR Review',
                value: String(overview.counts.pendingReviews),
                tone: overview.counts.pendingReviews > 0 ? '#2563EB' : '#15803D',
                isDate: false,
                onClick: () => setSubTab('reviews'),
                hint: overview.counts.pendingReviews > 0 ? 'Review now →' : 'Queue clear',
              },
              {
                label: 'Skipped (Protected)',
                value: String(overview.counts.skippedProtected),
                tone: overview.counts.skippedProtected > 0 ? '#DC2626' : '#475569',
                isDate: false,
                onClick: () => {
                  setRawStatusFilter('SKIPPED_PROTECTED');
                  setSubTab('logs');
                },
                hint: overview.counts.skippedProtected > 0 ? 'View logs →' : 'None skipped',
              },
            ].map((card) => (
              <div
                key={card.label}
                role={card.onClick ? 'button' : undefined}
                tabIndex={card.onClick ? 0 : undefined}
                onClick={card.onClick}
                onKeyDown={
                  card.onClick
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          card.onClick?.();
                        }
                      }
                    : undefined
                }
                style={{
                  backgroundColor: '#FFFFFF',
                  border: '1px solid #E7ECF3',
                  borderRadius: '14px',
                  padding: '11px 14px',
                  boxShadow: '0 1px 2px rgba(15, 23, 42, 0.03)',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: '4px',
                  cursor: card.onClick ? 'pointer' : 'default',
                }}
              >
                <div style={{ fontSize: '0.69rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  {card.label}
                </div>
                <div
                  style={{
                    fontSize: card.isDate ? '0.88rem' : '1.25rem',
                    fontWeight: 800,
                    color: card.tone,
                    lineHeight: 1.25,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {card.value}
                </div>
                <div style={{ fontSize: '0.71rem', color: '#64748B', fontWeight: 500 }}>
                  {card.hint}
                </div>
              </div>
            ))}
          </div>

          {overview.settings.lastError && (
            <div
              style={{
                padding: '11px 14px',
                borderRadius: '12px',
                backgroundColor: '#FEF2F2',
                border: '1px solid #FECACA',
                color: '#991B1B',
                fontSize: '0.79rem',
              }}
            >
              <strong>Last Sync Error ({formatIstDateTime(overview.settings.lastErrorAt)}):</strong>{' '}
              {overview.settings.lastError}
            </div>
          )}

          {mode === 'adms' && (
            <AdmsDevicesSection onDevicesChanged={loadOverview} refreshTrigger={refreshDevicesTick} />
          )}

          {/* Secret Sync Key Card (hidden in ADMS mode per Requirement #8) */}
          {mode !== 'adms' && (
          <div
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid #E7ECF3',
              borderRadius: '16px',
              padding: '16px 20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
              boxShadow: '0 1px 3px rgba(15, 23, 42, 0.03)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: '0.9rem', fontWeight: 700, color: '#0F172A', display: 'flex', alignItems: 'center', gap: '7px' }}>
                  <Fingerprint size={16} style={{ color: '#0E7490' }} /> Company Sync Secret Key
                </div>
                <div style={{ fontSize: '0.76rem', color: '#64748B', marginTop: '2px' }}>
                  One high-entropy secret key per company (stored SHA-256 hashed only). Used by the Office PC eTimeTrackLite sync program over HTTPS.
                </div>
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  disabled={busyKeyAction}
                  onClick={handleGenerateKey}
                  style={{
                    height: '34px',
                    padding: '0 14px',
                    borderRadius: '10px',
                    border: 'none',
                    backgroundColor: '#0E7490',
                    color: '#FFFFFF',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {overview.activeKey ? 'Regenerate Key' : 'Generate Key'}
                </button>
                {overview.activeKey && (
                  <button
                    type="button"
                    disabled={busyKeyAction}
                    onClick={handleRevokeKey}
                    style={{
                      height: '34px',
                      padding: '0 12px',
                      borderRadius: '10px',
                      border: '1px solid #FECACA',
                      backgroundColor: '#FEF2F2',
                      color: '#DC2626',
                      fontSize: '0.78rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                    }}
                  >
                    <Trash2 size={13} /> Revoke
                  </button>
                )}
              </div>
            </div>

            {newlyGeneratedKey && (
              <div
                style={{
                  backgroundColor: '#ECFEFF',
                  border: '1px solid #67E8F9',
                  borderRadius: '10px',
                  padding: '10px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#0E7490' }}>
                  Copy this key now — it is shown only once and cannot be viewed again:
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <code
                    style={{
                      flex: 1,
                      fontSize: '0.76rem',
                      padding: '6px 8px',
                      backgroundColor: '#FFFFFF',
                      borderRadius: '8px',
                      border: '1px solid #CBD5E1',
                      wordBreak: 'break-all',
                      color: '#0F172A',
                    }}
                  >
                    {newlyGeneratedKey}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(newlyGeneratedKey);
                      setCopiedKey(true);
                      setTimeout(() => setCopiedKey(false), 2500);
                    }}
                    style={{
                      padding: '7px 11px',
                      borderRadius: '8px',
                      border: '1px solid #0E7490',
                      backgroundColor: '#0E7490',
                      color: '#FFFFFF',
                      fontSize: '0.75rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {copiedKey ? <Check size={13} /> : <Copy size={13} />}
                    {copiedKey ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            )}

            {overview.activeKey ? (
              <div style={{ fontSize: '0.76rem', color: '#475569', display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                <span>
                  Active Key: <strong>{overview.activeKey.keyPrefix}••••••••••••••••</strong>
                </span>
                <span>Created: {formatIstDateTime(overview.activeKey.createdAt)}</span>
                <span>Last Used: {formatIstDateTime(overview.activeKey.lastUsedAt)}</span>
              </div>
            ) : (
              <div style={{ fontSize: '0.76rem', color: '#64748B' }}>
                No active sync key yet. Click <strong>Generate Key</strong> to connect your office PC.
              </div>
            )}

            <div style={{ fontSize: '0.73rem', color: '#64748B', borderTop: '1px solid #F1F5F9', paddingTop: '8px' }}>
              Batch Endpoint: <code>{API_BASE_URL}/biometric-sync/punches</code> (Header: <code>X-Biometric-Sync-Key</code>)
            </div>
          </div>
          )}

          {/* Sync Rules Settings Card (Properly Structured Header + 2-Col Inputs + Footer) */}
          <div
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid #E7ECF3',
              borderRadius: '16px',
              boxShadow: '0 1px 3px rgba(15, 23, 42, 0.03)',
              overflow: 'hidden',
            }}
          >
            {/* Card Header */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                flexWrap: 'wrap',
                padding: '12px 18px',
                borderBottom: '1px solid #F1F5F9',
              }}
            >
              <div>
                <div style={{ fontSize: '0.92rem', fontWeight: 700, color: '#0F172A' }}>
                  Sync Rules &amp; Safeguards
                </div>
                <div style={{ fontSize: '0.76rem', color: '#64748B', marginTop: '2px' }}>
                  Control when biometric punches begin affecting attendance and filter duplicate taps.
                </div>
              </div>

              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '6px 12px',
                  borderRadius: '9999px',
                  border: `1px solid ${isEnabled ? '#A5F3FC' : '#E2E8F0'}`,
                  backgroundColor: isEnabled ? '#ECFEFF' : '#F8FAFC',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  color: isEnabled ? '#0E7490' : '#475569',
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <input
                  type="checkbox"
                  checked={isEnabled}
                  onChange={(e) => setIsEnabled(e.target.checked)}
                  style={{ accentColor: '#0E7490', width: '15px', height: '15px', margin: 0, cursor: 'pointer' }}
                />
                <span>Sync Active (Accept Uploads)</span>
              </label>
            </div>

            {/* Form Fields */}
            <div
              style={{
                padding: '13px 18px',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                gap: '14px',
                alignItems: 'start',
              }}
            >
              <div>
                <label style={{ display: 'block', fontSize: '0.77rem', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Sync Start Date
                </label>
                <input
                  type="date"
                  value={syncStartDate}
                  onChange={(e) => setSyncStartDate(e.target.value)}
                  style={{
                    width: '100%',
                    height: '38px',
                    padding: '0 12px',
                    borderRadius: '10px',
                    border: '1px solid #CBD5E1',
                    fontSize: '0.84rem',
                    color: '#0F172A',
                    backgroundColor: '#FFFFFF',
                  }}
                />
                <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: '5px', lineHeight: 1.4 }}>
                  Punches before this date are never applied to historical attendance.
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.77rem', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Double-Tap Gap (Minutes)
                </label>
                <input
                  type="number"
                  min={0}
                  max={60}
                  value={doubleTapGapMinutes}
                  onChange={(e) => setDoubleTapGapMinutes(Number(e.target.value))}
                  style={{
                    width: '100%',
                    height: '38px',
                    padding: '0 12px',
                    borderRadius: '10px',
                    border: '1px solid #CBD5E1',
                    fontSize: '0.84rem',
                    color: '#0F172A',
                    backgroundColor: '#FFFFFF',
                  }}
                />
                <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: '5px', lineHeight: 1.4 }}>
                  Second biometric scan within this window is ignored as an accidental double-tap.
                </div>
              </div>
            </div>

            {/* Card Footer */}
            <div
              style={{
                padding: '10px 18px',
                borderTop: '1px solid #F1F5F9',
                backgroundColor: '#FAFCFF',
                display: 'flex',
                justifyContent: 'flex-end',
              }}
            >
              <button
                type="button"
                disabled={savingSettings}
                onClick={handleSaveSettings}
                style={{
                  height: '38px',
                  padding: '0 18px',
                  borderRadius: '10px',
                  border: 'none',
                  backgroundColor: '#0E7490',
                  color: '#FFFFFF',
                  fontSize: '0.82rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '7px',
                }}
              >
                <Save size={14} /> {savingSettings ? 'Saving…' : 'Save Sync Rules'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: EMPLOYEE CODE MAPPING & ALLOWED SOURCE */}
      {subTab === 'mappings' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {unmatchedCodes.length > 0 && (
            <div
              style={{
                backgroundColor: '#FFFBEB',
                border: '1px solid #FDE68A',
                borderRadius: '14px',
                padding: '14px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '0.82rem', fontWeight: 700, color: '#92400E' }}>
                  <AlertTriangle size={15} />
                  <span>Unmatched Biometric Codes Waiting for Mapping ({unmatchedCodes.length})</span>
                </div>
                <button
                  type="button"
                  disabled={reprocessing}
                  onClick={handleReprocessAll}
                  style={{
                    height: '32px',
                    padding: '0 12px',
                    borderRadius: '8px',
                    border: '1px solid #D97706',
                    backgroundColor: '#FFFFFF',
                    color: '#B45309',
                    fontSize: '0.76rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {reprocessing ? 'Reprocessing…' : 'Reprocess All Unmatched'}
                </button>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {unmatchedCodes.map((u) => (
                  <span
                    key={u.biometricCode}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '4px 10px',
                      borderRadius: '9999px',
                      backgroundColor: '#FEF3C7',
                      border: '1px solid #FCD34D',
                      color: '#92400E',
                      fontSize: '0.75rem',
                      fontWeight: 700,
                    }}
                  >
                    <span>Code: {u.biometricCode}</span>
                    <span style={{ opacity: 0.75 }}>· {u.punchCount} punch{u.punchCount === 1 ? '' : 'es'}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Unified Employee Mapping Card */}
          <div
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid #E7ECF3',
              borderRadius: '16px',
              boxShadow: '0 1px 3px rgba(15, 23, 42, 0.03)',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            {/* Toolbar Header */}
            <div
              style={{
                padding: '14px 18px',
                borderBottom: '1px solid #E7ECF3',
                display: 'flex',
                gap: '10px',
                flexWrap: 'wrap',
                alignItems: 'center',
              }}
            >
              <div style={{ position: 'relative', flex: '1 1 240px', minWidth: '200px' }}>
                <input
                  type="text"
                  value={mappingSearch}
                  onChange={(e) => setMappingSearch(e.target.value)}
                  placeholder="Search employee name, ID, department, or biometric code…"
                  style={{
                    width: '100%',
                    height: '36px',
                    padding: '0 12px 0 34px',
                    borderRadius: '10px',
                    border: '1px solid #CBD5E1',
                    fontSize: '0.82rem',
                    backgroundColor: '#FFFFFF',
                  }}
                />
                <Search size={14} style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)', color: '#94A3B8' }} />
              </div>

              <div
                style={{
                  display: 'inline-flex',
                  padding: '3px',
                  borderRadius: '10px',
                  backgroundColor: '#F1F5F9',
                  gap: '2px',
                }}
              >
                {(
                  [
                    { id: 'ALL', label: `All (${mappings.length})` },
                    { id: 'MAPPED', label: `Mapped (${mappedCount})` },
                    { id: 'UNMAPPED', label: `Unmapped (${Math.max(0, mappings.length - mappedCount)})` },
                  ] as const
                ).map((f) => {
                  const active = mappingStatusFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setMappingStatusFilter(f.id)}
                      style={{
                        height: '30px',
                        padding: '0 10px',
                        borderRadius: '7px',
                        border: 'none',
                        backgroundColor: active ? '#FFFFFF' : 'transparent',
                        color: active ? '#0E7490' : '#64748B',
                        fontSize: '0.74rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        boxShadow: active ? '0 1px 2px rgba(15, 23, 42, 0.06)' : 'none',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={autoMatchLoading}
                onClick={handleLoadAutoMatchPreview}
                style={{
                  height: '36px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '0 14px',
                  borderRadius: '10px',
                  border: '1px solid #0E7490',
                  backgroundColor: '#ECFEFF',
                  color: '#0E7490',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                <Wand2 size={14} />
                {autoMatchLoading ? 'Scanning…' : 'Auto-match'}
              </button>
            </div>

            {/* HR Confirmation Preview for Auto-match */}
            {autoMatchPreview && (
              <div
                style={{
                  margin: '14px 18px 0',
                  backgroundColor: '#FFFFFF',
                  border: '2px solid #0E7490',
                  borderRadius: '14px',
                  padding: '16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                  boxShadow: '0 4px 12px rgba(14, 116, 144, 0.08)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#0F172A', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Wand2 size={16} style={{ color: '#0E7490' }} /> Auto-match Preview — Review &amp; Confirm
                    </div>
                    <div style={{ fontSize: '0.75rem', color: '#475569', marginTop: '3px', lineHeight: 1.4 }}>
                      Suggests machine numbers without leading zeros (e.g., <strong>12 = VRM-012</strong>) for active employees.
                      Nothing is saved until you click <strong>Confirm &amp; Save</strong>. Existing mappings are never overwritten.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAutoMatchPreview(null)}
                    style={{
                      height: '30px',
                      padding: '0 10px',
                      borderRadius: '8px',
                      border: '1px solid #CBD5E1',
                      backgroundColor: '#F8FAFC',
                      color: '#475569',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      fontSize: '0.74rem',
                      fontWeight: 600,
                    }}
                  >
                    <X size={13} /> Close
                  </button>
                </div>

                {/* Preview summary pills */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', fontSize: '0.74rem', fontWeight: 700 }}>
                  <span style={{ padding: '4px 10px', borderRadius: '9999px', backgroundColor: '#DCFCE7', color: '#15803D' }}>
                    Ready to Map: {autoMatchPreview.readyToMap.length}
                  </span>
                  <span style={{ padding: '4px 10px', borderRadius: '9999px', backgroundColor: autoMatchPreview.conflicts.length > 0 ? '#FEF3C7' : '#F1F5F9', color: autoMatchPreview.conflicts.length > 0 ? '#B45309' : '#64748B' }}>
                    Conflicts (Choose Manually): {autoMatchPreview.conflicts.length}
                  </span>
                  <span style={{ padding: '4px 10px', borderRadius: '9999px', backgroundColor: '#ECFEFF', color: '#0E7490' }}>
                    Already Mapped (Protected): {autoMatchPreview.alreadyMapped.length}
                  </span>
                  <span style={{ padding: '4px 10px', borderRadius: '9999px', backgroundColor: '#F1F5F9', color: '#475569' }}>
                    Skipped: {autoMatchPreview.skipped.length}
                  </span>
                </div>

                {/* Section A: Ready to Map */}
                {autoMatchPreview.readyToMap.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0F172A' }}>
                        Suggested Matches ({Object.values(autoMatchSelectedReady).filter(Boolean).length} of {autoMatchPreview.readyToMap.length} selected)
                      </span>
                      <div style={{ display: 'flex', gap: '10px' }}>
                        <button
                          type="button"
                          onClick={() => {
                            const all: Record<string, boolean> = {};
                            for (const r of autoMatchPreview.readyToMap) all[r.employeeId] = true;
                            setAutoMatchSelectedReady(all);
                          }}
                          style={{ fontSize: '0.74rem', fontWeight: 700, color: '#0E7490', background: 'none', border: 'none', cursor: 'pointer' }}
                        >
                          Select all
                        </button>
                        <button
                          type="button"
                          onClick={() => setAutoMatchSelectedReady({})}
                          style={{ fontSize: '0.74rem', fontWeight: 700, color: '#64748B', background: 'none', border: 'none', cursor: 'pointer' }}
                        >
                          Unselect all
                        </button>
                      </div>
                    </div>
                    <div style={{ maxHeight: '220px', overflowY: 'auto', border: '1px solid #E2E8F0', borderRadius: '10px' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                        <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}>
                          <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', textAlign: 'left', color: '#475569' }}>
                            <th style={{ padding: '8px 12px', width: '40px' }}>Use</th>
                            <th style={{ padding: '8px 12px' }}>Machine Code</th>
                            <th style={{ padding: '8px 12px' }}>HRMS Employee</th>
                            <th style={{ padding: '8px 12px' }}>Department</th>
                          </tr>
                        </thead>
                        <tbody>
                          {autoMatchPreview.readyToMap.map((item) => {
                            const checked = Boolean(autoMatchSelectedReady[item.employeeId]);
                            return (
                              <tr
                                key={item.employeeId}
                                style={{
                                  borderBottom: '1px solid #F1F5F9',
                                  backgroundColor: checked ? '#ECFEFF' : '#FFFFFF',
                                }}
                              >
                                <td style={{ padding: '8px 12px' }}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) =>
                                      setAutoMatchSelectedReady((prev) => ({
                                        ...prev,
                                        [item.employeeId]: e.target.checked,
                                      }))
                                    }
                                    style={{ accentColor: '#0E7490', width: '15px', height: '15px' }}
                                  />
                                </td>
                                <td style={{ padding: '8px 12px', whiteSpace: 'nowrap' }}>
                                  <code style={{ padding: '2px 7px', borderRadius: '6px', backgroundColor: '#FFFFFF', border: '1px solid #A5F3FC', color: '#0E7490', fontWeight: 800 }}>
                                    {item.suggestedBiometricCode}
                                  </code>
                                  {item.unmatchedPunchCount > 0 && (
                                    <span style={{ marginLeft: '6px', padding: '1px 6px', borderRadius: '9999px', backgroundColor: '#FEF3C7', color: '#92400E', fontSize: '0.68rem', fontWeight: 700 }}>
                                      {item.unmatchedPunchCount} pending punch{item.unmatchedPunchCount === 1 ? '' : 'es'}
                                    </span>
                                  )}
                                </td>
                                <td style={{ padding: '8px 12px' }}>
                                  <strong>{item.employeeCode}</strong> · {item.fullName}
                                </td>
                                <td style={{ padding: '8px 12px', color: '#64748B' }}>{item.department || 'General'}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Section B: Conflicts — HR MUST CHOOSE (never guesses) */}
                {autoMatchPreview.conflicts.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#92400E', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <AlertTriangle size={14} /> Multiple Employees Match the Same Number — Choose Manually (Not Auto-selected)
                    </div>
                    {autoMatchPreview.conflicts.map((group) => {
                      const chosen = autoMatchConflictChoice[group.suggestedBiometricCode] || '';
                      return (
                        <div
                          key={group.suggestedBiometricCode}
                          style={{
                            backgroundColor: '#FFFBEB',
                            border: '1px solid #FDE68A',
                            borderRadius: '10px',
                            padding: '10px 12px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '6px',
                          }}
                        >
                          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#78350F', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span>
                              Machine Code <code style={{ padding: '2px 7px', borderRadius: '6px', backgroundColor: '#FFFFFF', border: '1px solid #F59E0B', color: '#B45309' }}>{group.suggestedBiometricCode}</code> matches {group.employees.length} active employees:
                            </span>
                            {group.unmatchedPunchCount > 0 && (
                              <span style={{ padding: '1px 7px', borderRadius: '9999px', backgroundColor: '#FEF3C7', color: '#92400E', fontSize: '0.68rem' }}>
                                {group.unmatchedPunchCount} pending punch{group.unmatchedPunchCount === 1 ? '' : 'es'}
                              </span>
                            )}
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', paddingLeft: '4px' }}>
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', fontSize: '0.76rem', color: '#64748B', cursor: 'pointer' }}>
                              <input
                                type="radio"
                                name={`conflict-${group.suggestedBiometricCode}`}
                                checked={chosen === ''}
                                onChange={() =>
                                  setAutoMatchConflictChoice((prev) => ({
                                    ...prev,
                                    [group.suggestedBiometricCode]: '',
                                  }))
                                }
                                style={{ accentColor: '#0E7490' }}
                              />
                              <em>Do not assign (Skip for now)</em>
                            </label>
                            {group.employees.map((emp) => (
                              <label
                                key={emp.employeeId}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', fontSize: '0.78rem', color: '#0F172A', cursor: 'pointer' }}
                              >
                                <input
                                  type="radio"
                                  name={`conflict-${group.suggestedBiometricCode}`}
                                  checked={chosen === emp.employeeId}
                                  onChange={() =>
                                    setAutoMatchConflictChoice((prev) => ({
                                      ...prev,
                                      [group.suggestedBiometricCode]: emp.employeeId,
                                    }))
                                  }
                                  style={{ accentColor: '#0E7490' }}
                                />
                                <span>
                                  <strong>{emp.employeeCode}</strong> · {emp.fullName}{' '}
                                  <span style={{ color: '#64748B' }}>({emp.department || 'General'})</span>
                                </span>
                              </label>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {autoMatchPreview.readyToMap.length === 0 && autoMatchPreview.conflicts.length === 0 && (
                  <div style={{ padding: '12px', borderRadius: '10px', backgroundColor: '#F8FAFC', color: '#475569', fontSize: '0.78rem', textAlign: 'center' }}>
                    No new unmapped employees to suggest. All eligible active employees are either already mapped or skipped below.
                  </div>
                )}

                {(autoMatchPreview.alreadyMapped.length > 0 || autoMatchPreview.skipped.length > 0) && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowAutoMatchDetails((prev) => !prev)}
                      style={{
                        fontSize: '0.74rem',
                        fontWeight: 700,
                        color: '#0E7490',
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        cursor: 'pointer',
                      }}
                    >
                      {showAutoMatchDetails ? 'Hide' : 'Show'} Already Mapped ({autoMatchPreview.alreadyMapped.length}) &amp; Skipped ({autoMatchPreview.skipped.length}) Details
                    </button>
                    {showAutoMatchDetails && (
                      <div style={{ marginTop: '8px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px' }}>
                        {autoMatchPreview.alreadyMapped.length > 0 && (
                          <div style={{ border: '1px solid #E2E8F0', borderRadius: '10px', padding: '8px 10px', maxHeight: '160px', overflowY: 'auto' }}>
                            <div style={{ fontSize: '0.73rem', fontWeight: 700, color: '#0E7490', marginBottom: '4px' }}>
                              Already Mapped (Protected — Will Not Change)
                            </div>
                            {autoMatchPreview.alreadyMapped.map((m) => (
                              <div key={m.employeeId} style={{ fontSize: '0.73rem', color: '#334155', padding: '2px 0' }}>
                                <code>{m.biometricCode}</code> = <strong>{m.employeeCode}</strong> ({m.fullName})
                              </div>
                            ))}
                          </div>
                        )}
                        {autoMatchPreview.skipped.length > 0 && (
                          <div style={{ border: '1px solid #E2E8F0', borderRadius: '10px', padding: '8px 10px', maxHeight: '160px', overflowY: 'auto' }}>
                            <div style={{ fontSize: '0.73rem', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                              Skipped Employees
                            </div>
                            {autoMatchPreview.skipped.map((s) => (
                              <div key={s.employeeId} style={{ fontSize: '0.73rem', color: '#475569', padding: '2px 0' }}>
                                <strong>{s.employeeCode}</strong> ({s.fullName}) — {s.reason}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', borderTop: '1px solid #E2E8F0', paddingTop: '10px' }}>
                  <button
                    type="button"
                    onClick={() => setAutoMatchPreview(null)}
                    style={{
                      height: '34px',
                      padding: '0 14px',
                      borderRadius: '10px',
                      border: '1px solid #CBD5E1',
                      backgroundColor: '#FFFFFF',
                      color: '#475569',
                      fontSize: '0.78rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={autoMatchApplying || selectedAutoMatchPayload.length === 0}
                    onClick={handleConfirmAutoMatch}
                    style={{
                      height: '34px',
                      padding: '0 16px',
                      borderRadius: '10px',
                      border: 'none',
                      backgroundColor: selectedAutoMatchPayload.length > 0 ? '#0E7490' : '#CBD5E1',
                      color: '#FFFFFF',
                      fontSize: '0.78rem',
                      fontWeight: 700,
                      cursor: selectedAutoMatchPayload.length > 0 ? 'pointer' : 'not-allowed',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                    }}
                  >
                    <CheckCircle2 size={14} />
                    {autoMatchApplying
                      ? 'Saving mappings…'
                      : `Confirm & Save ${selectedAutoMatchPayload.length} Mapping${selectedAutoMatchPayload.length === 1 ? '' : 's'}`}
                  </button>
                </div>
              </div>
            )}

            {/* Employee Mapping Table */}
            <div style={{ overflowX: 'auto', maxHeight: '440px', overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}>
                  <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', textAlign: 'left', color: '#64748B', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                    <th style={{ padding: '11px 18px', fontWeight: 700 }}>Employee</th>
                    <th style={{ padding: '11px 16px', fontWeight: 700, width: '150px' }}>Biometric Code</th>
                    <th style={{ padding: '11px 16px', fontWeight: 700, width: '240px' }}>Allowed Punch Source</th>
                    <th style={{ padding: '11px 18px', fontWeight: 700, textAlign: 'right', width: '100px' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMappings.map((emp) => {
                    const draft = draftMappings[emp.id] || {
                      biometricCode: emp.biometricCode || '',
                      allowedPunchSource: emp.allowedPunchSource || 'BOTH',
                    };
                    const dirty =
                      (draft.biometricCode || '') !== (emp.biometricCode || '') ||
                      draft.allowedPunchSource !== emp.allowedPunchSource;
                    const isMapped = Boolean(emp.biometricCode && emp.biometricCode.trim());
                    return (
                      <tr
                        key={emp.id}
                        style={{
                          borderBottom: '1px solid #F1F5F9',
                          backgroundColor: dirty ? '#ECFEFF' : '#FFFFFF',
                          borderLeft: dirty ? '3px solid #0E7490' : '3px solid transparent',
                        }}
                      >
                        <td style={{ padding: '11px 18px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontWeight: 700, color: '#0F172A' }}>{emp.fullName}</span>
                            {isMapped && (
                              <span
                                style={{
                                  fontSize: '0.68rem',
                                  fontWeight: 700,
                                  padding: '1px 7px',
                                  borderRadius: '9999px',
                                  backgroundColor: '#ECFDF5',
                                  color: '#15803D',
                                }}
                              >
                                Mapped
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: '0.73rem', color: '#64748B', marginTop: '2px' }}>
                            {emp.employeeCode} · {emp.department || 'General'} · {emp.attendanceMethod}
                          </div>
                        </td>
                        <td style={{ padding: '11px 16px' }}>
                          <input
                            type="text"
                            value={draft.biometricCode}
                            placeholder="e.g. 12"
                            onChange={(e) =>
                              setDraftMappings((prev) => ({
                                ...prev,
                                [emp.id]: { ...draft, biometricCode: e.target.value },
                              }))
                            }
                            style={{
                              width: '124px',
                              height: '34px',
                              padding: '0 10px',
                              borderRadius: '8px',
                              border: `1px solid ${dirty ? '#0E7490' : '#CBD5E1'}`,
                              fontSize: '0.82rem',
                              fontWeight: draft.biometricCode ? 600 : 400,
                              backgroundColor: '#FFFFFF',
                            }}
                          />
                        </td>
                        <td style={{ padding: '11px 16px' }}>
                          <select
                            value={draft.allowedPunchSource}
                            onChange={(e) =>
                              setDraftMappings((prev) => ({
                                ...prev,
                                [emp.id]: {
                                  ...draft,
                                  allowedPunchSource: e.target.value as AllowedPunchSource,
                                },
                              }))
                            }
                            style={{
                              width: '215px',
                              height: '34px',
                              padding: '0 10px',
                              borderRadius: '8px',
                              border: '1px solid #CBD5E1',
                              fontSize: '0.8rem',
                              color: '#1E293B',
                              backgroundColor: '#FFFFFF',
                            }}
                          >
                            <option value="BOTH">Both (Mobile + Biometric)</option>
                            <option value="MOBILE_ONLY">Mobile Only</option>
                            <option value="BIOMETRIC_ONLY">Biometric Only</option>
                          </select>
                        </td>
                        <td style={{ padding: '11px 18px', textAlign: 'right' }}>
                          <button
                            type="button"
                            disabled={!dirty || savingEmpId === emp.id}
                            onClick={() => handleSaveMapping(emp)}
                            style={{
                              height: '32px',
                              minWidth: '68px',
                              padding: '0 12px',
                              borderRadius: '8px',
                              border: dirty ? 'none' : '1px solid #E2E8F0',
                              backgroundColor: dirty ? '#0E7490' : '#F8FAFC',
                              color: dirty ? '#FFFFFF' : '#94A3B8',
                              fontSize: '0.76rem',
                              fontWeight: 700,
                              cursor: dirty ? 'pointer' : 'not-allowed',
                            }}
                          >
                            {savingEmpId === emp.id ? 'Saving…' : 'Save'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredMappings.length === 0 && (
                    <tr>
                      <td colSpan={4} style={{ padding: '32px 16px', textAlign: 'center', color: '#64748B', fontSize: '0.82rem' }}>
                        No employees match your filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: HR REVIEW QUEUE */}
      {subTab === 'reviews' && (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: '16px',
            boxShadow: '0 1px 3px rgba(15, 23, 42, 0.03)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              padding: '14px 18px',
              borderBottom: '1px solid #E7ECF3',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '10px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'inline-flex', padding: '3px', borderRadius: '10px', backgroundColor: '#F1F5F9', gap: '2px' }}>
              {(['PENDING', 'ALL'] as const).map((st) => {
                const active = reviewFilter === st;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setReviewFilter(st)}
                    style={{
                      height: '30px',
                      padding: '0 12px',
                      borderRadius: '7px',
                      border: 'none',
                      backgroundColor: active ? '#FFFFFF' : 'transparent',
                      color: active ? '#0E7490' : '#64748B',
                      fontSize: '0.76rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      boxShadow: active ? '0 1px 2px rgba(15, 23, 42, 0.06)' : 'none',
                    }}
                  >
                    {st === 'PENDING' ? 'Pending Review' : 'All History'}
                  </button>
                );
              })}
            </div>
            <span style={{ fontSize: '0.76rem', color: '#64748B', fontWeight: 600 }}>
              {reviews.length} item{reviews.length === 1 ? '' : 's'}
            </span>
          </div>

          <div style={{ padding: '16px 18px' }}>
            {reviews.length === 0 ? (
              <div
                style={{
                  padding: '32px 20px',
                  textAlign: 'center',
                  border: '1px dashed #CBD5E1',
                  borderRadius: '12px',
                  backgroundColor: '#F8FAFC',
                  color: '#64748B',
                  fontSize: '0.82rem',
                }}
              >
                No {reviewFilter === 'PENDING' ? 'pending' : ''} punch reviews found.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {reviews.map((rev) => {
                  const badge = statusBadgeStyle(rev.status);
                  return (
                    <div
                      key={rev.id}
                      style={{
                        border: '1px solid #E2E8F0',
                        borderRadius: '12px',
                        padding: '14px 16px',
                        backgroundColor: '#FAFCFF',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '14px',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ minWidth: '220px', flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <strong style={{ color: '#0F172A', fontSize: '0.86rem' }}>
                            {rev.employeeName} ({rev.employeeCode})
                          </strong>
                          <span
                            style={{
                              padding: '2px 8px',
                              borderRadius: '9999px',
                              fontSize: '0.7rem',
                              fontWeight: 700,
                              backgroundColor: rev.punchSource === 'Biometric' ? '#ECFEFF' : '#EEF2FF',
                              color: rev.punchSource === 'Biometric' ? '#0E7490' : '#4338CA',
                            }}
                          >
                            {rev.punchSource}
                          </span>
                          <span
                            style={{
                              padding: '2px 8px',
                              borderRadius: '9999px',
                              fontSize: '0.7rem',
                              fontWeight: 700,
                              backgroundColor: badge.bg,
                              color: badge.color,
                            }}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.76rem', color: '#475569', marginTop: '5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <Clock size={12} /> Shift Date: <strong>{rev.shiftDate}</strong> · Punch Time:{' '}
                          <strong>{formatIstDateTime(rev.punchTime)}</strong>
                        </div>
                        <div style={{ fontSize: '0.76rem', color: '#B45309', marginTop: '4px', fontWeight: 500 }}>
                          {rev.reviewReason}
                        </div>
                      </div>

                      {rev.status === 'PENDING' && (
                        <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
                          <button
                            type="button"
                            disabled={resolvingId === rev.id}
                            onClick={() => handleResolveReview(rev, 'APPROVE')}
                            style={{
                              height: '34px',
                              padding: '0 13px',
                              borderRadius: '8px',
                              border: 'none',
                              backgroundColor: '#16A34A',
                              color: '#FFFFFF',
                              fontSize: '0.76rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '5px',
                            }}
                          >
                            <CheckCircle2 size={13} /> Approve
                          </button>
                          <button
                            type="button"
                            disabled={resolvingId === rev.id}
                            onClick={() => handleResolveReview(rev, 'DISMISS')}
                            style={{
                              height: '34px',
                              padding: '0 13px',
                              borderRadius: '8px',
                              border: '1px solid #CBD5E1',
                              backgroundColor: '#FFFFFF',
                              color: '#475569',
                              fontSize: '0.76rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '5px',
                            }}
                          >
                            <XCircle size={13} /> Dismiss
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: RAW & SKIPPED (PROTECTED) PUNCH LOGS */}
      {subTab === 'logs' && (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: '16px',
            boxShadow: '0 1px 3px rgba(15, 23, 42, 0.03)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              padding: '14px 18px',
              borderBottom: '1px solid #E7ECF3',
              display: 'flex',
              gap: '10px',
              flexWrap: 'wrap',
              alignItems: 'center',
            }}
          >
            <select
              value={rawStatusFilter}
              onChange={(e) => setRawStatusFilter(e.target.value)}
              style={{
                height: '36px',
                padding: '0 12px',
                borderRadius: '10px',
                border: '1px solid #CBD5E1',
                fontSize: '0.8rem',
                fontWeight: 600,
                color: '#1E293B',
                backgroundColor: '#FFFFFF',
              }}
            >
              <option value="ALL">All Statuses</option>
              <option value="SKIPPED_PROTECTED">Skipped (Protected)</option>
              <option value="UNMATCHED">Unmatched</option>
              <option value="REVIEW_REQUIRED">HR Review Required</option>
              <option value="SKIPPED_BEFORE_START_DATE">Before Sync Start Date</option>
              <option value="SKIPPED_DOUBLE_TAP">Double-Tap Skipped</option>
              <option value="PROCESSED">Processed</option>
            </select>

            <div style={{ position: 'relative', flex: '1 1 220px' }}>
              <input
                type="text"
                value={rawSearch}
                onChange={(e) => setRawSearch(e.target.value)}
                placeholder="Search code, employee, or table…"
                style={{
                  width: '100%',
                  height: '36px',
                  padding: '0 12px 0 34px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '0.8rem',
                  backgroundColor: '#FFFFFF',
                }}
              />
              <Search size={14} style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)', color: '#94A3B8' }} />
            </div>

            <span style={{ fontSize: '0.75rem', color: '#64748B', fontWeight: 600, whiteSpace: 'nowrap' }}>
              Showing {rawPunches.length} record{rawPunches.length === 1 ? '' : 's'}
            </span>
          </div>

          <div style={{ overflowX: 'auto', maxHeight: '440px', overflowY: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
              <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}>
                <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', textAlign: 'left', color: '#64748B', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                  <th style={{ padding: '11px 16px', fontWeight: 700 }}>Punch Time (IST)</th>
                  <th style={{ padding: '11px 16px', fontWeight: 700 }}>Code / Employee</th>
                  <th style={{ padding: '11px 16px', fontWeight: 700 }}>Source Table &amp; ID</th>
                  <th style={{ padding: '11px 16px', fontWeight: 700 }}>Status</th>
                  <th style={{ padding: '11px 16px', fontWeight: 700 }}>Reason</th>
                </tr>
              </thead>
              <tbody>
                {rawPunches.map((p) => {
                  const badge = statusBadgeStyle(p.processingStatus);
                  return (
                    <tr key={p.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                      <td style={{ padding: '11px 16px', whiteSpace: 'nowrap' }}>
                        <div style={{ fontWeight: 700, color: '#0F172A', fontVariantNumeric: 'tabular-nums' }}>{formatIstDateTime(p.punchTime)}</div>
                        <div style={{ fontSize: '0.71rem', color: '#64748B', marginTop: '2px' }}>Shift: {p.shiftDate || p.punchLocalDate}</div>
                      </td>
                      <td style={{ padding: '11px 16px' }}>
                        <div style={{ fontWeight: 700, color: '#0F172A' }}>
                          {p.employeeName ? `${p.employeeName} (${p.employeeCode})` : `Code: ${p.biometricCode}`}
                        </div>
                        {p.employeeName && (
                          <div style={{ fontSize: '0.71rem', color: '#64748B', marginTop: '2px' }}>Bio Code: {p.biometricCode}</div>
                        )}
                      </td>
                      <td style={{ padding: '11px 16px', color: '#475569', whiteSpace: 'nowrap' }}>
                        <code style={{ fontSize: '0.75rem', backgroundColor: '#F1F5F9', padding: '2px 6px', borderRadius: '5px' }}>{p.sourceTable}</code>{' '}
                        <span style={{ fontSize: '0.74rem', color: '#64748B' }}>#{p.sourceLogId}</span>
                      </td>
                      <td style={{ padding: '11px 16px', whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            padding: '3px 9px',
                            borderRadius: '9999px',
                            fontSize: '0.71rem',
                            fontWeight: 700,
                            backgroundColor: badge.bg,
                            color: badge.color,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td style={{ padding: '11px 16px', color: '#475569', lineHeight: 1.4 }}>{p.statusReason || '—'}</td>
                    </tr>
                  );
                })}
                {rawPunches.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ padding: '32px 16px', textAlign: 'center', color: '#64748B', fontSize: '0.82rem' }}>
                      No biometric sync punches recorded for this filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
