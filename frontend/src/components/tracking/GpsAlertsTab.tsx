import React, { useState, useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  Clock,
  MapPin,
  Search,
  Check,
  History,
  ChevronDown,
  ChevronUp,
  Smartphone,
  Globe,
} from 'lucide-react';
import { useHRMS } from '../../context/HRMSContext';
import { TrackingAlert } from '../../types/tracking';
import { StandardTablePagination } from '../common/StandardTablePagination';
import {
  countUniqueOpenAlerts,
  formatTrackingSourceLabel,
} from '../../services/trackingEngine';

function formatClockWithSeconds(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

function formatDurationBadge(alt: TrackingAlert): string {
  if (typeof alt.durationMinutes === 'number' && alt.durationMinutes > 0) {
    return `${alt.durationMinutes} min${alt.durationMinutes === 1 ? '' : 's'}`;
  }
  const startMs = Date.parse(alt.issueStartTime || '');
  const endMs = alt.status === 'Resolved' && alt.issueEndTime
    ? Date.parse(alt.issueEndTime)
    : Date.parse(alt.lastSeenAt || alt.issueStartTime || '');
  if (!Number.isNaN(startMs) && !Number.isNaN(endMs)) {
    const secs = Math.max(0, Math.round((endMs - startMs) / 1000));
    if (secs < 60) return `${secs}s`;
    const mins = Math.round(secs / 60);
    return `${mins} min${mins === 1 ? '' : 's'}`;
  }
  return '—';
}

export const GpsAlertsTab: React.FC = () => {
  const { trackingAlerts, resolveTrackingAlert } = useHRMS();

  const [filterType, setFilterType] = useState<'All' | 'Active' | 'Offline' | 'Weak' | 'Permission' | 'Resolved'>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [expandedAlertIds, setExpandedAlertIds] = useState<Record<string, boolean>>({});

  // Pagination (Strictly [5, 10])
  const [pageSize, setPageSize] = useState<number>(10);
  const [currentPage, setCurrentPage] = useState<number>(1);

  const toggleHistory = (alertId: string) => {
    setExpandedAlertIds((prev) => ({ ...prev, [alertId]: !prev[alertId] }));
  };

  // Compute 5 Operational Summary Counts (Active Issues strictly counts unique open alerts)
  const activeCount = useMemo(() => countUniqueOpenAlerts(trackingAlerts), [trackingAlerts]);
  const offlineCount = trackingAlerts.filter(
    (a) =>
      a.alertType.includes('Offline') ||
      a.alertType.includes('Lost') ||
      a.alertType.includes('Dropout') ||
      a.alertType.includes('No Location') ||
      a.cause === 'fix_timeout'
  ).length;
  const weakSignalCount = trackingAlerts.filter(
    (a) =>
      a.alertType.includes('Weak') ||
      a.alertType.includes('Accuracy') ||
      a.alertType.includes('Delay') ||
      a.alertType.includes('Stale') ||
      a.cause === 'low_accuracy'
  ).length;
  const permissionCount = trackingAlerts.filter(
    (a) =>
      a.alertType.includes('Permission') ||
      a.alertType.includes('Revoked') ||
      a.alertType.includes('Disabled') ||
      a.cause === 'permission_denied' ||
      a.cause === 'gps_disabled'
  ).length;
  const resolvedCount = trackingAlerts.filter((a) => a.status === 'Resolved').length;

  const filteredAlerts = useMemo(() => {
    return trackingAlerts.filter((alt) => {
      const q = searchQuery.toLowerCase().trim();
      const matchSearch =
        !q ||
        alt.employeeName.toLowerCase().includes(q) ||
        (alt.employeeId || '').toLowerCase().includes(q) ||
        alt.department.toLowerCase().includes(q) ||
        alt.alertType.toLowerCase().includes(q) ||
        (alt.causeMessage || '').toLowerCase().includes(q) ||
        formatTrackingSourceLabel(alt.trackingSource).toLowerCase().includes(q) ||
        (alt.lastKnownLocation && alt.lastKnownLocation.toLowerCase().includes(q));

      const matchType =
        filterType === 'All'
          ? true
          : filterType === 'Active'
          ? alt.status === 'Open'
          : filterType === 'Resolved'
          ? alt.status === 'Resolved'
          : filterType === 'Offline'
          ? alt.alertType.includes('Offline') ||
            alt.alertType.includes('Lost') ||
            alt.alertType.includes('Dropout') ||
            alt.alertType.includes('No Location') ||
            alt.cause === 'fix_timeout'
          : filterType === 'Weak'
          ? alt.alertType.includes('Weak') ||
            alt.alertType.includes('Accuracy') ||
            alt.alertType.includes('Delay') ||
            alt.alertType.includes('Stale') ||
            alt.cause === 'low_accuracy'
          : filterType === 'Permission'
          ? alt.alertType.includes('Permission') ||
            alt.alertType.includes('Revoked') ||
            alt.alertType.includes('Disabled') ||
            alt.cause === 'permission_denied' ||
            alt.cause === 'gps_disabled'
          : true;

      return matchSearch && matchType;
    });
  }, [trackingAlerts, searchQuery, filterType]);

  const paginatedAlerts = useMemo(() => {
    if (typeof window !== 'undefined' && window.innerWidth <= 1024) {
      return filteredAlerts;
    }
    const start = (currentPage - 1) * pageSize;
    return filteredAlerts.slice(start, start + pageSize);
  }, [filteredAlerts, currentPage, pageSize]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Header */}
      <div>
        <h2 style={{ fontSize: '1.4rem', fontWeight: 800, color: '#0B1A2D', margin: 0 }}>
          GPS Signal & Telemetry Alerts
        </h2>
      </div>

      {/* 5 Summary KPI Count Pills (Clickable to Filter) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px' }}>
        {/* Metric 1: Active Issues (Unique Open Alerts) */}
        <div
          onClick={() => {
            setFilterType((prev) => (prev === 'Active' ? 'All' : 'Active'));
            setCurrentPage(1);
          }}
          title="Click to filter unique open GPS alerts"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '14px',
            padding: '14px 16px',
            border: filterType === 'Active' ? '2px solid #EF4444' : '1px solid #E7ECF3',
            cursor: 'pointer',
            transition: 'all 0.15s ease',
          }}
          onMouseEnter={(e) => (e.currentTarget.style.transform = 'translateY(-1px)')}
          onMouseLeave={(e) => (e.currentTarget.style.transform = 'translateY(0)')}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 650, color: '#64748B' }}>Unique Open Alerts</span>
            <div style={{ width: '28px', height: '28px', borderRadius: '8px', backgroundColor: activeCount > 0 ? '#FEE2E2' : '#F1F5F9', color: activeCount > 0 ? '#EF4444' : '#64748B', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <AlertTriangle size={15} />
            </div>
          </div>
          <div style={{ fontSize: '1.45rem', fontWeight: 800, color: activeCount > 0 ? '#EF4444' : '#0F172A' }}>
            {activeCount}
          </div>
          <div style={{ fontSize: '0.7rem', color: activeCount > 0 ? '#EF4444' : '#10B981', fontWeight: 600, marginTop: '2px' }}>
            {activeCount > 0 ? 'Requires Action' : 'All Clear'}
          </div>
        </div>

        {/* Metric 2: GPS Offline / Timeouts */}
        <div
          onClick={() => {
            setFilterType((prev) => (prev === 'Offline' ? 'All' : 'Offline'));
            setCurrentPage(1);
          }}
          title="Click to filter offline dropouts and fix timeouts"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '14px',
            padding: '14px 16px',
            border: filterType === 'Offline' ? '2px solid #D97706' : '1px solid #E7ECF3',
            cursor: 'pointer',
            transition: 'all 0.15s ease',
          }}
          onMouseEnter={(e) => (e.currentTarget.style.transform = 'translateY(-1px)')}
          onMouseLeave={(e) => (e.currentTarget.style.transform = 'translateY(0)')}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 650, color: '#64748B' }}>GPS Offline</span>
            <div style={{ width: '28px', height: '28px', borderRadius: '8px', backgroundColor: '#FEF3C7', color: '#D97706', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Clock size={15} />
            </div>
          </div>
          <div style={{ fontSize: '1.45rem', fontWeight: 800, color: '#0F172A' }}>
            {offlineCount}
          </div>
          <div style={{ fontSize: '0.7rem', color: '#64748B', fontWeight: 600, marginTop: '2px' }}>
            Signal Dropouts
          </div>
        </div>

        {/* Metric 3: Weak Signal */}
        <div
          onClick={() => {
            setFilterType((prev) => (prev === 'Weak' ? 'All' : 'Weak'));
            setCurrentPage(1);
          }}
          title="Click to filter weak signal/accuracy alerts"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '14px',
            padding: '14px 16px',
            border: filterType === 'Weak' ? '2px solid #F59E0B' : '1px solid #E7ECF3',
            cursor: 'pointer',
            transition: 'all 0.15s ease',
          }}
          onMouseEnter={(e) => (e.currentTarget.style.transform = 'translateY(-1px)')}
          onMouseLeave={(e) => (e.currentTarget.style.transform = 'translateY(0)')}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 650, color: '#64748B' }}>Weak Signal</span>
            <div style={{ width: '28px', height: '28px', borderRadius: '8px', backgroundColor: '#FFFBEB', color: '#B45309', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <ShieldAlert size={15} />
            </div>
          </div>
          <div style={{ fontSize: '1.45rem', fontWeight: 800, color: '#0F172A' }}>
            {weakSignalCount}
          </div>
          <div style={{ fontSize: '0.7rem', color: '#64748B', fontWeight: 600, marginTop: '2px' }}>
            Low Accuracy / Delay
          </div>
        </div>

        {/* Metric 4: Permission Issues */}
        <div
          onClick={() => {
            setFilterType((prev) => (prev === 'Permission' ? 'All' : 'Permission'));
            setCurrentPage(1);
          }}
          title="Click to filter permission revocations and GPS disabled alerts"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '14px',
            padding: '14px 16px',
            border: filterType === 'Permission' ? '2px solid #DC2626' : '1px solid #E7ECF3',
            cursor: 'pointer',
            transition: 'all 0.15s ease',
          }}
          onMouseEnter={(e) => (e.currentTarget.style.transform = 'translateY(-1px)')}
          onMouseLeave={(e) => (e.currentTarget.style.transform = 'translateY(0)')}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 650, color: '#64748B' }}>Permission Drops</span>
            <div style={{ width: '28px', height: '28px', borderRadius: '8px', backgroundColor: '#FEE2E2', color: '#DC2626', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <MapPin size={15} />
            </div>
          </div>
          <div style={{ fontSize: '1.45rem', fontWeight: 800, color: '#0F172A' }}>
            {permissionCount}
          </div>
          <div style={{ fontSize: '0.7rem', color: '#64748B', fontWeight: 600, marginTop: '2px' }}>
            Denied / Location Off
          </div>
        </div>

        {/* Metric 5: Resolved Issues */}
        <div
          onClick={() => {
            setFilterType((prev) => (prev === 'Resolved' ? 'All' : 'Resolved'));
            setCurrentPage(1);
          }}
          title="Click to filter resolved issues"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '14px',
            padding: '14px 16px',
            border: filterType === 'Resolved' ? '2px solid #16A34A' : '1px solid #E7ECF3',
            cursor: 'pointer',
            transition: 'all 0.15s ease',
          }}
          onMouseEnter={(e) => (e.currentTarget.style.transform = 'translateY(-1px)')}
          onMouseLeave={(e) => (e.currentTarget.style.transform = 'translateY(0)')}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 650, color: '#64748B' }}>Resolved Issues</span>
            <div style={{ width: '28px', height: '28px', borderRadius: '8px', backgroundColor: '#DCFCE7', color: '#16A34A', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <CheckCircle2 size={15} />
            </div>
          </div>
          <div style={{ fontSize: '1.45rem', fontWeight: 800, color: '#16A34A' }}>
            {resolvedCount}
          </div>
          <div style={{ fontSize: '0.7rem', color: '#16A34A', fontWeight: 600, marginTop: '2px' }}>
            Auto-Recovered & Resolved
          </div>
        </div>
      </div>

      {/* Main Alert Log Table */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '16px',
          border: '1px solid #E7ECF3',
          boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
          overflow: 'hidden',
        }}
      >
        {/* Table Filter Bar */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid #E7ECF3',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px',
            backgroundColor: '#FAFCFE',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              padding: '7px 12px',
              borderRadius: '10px',
              border: '1px solid #CBD5E1',
              backgroundColor: '#FFFFFF',
            }}
          >
            <Search size={15} color="#94A3B8" />
            <input
              type="text"
              placeholder="Search staff, source, cause or location..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              style={{ border: 'none', outline: 'none', fontSize: '0.82rem', width: '250px' }}
            />
          </div>

          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {(['All', 'Active', 'Offline', 'Weak', 'Permission', 'Resolved'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  setFilterType(tab);
                  setCurrentPage(1);
                }}
                style={{
                  padding: '6px 12px',
                  borderRadius: '8px',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: filterType === tab ? '1px solid #0E7490' : '1px solid #CBD5E1',
                  backgroundColor: filterType === tab ? '#0E7490' : '#FFFFFF',
                  color: filterType === tab ? '#FFFFFF' : '#475569',
                  transition: 'all 0.15s ease',
                }}
              >
                {tab === 'Active' ? 'Active Issues' : tab}
              </button>
            ))}
          </div>
        </div>

        {/* Table Content */}
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
            <thead>
              <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', color: '#475569', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                <th style={{ padding: '12px 20px', fontWeight: 700 }}>Employee</th>
                <th style={{ padding: '12px 14px', fontWeight: 700 }}>Alert / Tracker Source</th>
                <th style={{ padding: '12px 14px', fontWeight: 700 }}>Repeats</th>
                <th style={{ padding: '12px 14px', fontWeight: 700 }}>First / Last Seen</th>
                <th style={{ padding: '12px 14px', fontWeight: 700 }}>Last Known Location</th>
                <th style={{ padding: '12px 14px', fontWeight: 700 }}>Duration</th>
                <th style={{ padding: '12px 14px', fontWeight: 700 }}>Status</th>
                <th style={{ padding: '12px 20px', fontWeight: 700, textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {paginatedAlerts.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ padding: '48px 20px', textAlign: 'center', color: '#94A3B8' }}>
                    <div style={{ maxWidth: '300px', margin: '0 auto' }}>
                      <CheckCircle2 size={36} color="#16A34A" style={{ margin: '0 auto 10px auto', display: 'block' }} />
                      <div style={{ fontWeight: 700, color: '#334155', fontSize: '0.94rem' }}>No GPS Alerts</div>
                      <div style={{ fontSize: '0.8rem', color: '#64748B', marginTop: '4px' }}>
                        All tracked devices are reporting valid telemetry without interruptions.
                      </div>
                    </div>
                  </td>
                </tr>
              ) : (
                paginatedAlerts.map((alt) => {
                  const isOpen = alt.status === 'Open';
                  const repeatCount = Math.max(1, Number(alt.repeatCount || 1));
                  const sourceLabel = formatTrackingSourceLabel(alt.trackingSource);
                  const isMobileSource = sourceLabel === 'Android App';
                  const isExpanded = Boolean(expandedAlertIds[alt.id]);
                  const historyEvents = alt.events || [];
                  const firstSeenFormatted = formatClockWithSeconds(alt.issueStartTime);
                  const lastSeenFormatted = formatClockWithSeconds(alt.lastSeenAt || alt.issueStartTime);
                  const hasLaterLastSeen =
                    alt.lastSeenAt &&
                    Math.abs(Date.parse(alt.lastSeenAt) - Date.parse(alt.issueStartTime)) >= 1000;

                  const isSevere =
                    alt.alertType.includes('Permission') ||
                    alt.alertType.includes('Disabled') ||
                    alt.alertType.includes('Offline') ||
                    alt.cause === 'permission_denied' ||
                    alt.cause === 'gps_disabled';
                  const alertBadgeColor = isOpen ? (isSevere ? '#DC2626' : '#D97706') : '#16A34A';
                  const alertBgColor = isOpen ? (isSevere ? '#FEF2F2' : '#FFFBEB') : '#F0FDF4';

                  return (
                    <React.Fragment key={alt.id}>
                      <tr
                        style={{
                          borderBottom: isExpanded ? 'none' : '1px solid #F1F5F9',
                          backgroundColor: isOpen ? (isSevere ? '#FFF5F5' : '#FFFDF5') : 'transparent',
                          transition: 'background-color 0.15s',
                        }}
                      >
                        {/* Employee */}
                        <td style={{ padding: '14px 20px' }}>
                          <div style={{ fontWeight: 700, color: '#0B1A2D' }}>{alt.employeeName}</div>
                          <div style={{ fontSize: '0.72rem', color: '#64748B' }}>
                            {alt.employeeId} • {alt.department}
                          </div>
                        </td>

                        {/* Alert Type & Source */}
                        <td style={{ padding: '14px 14px', maxWidth: '280px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                fontWeight: 700,
                                color: alertBadgeColor,
                                fontSize: '0.76rem',
                                padding: '3px 8px',
                                borderRadius: '6px',
                                backgroundColor: alertBgColor,
                              }}
                            >
                              <AlertTriangle size={12} />
                              <span>{alt.alertType}</span>
                            </span>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                fontSize: '0.7rem',
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: '9999px',
                                backgroundColor: '#F1F5F9',
                                color: '#334155',
                                border: '1px solid #E2E8F0',
                              }}
                            >
                              {isMobileSource ? <Smartphone size={11} /> : <Globe size={11} />}
                              <span>{sourceLabel}</span>
                            </span>
                          </div>
                          {alt.causeMessage && (
                            <div
                              title={alt.causeMessage}
                              style={{
                                fontSize: '0.73rem',
                                color: '#475569',
                                marginTop: '4px',
                                lineHeight: 1.32,
                                display: '-webkit-box',
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: 'vertical',
                                overflow: 'hidden',
                              }}
                            >
                              {alt.causeMessage}
                            </div>
                          )}
                        </td>

                        {/* Repeat Count */}
                        <td style={{ padding: '14px 14px', whiteSpace: 'nowrap' }}>
                          <span
                            title={`Occurred ${repeatCount} time${repeatCount === 1 ? '' : 's'} during this interruption`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              minWidth: '34px',
                              padding: '3px 9px',
                              borderRadius: '9999px',
                              fontSize: '0.76rem',
                              fontWeight: 800,
                              backgroundColor: repeatCount > 1 ? '#FEE2E2' : '#F1F5F9',
                              color: repeatCount > 1 ? '#B91C1C' : '#334155',
                              border: repeatCount > 1 ? '1px solid #FECACA' : '1px solid #E2E8F0',
                            }}
                          >
                            ×{repeatCount}
                          </span>
                        </td>

                        {/* First / Last Seen */}
                        <td style={{ padding: '14px 14px', whiteSpace: 'nowrap' }}>
                          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0F172A' }}>
                            Last: {lastSeenFormatted}
                          </div>
                          {hasLaterLastSeen && (
                            <div style={{ fontSize: '0.7rem', color: '#64748B', marginTop: '2px' }}>
                              First: {firstSeenFormatted}
                            </div>
                          )}
                        </td>

                        {/* Last Valid Location */}
                        <td style={{ padding: '14px 14px', maxWidth: '200px' }}>
                          <div
                            title={alt.lastKnownLocation || 'Not recorded'}
                            style={{
                              display: '-webkit-box',
                              WebkitLineClamp: 2,
                              WebkitBoxOrient: 'vertical',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              fontSize: '0.8rem',
                              fontWeight: 600,
                              color: '#0B1A2D',
                              lineHeight: 1.35,
                            }}
                          >
                            {alt.lastKnownLocation || '—'}
                          </div>
                        </td>

                        {/* Outage Duration */}
                        <td style={{ padding: '14px 14px', whiteSpace: 'nowrap' }}>
                          <span
                            style={{
                              backgroundColor: isOpen ? '#FEE2E2' : '#F1F5F9',
                              color: isOpen ? '#B91C1C' : '#475569',
                              fontWeight: 700,
                              fontSize: '0.75rem',
                              padding: '3px 8px',
                              borderRadius: '6px',
                            }}
                          >
                            {formatDurationBadge(alt)}
                          </span>
                        </td>

                        {/* Resolution Status */}
                        <td style={{ padding: '14px 14px' }}>
                          <span
                            style={{
                              padding: '3px 10px',
                              borderRadius: '9999px',
                              fontSize: '0.72rem',
                              fontWeight: 750,
                              backgroundColor: isOpen ? '#FEE2E2' : '#DCFCE7',
                              color: isOpen ? '#DC2626' : '#16A34A',
                              border: isOpen ? '1px solid #FECACA' : '1px solid #BBF7D0',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {isOpen ? 'Active Issue' : 'Resolved'}
                          </span>
                          {!isOpen && alt.resolvedReason && (
                            <div style={{ fontSize: '0.69rem', color: '#15803D', marginTop: '3px', fontWeight: 600 }}>
                              {alt.resolvedReason}
                            </div>
                          )}
                        </td>

                        {/* Action + Event History Toggle */}
                        <td style={{ padding: '14px 20px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                            {historyEvents.length > 0 && (
                              <button
                                type="button"
                                onClick={() => toggleHistory(alt.id)}
                                style={{
                                  padding: '5px 9px',
                                  borderRadius: '8px',
                                  border: '1px solid #CBD5E1',
                                  backgroundColor: isExpanded ? '#ECFEFF' : '#FFFFFF',
                                  color: isExpanded ? '#0E7490' : '#475569',
                                  fontSize: '0.74rem',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                }}
                              >
                                <History size={12} />
                                <span>{historyEvents.length}</span>
                                {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                              </button>
                            )}
                            {isOpen ? (
                              <button
                                type="button"
                                onClick={() => resolveTrackingAlert(alt.id)}
                                style={{
                                  padding: '5px 11px',
                                  borderRadius: '8px',
                                  border: 'none',
                                  backgroundColor: '#16A34A',
                                  color: '#FFFFFF',
                                  fontSize: '0.76rem',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                  boxShadow: '0 1px 3px rgba(22, 163, 74, 0.25)',
                                }}
                              >
                                <Check size={12} />
                                <span>Resolve</span>
                              </button>
                            ) : (
                              <span style={{ fontSize: '0.74rem', color: '#94A3B8', fontWeight: 600 }}>
                                {alt.issueEndTime ? formatClockWithSeconds(alt.issueEndTime) : 'Resolved'}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>

                      {/* Expanded Preserved Event History Row */}
                      {isExpanded && historyEvents.length > 0 && (
                        <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0' }}>
                          <td colSpan={8} style={{ padding: '10px 24px 14px 44px' }}>
                            <div style={{ fontSize: '0.74rem', fontWeight: 750, color: '#334155', marginBottom: '6px' }}>
                              Preserved Alert Event History ({historyEvents.length} events)
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                              {historyEvents.map((ev, idx) => {
                                const isRecovery = ev.eventKind !== 'interruption';
                                return (
                                  <div
                                    key={ev.id || idx}
                                    style={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'space-between',
                                      gap: '12px',
                                      padding: '6px 10px',
                                      borderRadius: '8px',
                                      backgroundColor: '#FFFFFF',
                                      border: '1px solid #E2E8F0',
                                      fontSize: '0.74rem',
                                    }}
                                  >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                                      <span
                                        style={{
                                          width: '7px',
                                          height: '7px',
                                          borderRadius: '50%',
                                          backgroundColor: isRecovery ? '#16A34A' : '#EF4444',
                                          flexShrink: 0,
                                        }}
                                      />
                                      <strong style={{ color: isRecovery ? '#15803D' : '#B91C1C', whiteSpace: 'nowrap' }}>
                                        {ev.eventKind === 'auto_resolved'
                                          ? 'Auto-Resolved'
                                          : ev.eventKind === 'manual_resolved'
                                          ? 'Manually Resolved'
                                          : ev.eventKind === 'session_closed'
                                          ? 'Session Ended'
                                          : `Occurrence #${idx + 1}`}
                                      </strong>
                                      <span style={{ color: '#475569', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                        {ev.reason || alt.alertType}
                                      </span>
                                    </div>
                                    <div style={{ color: '#64748B', fontWeight: 600, whiteSpace: 'nowrap' }}>
                                      {formatTrackingSourceLabel(ev.trackingSource)} • {formatClockWithSeconds(ev.occurredAt)}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <StandardTablePagination
          currentPage={currentPage}
          totalEntries={filteredAlerts.length}
          pageSize={pageSize}
          onPageChange={setCurrentPage}
          onPageSizeChange={setPageSize}
          pageSizeOptions={[5, 10]}
        />
      </div>
    </div>
  );
};
