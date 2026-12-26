import React, { useCallback, useState } from 'react';
import {
  Play,
  Square,
  Volume2,
  Loader2,
  History,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import {
  callTrackingService,
  type CallRecordingAccessLogRecord,
  type CallRecordingSummary,
} from '../../services/callTrackingService';

const API_ORIGIN = (() => {
  const base = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '');
  if (/^https?:\/\//i.test(base)) {
    try {
      return new URL(base).origin;
    } catch {
      return '';
    }
  }
  return '';
})();

function resolveStreamUrl(playUrl: string): string {
  if (/^https?:\/\//i.test(playUrl)) return playUrl;
  return `${API_ORIGIN}${playUrl}`;
}

function formatBytes(bytes: number): string {
  const b = Math.max(0, Number(bytes || 0));
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSec(sec?: number | null): string {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return '—';
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${rem}s` : `${rem}s`;
}

interface CallRecordingPlayerProps {
  callLogId: string;
  hasRecording?: boolean;
  recording?: CallRecordingSummary | null;
  compact?: boolean;
}

export const CallRecordingPlayer: React.FC<CallRecordingPlayerProps> = ({
  callLogId,
  hasRecording,
  recording,
  compact = false,
}) => {
  const [loading, setLoading] = useState(false);
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showLogs, setShowLogs] = useState(false);
  const [logsLoading, setLogsLoading] = useState(false);
  const [accessLogs, setAccessLogs] = useState<CallRecordingAccessLogRecord[]>([]);

  const handlePlay = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await callTrackingService.createRecordingPlayLink(callLogId);
      setStreamUrl(resolveStreamUrl(res.data.playUrl));
      if (showLogs) {
        callTrackingService
          .getRecordingAccessLogs(callLogId)
          .then((r) => setAccessLogs(r.data || []))
          .catch(() => {});
      }
    } catch (err: any) {
      setError(err?.message || 'Recording not available');
      setStreamUrl(null);
    } finally {
      setLoading(false);
    }
  }, [callLogId, showLogs]);

  const handleToggleLogs = useCallback(async () => {
    const next = !showLogs;
    setShowLogs(next);
    if (next) {
      setLogsLoading(true);
      try {
        const res = await callTrackingService.getRecordingAccessLogs(callLogId);
        setAccessLogs(res.data || []);
      } catch {
        setAccessLogs([]);
      } finally {
        setLogsLoading(false);
      }
    }
  }, [callLogId, showLogs]);

  const available = Boolean(hasRecording || recording);

  if (compact) {
    if (!available) {
      return (
        <span
          data-testid={`ct-rec-unavailable-${callLogId}`}
          style={{
            fontSize: '0.75rem',
            color: '#94A3B8',
            whiteSpace: 'nowrap',
          }}
        >
          Recording not available
        </span>
      );
    }

    return (
      <div
        data-testid={`ct-rec-compact-${callLogId}`}
        style={{ display: 'flex', flexDirection: 'column', gap: 5 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {!streamUrl ? (
            <button
              type="button"
              className="ct-btn ct-btn-sm"
              data-testid={`ct-play-recording-btn-${callLogId}`}
              disabled={loading}
              onClick={() => void handlePlay()}
              style={{
                borderColor: '#0E7490',
                color: '#0E7490',
                background: '#ECFEFF',
                fontWeight: 600,
              }}
            >
              {loading ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Play size={12} fill="#0E7490" />
              )}
              <span>{loading ? 'Loading...' : 'Play'}</span>
            </button>
          ) : (
            <button
              type="button"
              className="ct-btn ct-btn-sm"
              onClick={() => setStreamUrl(null)}
              style={{ color: '#475569' }}
            >
              <Square size={11} /> Close
            </button>
          )}
        </div>
        {streamUrl && (
          <audio
            controls
            autoPlay
            preload="metadata"
            src={streamUrl}
            onError={() => setError('Link expired or audio failed to load. Click Play again.')}
            style={{ height: 30, maxWidth: 230 }}
          />
        )}
        {error && (
          <span style={{ fontSize: '0.72rem', color: '#DC2626' }}>{error}</span>
        )}
      </div>
    );
  }

  // Detailed mode (Call Details modal)
  return (
    <div
      data-testid={`ct-rec-detail-${callLogId}`}
      style={{
        padding: '12px 14px',
        borderRadius: 12,
        border: '1px solid #E2E8F0',
        background: '#F8FAFC',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
          <Volume2 size={16} color={available ? '#0E7490' : '#94A3B8'} />
          <strong style={{ fontSize: '0.86rem', color: '#1E293B' }}>
            Call Recording
          </strong>
          {available && (
            <span
              style={{
                fontSize: '0.72rem',
                fontWeight: 600,
                padding: '2px 8px',
                borderRadius: 9999,
                background: '#ECFEFF',
                color: '#0E7490',
              }}
            >
              Private · Short-Lived Link
            </span>
          )}
        </div>

        {available && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="ct-btn ct-btn-sm"
              onClick={() => void handleToggleLogs()}
            >
              <History size={13} />
              <span>{showLogs ? 'Hide Listeners' : 'Who Listened'}</span>
            </button>
            <button
              type="button"
              className="ct-btn ct-btn-primary ct-btn-sm"
              data-testid={`ct-detail-play-btn-${callLogId}`}
              disabled={loading}
              onClick={() => void handlePlay()}
            >
              {loading ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Play size={13} fill="#FFFFFF" />
              )}
              <span>{streamUrl ? 'Reload Link' : 'Play Recording'}</span>
            </button>
          </div>
        )}
      </div>

      {!available ? (
        <div
          style={{
            fontSize: '0.82rem',
            color: '#64748B',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <span>Recording not available</span>
        </div>
      ) : (
        <>
          {recording && (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 14,
                fontSize: '0.76rem',
                color: '#475569',
              }}
            >
              <span>
                File: <strong>{recording.originalFileName}</strong>
              </span>
              <span>
                Duration: <strong>{formatSec(recording.durationSeconds)}</strong>
              </span>
              <span>
                Size: <strong>{formatBytes(recording.fileSizeBytes)}</strong>
              </span>
              <span>
                Uploaded: <strong>{recording.uploadedAtIst}</strong>
              </span>
            </div>
          )}

          {streamUrl && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <audio
                controls
                autoPlay
                preload="metadata"
                src={streamUrl}
                onError={() =>
                  setError('Playback link expired (valid 2 minutes). Click Reload Link to play again.')
                }
                style={{ width: '100%', height: 36 }}
              />
              <span
                style={{
                  fontSize: '0.72rem',
                  color: '#64748B',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <ShieldCheck size={12} color="#0E7490" />
                Playback access is logged for audit compliance. Link expires in 2 minutes.
              </span>
            </div>
          )}

          {error && (
            <div
              style={{
                fontSize: '0.78rem',
                color: '#B91C1C',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              <AlertCircle size={13} /> {error}
            </div>
          )}

          {showLogs && (
            <div
              style={{
                borderTop: '1px solid #E2E8F0',
                paddingTop: 8,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155' }}>
                Playback Audit Log ({accessLogs.length})
              </div>
              {logsLoading ? (
                <span style={{ fontSize: '0.76rem', color: '#64748B' }}>Loading listeners...</span>
              ) : accessLogs.length === 0 ? (
                <span style={{ fontSize: '0.76rem', color: '#64748B' }}>
                  No one has played this recording yet.
                </span>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {accessLogs.map((l) => (
                    <div
                      key={l.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 8,
                        fontSize: '0.75rem',
                        color: '#334155',
                        background: '#FFFFFF',
                        padding: '5px 8px',
                        borderRadius: 6,
                        border: '1px solid #E7ECF3',
                      }}
                    >
                      <span>
                        <strong>{l.accessedByName}</strong>{' '}
                        <span style={{ color: '#64748B' }}>({l.accessedByRole})</span>
                      </span>
                      <span style={{ color: '#64748B' }}>{l.accessedAtIst}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};
