import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  Phone,
  PhoneIncoming,
  PhoneOutgoing,
  PhoneMissed,
  PhoneOff,
  RefreshCw,
  Clock,
  CalendarClock,
  AlertCircle,
} from 'lucide-react';
import { callTrackingService, type CallLogItem } from '../../services/callTrackingService';
import { CallRecordingPlayer } from '../call-tracking/CallRecordingPlayer';
import { useHRMS } from '../../context/HRMSContext';
import { isModuleEntitledForUser } from '../../utils/roleAccess';

interface LeadCallHistoryPanelProps {
  leadId: string;
  leadName?: string;
  compact?: boolean;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  if (s === 0) return '0s';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

function formatCallResult(result?: string | null): string {
  switch (result) {
    case 'interested':
      return 'Interested';
    case 'not_interested':
      return 'Not Interested';
    case 'call_back':
      return 'Call Back';
    case 'wrong_number':
      return 'Wrong Number';
    default:
      return '';
  }
}

export const LeadCallHistoryPanel: React.FC<LeadCallHistoryPanelProps> = ({
  leadId,
  compact = false,
}) => {
  const { currentUser } = useHRMS();
  const isCallTrackingEnabled = isModuleEntitledForUser('call_tracking', currentUser);

  const [calls, setCalls] = useState<CallLogItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    if (!leadId || !isCallTrackingEnabled) return;
    setLoading(true);
    setError(null);
    try {
      const res = await callTrackingService.getLeadCallHistory(leadId);
      setCalls(Array.isArray(res.data?.calls) ? res.data.calls : []);
    } catch (err: any) {
      if (err?.code === 'MODULE_NOT_ENABLED' || err?.status === 403) {
        setCalls([]);
        setError(null);
      } else {
        setError(err?.message || 'Unable to load call history for this lead.');
      }
    } finally {
      setLoading(false);
    }
  }, [leadId, isCallTrackingEnabled]);

  useEffect(() => {
    let active = true;
    if (!leadId || !isCallTrackingEnabled) {
      setCalls([]);
      return;
    }
    setLoading(true);
    setError(null);
    callTrackingService
      .getLeadCallHistory(leadId)
      .then((res) => {
        if (!active) return;
        setCalls(Array.isArray(res.data?.calls) ? res.data.calls : []);
      })
      .catch((err: any) => {
        if (!active) return;
        if (err?.code === 'MODULE_NOT_ENABLED' || err?.status === 403) {
          setCalls([]);
          setError(null);
        } else {
          setError(err?.message || 'Unable to load call history for this lead.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [leadId, isCallTrackingEnabled]);

  const stats = useMemo(() => {
    let connected = 0;
    let missed = 0;
    let totalSec = 0;
    for (const c of calls) {
      if ((c.callType === 'incoming' || c.callType === 'outgoing') && c.durationSeconds > 0) {
        connected += 1;
      }
      if (c.callType === 'missed') missed += 1;
      totalSec += Number(c.durationSeconds || 0);
    }
    return { total: calls.length, connected, missed, totalSec };
  }, [calls]);

  if (!isCallTrackingEnabled) {
    return null;
  }

  const renderCallIcon = (type: CallLogItem['callType']) => {
    switch (type) {
      case 'incoming':
        return <PhoneIncoming size={13} color="#0284C7" />;
      case 'outgoing':
        return <PhoneOutgoing size={13} color="#15803D" />;
      case 'missed':
        return <PhoneMissed size={13} color="#DC2626" />;
      case 'rejected':
        return <PhoneOff size={13} color="#D97706" />;
      default:
        return <Phone size={13} color="#0E7490" />;
    }
  };

  return (
    <div
      className="crm-contact-section"
      data-testid="crm-lead-call-history"
      style={compact ? undefined : { marginTop: 0 }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '8px',
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <Phone size={13} color="#0E7490" />
          <span className="crm-contact-section-label" style={{ marginBottom: 0 }}>
            Call History ({stats.total})
          </span>
        </div>
        <button
          type="button"
          onClick={loadHistory}
          disabled={loading}
          title="Refresh call history"
          aria-label="Refresh lead call history"
          style={{
            background: 'none',
            border: 'none',
            color: '#0E7490',
            fontSize: '0.74rem',
            fontWeight: 600,
            cursor: loading ? 'wait' : 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            padding: '2px 4px',
          }}
        >
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Quick KPI chips */}
      {stats.total > 0 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: '6px',
            marginBottom: '10px',
          }}
        >
          <div
            style={{
              backgroundColor: '#F0FDF4',
              border: '1px solid #DCFCE7',
              borderRadius: '8px',
              padding: '6px 8px',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: '0.68rem', color: '#166534', fontWeight: 600 }}>Connected</div>
            <div style={{ fontSize: '0.86rem', color: '#15803D', fontWeight: 800 }}>
              {stats.connected}
            </div>
          </div>
          <div
            style={{
              backgroundColor: '#FEF2F2',
              border: '1px solid #FEE2E2',
              borderRadius: '8px',
              padding: '6px 8px',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: '0.68rem', color: '#991B1B', fontWeight: 600 }}>Missed</div>
            <div style={{ fontSize: '0.86rem', color: '#DC2626', fontWeight: 800 }}>
              {stats.missed}
            </div>
          </div>
          <div
            style={{
              backgroundColor: '#ECFEFF',
              border: '1px solid #CFFAFE',
              borderRadius: '8px',
              padding: '6px 8px',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: '0.68rem', color: '#155E75', fontWeight: 600 }}>Talk Time</div>
            <div style={{ fontSize: '0.84rem', color: '#0E7490', fontWeight: 800 }}>
              {formatDuration(stats.totalSec)}
            </div>
          </div>
        </div>
      )}

      {/* Loading / Error / Empty / List states */}
      {loading && calls.length === 0 ? (
        <div style={{ fontSize: '0.78rem', color: '#64748B', padding: '10px 0' }}>
          Loading call history...
        </div>
      ) : error ? (
        <div
          style={{
            backgroundColor: '#FEF2F2',
            border: '1px solid #FECACA',
            borderRadius: '8px',
            padding: '8px 10px',
            fontSize: '0.76rem',
            color: '#B91C1C',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
            <AlertCircle size={13} />
            {error}
          </span>
          <button
            type="button"
            onClick={loadHistory}
            style={{
              background: '#FFFFFF',
              border: '1px solid #FCA5A5',
              color: '#B91C1C',
              borderRadius: '6px',
              padding: '2px 8px',
              fontSize: '0.72rem',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Retry
          </button>
        </div>
      ) : calls.length === 0 ? (
        <div
          style={{
            backgroundColor: '#F8FAFC',
            border: '1px dashed #CBD5E1',
            borderRadius: '8px',
            padding: '10px 12px',
            fontSize: '0.76rem',
            color: '#64748B',
          }}
        >
          No office SIM calls synced for this lead yet.
        </div>
      ) : (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            maxHeight: compact ? '280px' : '420px',
            overflowY: 'auto',
            paddingRight: '2px',
          }}
        >
          {calls.map((c) => {
            const resultLabel = formatCallResult(c.latestResult);
            return (
              <div
                key={c.id}
                style={{
                  backgroundColor: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                  borderRadius: '10px',
                  padding: '9px 10px',
                  fontSize: '0.76rem',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '6px',
                  }}
                >
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontWeight: 700,
                      color: '#0F172A',
                      textTransform: 'capitalize',
                    }}
                  >
                    {renderCallIcon(c.callType)}
                    <span>{c.callType}</span>
                  </span>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px',
                      fontWeight: 700,
                      color: c.durationSeconds > 0 ? '#0E7490' : '#94A3B8',
                    }}
                  >
                    <Clock size={11} />
                    {formatDuration(c.durationSeconds)}
                  </span>
                </div>

                <div
                  style={{
                    color: '#475569',
                    marginTop: '3px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: '6px',
                    flexWrap: 'wrap',
                  }}
                >
                  <span>
                    {c.employeeName}
                    {c.employeeCode ? ` (${c.employeeCode})` : ''}
                  </span>
                  <span style={{ color: '#64748B', fontSize: '0.71rem' }}>{c.simSlot}</span>
                </div>

                <div style={{ color: '#64748B', fontSize: '0.71rem', marginTop: '2px' }}>
                  {c.startedAtIst}
                </div>

                {(resultLabel || c.latestFollowUpDate) && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: '6px' }}>
                    {resultLabel && (
                      <span
                        style={{
                          backgroundColor: '#ECFEFF',
                          color: '#0E7490',
                          border: '1px solid #A5F3FC',
                          borderRadius: '999px',
                          padding: '1px 7px',
                          fontSize: '0.69rem',
                          fontWeight: 700,
                        }}
                      >
                        {resultLabel}
                      </span>
                    )}
                    {c.latestFollowUpDate && (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '3px',
                          backgroundColor: '#FEF3C7',
                          color: '#B45309',
                          borderRadius: '999px',
                          padding: '1px 7px',
                          fontSize: '0.69rem',
                          fontWeight: 700,
                        }}
                      >
                        <CalendarClock size={10} />
                        Follow-up: {c.latestFollowUpDate.slice(0, 10)}
                      </span>
                    )}
                  </div>
                )}

                {c.latestNote && (
                  <div
                    style={{
                      marginTop: '5px',
                      color: '#334155',
                      backgroundColor: '#FFFFFF',
                      border: '1px solid #E2E8F0',
                      borderRadius: '6px',
                      padding: '4px 7px',
                      fontSize: '0.73rem',
                    }}
                  >
                    {c.latestNote}
                  </div>
                )}

                <div style={{ marginTop: '6px' }}>
                  <CallRecordingPlayer
                    callLogId={c.id}
                    hasRecording={c.hasRecording}
                    recording={c.recording}
                    compact
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
