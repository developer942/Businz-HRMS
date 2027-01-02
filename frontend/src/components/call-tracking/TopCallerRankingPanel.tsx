import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Clock,
  Filter,
  Loader2,
  PhoneCall,
  RefreshCw,
  Settings,
  Shield,
  Target,
  Trophy,
} from 'lucide-react';
import {
  callTrackingService,
  type CallRankingPeriod,
  type CallRankingResponse,
  type CallRankingSortBy,
} from '../../services/callTrackingService';

interface TopCallerRankingPanelProps {
  canManageSettings: boolean;
  onOpenSettings: () => void;
}

export const TopCallerRankingPanel: React.FC<TopCallerRankingPanelProps> = ({
  canManageSettings,
  onOpenSettings,
}) => {
  const [period, setPeriod] = useState<CallRankingPeriod>('today');
  const [sortBy, setSortBy] = useState<CallRankingSortBy>('connected_calls');
  const [data, setData] = useState<CallRankingResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadRanking = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await callTrackingService.getTopCallerRanking({ period, sortBy });
      if (!res?.data) {
        throw new Error('Unable to load Top Caller Ranking.');
      }
      setData(res.data);
    } catch (err: any) {
      setError(err?.message || 'Unable to load Top Caller Ranking.');
    } finally {
      setLoading(false);
    }
  }, [period, sortBy]);

  useEffect(() => {
    void loadRanking();
  }, [loadRanking]);

  if (loading && !data) {
    return (
      <div className="ct-state-box" data-testid="ct-ranking-loading">
        <Loader2 size={26} color="#0E7490" className="animate-spin" />
        <p className="ct-state-title">Loading Top Caller Ranking...</p>
        <p className="ct-state-desc">Calculating qualified calls, talk time, and target achievement.</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="ct-state-box" data-testid="ct-ranking-error">
        <AlertTriangle size={26} color="#DC2626" />
        <p className="ct-state-title">Unable to load Top Caller Ranking</p>
        <p className="ct-state-desc">{error}</p>
        <button type="button" className="ct-btn ct-btn-primary ct-btn-sm" onClick={() => void loadRanking()}>
          <RefreshCw size={13} /> Retry
        </button>
      </div>
    );
  }

  if (data && !data.enabled) {
    return (
      <div className="ct-state-box" data-testid="ct-ranking-disabled">
        <Trophy size={28} color="#94A3B8" />
        <p className="ct-state-title">Top Caller Ranking is currently OFF</p>
        <p className="ct-state-desc">
          This feature is turned off by default for every company. The Company CEO can enable it in Call Tracking Settings.
        </p>
        {canManageSettings && (
          <button type="button" className="ct-btn ct-btn-primary ct-btn-sm" onClick={onOpenSettings}>
            <Settings size={14} /> Open Ranking Settings
          </button>
        )}
      </div>
    );
  }

  if (!data) return null;

  const isOwnOnly = data.visibilityMode === 'employee_own_only';
  const medalColor = (rank: number) => {
    if (rank === 1) return { bg: '#FEF3C7', color: '#B45309', border: '#FDE68A' };
    if (rank === 2) return { bg: '#F1F5F9', color: '#475569', border: '#CBD5E1' };
    if (rank === 3) return { bg: '#FFEDD5', color: '#C2410C', border: '#FED7AA' };
    return { bg: '#F8FAFC', color: '#64748B', border: '#E2E8F0' };
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }} data-testid="ct-ranking-panel">
      {/* Period & Sort Bar */}
      <div className="ct-card" style={{ padding: '14px 18px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#64748B' }}>Period:</span>
            {(
              [
                { id: 'today', label: 'Today' },
                { id: 'week', label: 'This Week' },
                { id: 'month', label: 'This Month' },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                className={`ct-preset-btn ${period === p.id ? 'active' : ''}`}
                onClick={() => setPeriod(p.id)}
                data-testid={`ct-ranking-period-${p.id}`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#64748B' }}>Rank By:</span>
            {(
              [
                { id: 'connected_calls', label: 'Connected Calls', icon: PhoneCall },
                { id: 'talk_time', label: 'Talk Time', icon: Clock },
                { id: 'target_pct', label: 'Target %', icon: Target },
              ] as const
            ).map((s) => {
              const Icon = s.icon;
              return (
                <button
                  key={s.id}
                  type="button"
                  className={`ct-preset-btn ${sortBy === s.id ? 'active' : ''}`}
                  onClick={() => setSortBy(s.id)}
                  data-testid={`ct-ranking-sort-${s.id}`}
                >
                  <Icon size={12} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                  {s.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Active Anti-Gaming Rules Info Bar */}
        <div
          style={{
            marginTop: 12,
            paddingTop: 10,
            borderTop: '1px solid #F1F5F9',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: '0.78rem',
            color: '#475569',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <Filter size={13} color="#0E7490" />
            <span>
              <strong>{data.dateFromDisplay}</strong> to <strong>{data.dateToDisplay}</strong> ({data.workingDaysInPeriod} working day{data.workingDaysInPeriod === 1 ? '' : 's'})
            </span>
            <span>·</span>
            <span>Minimum duration: <strong>{data.filterStats.minDurationSeconds}s</strong></span>
            <span>·</span>
            <span>
              Same-day repeat numbers:{' '}
              <strong>{data.filterStats.excludeRepeatSameDay ? 'Excluded' : 'Included'}</strong>
            </span>
          </div>
          <div style={{ color: '#64748B' }}>
            Filtered out: <strong>{data.filterStats.totalExcludedShortCalls}</strong> short ·{' '}
            <strong>{data.filterStats.totalExcludedRepeatCalls}</strong> repeat
          </div>
        </div>
      </div>

      {/* Personal Rank Highlight Card */}
      {data.myRank && (
        <div
          className="ct-card"
          style={{
            background: 'linear-gradient(135deg, #ECFEFF 0%, #FFFFFF 100%)',
            borderColor: '#A5F3FC',
          }}
          data-testid="ct-my-rank-card"
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 14,
                  background: '#0E7490',
                  color: '#FFFFFF',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '1.15rem',
                  fontWeight: 800,
                }}
              >
                #{data.myRank.rank}
              </div>
              <div>
                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#0E7490', textTransform: 'uppercase' }}>
                  Your Rank {data.totalRanked > 0 ? `(out of ${data.totalRanked})` : ''}
                </div>
                <div style={{ fontSize: '1.05rem', fontWeight: 700, color: '#0F172A' }}>
                  {data.myRank.employeeName}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, fontSize: '0.86rem' }}>
              <div>
                <div style={{ fontSize: '0.72rem', color: '#64748B' }}>Qualified Connected</div>
                <strong style={{ fontSize: '1.05rem', color: '#0F172A' }}>{data.myRank.connectedCalls}</strong>
              </div>
              <div>
                <div style={{ fontSize: '0.72rem', color: '#64748B' }}>Talk Time</div>
                <strong style={{ fontSize: '1.05rem', color: '#0F172A' }}>{data.myRank.talkTimeFormatted}</strong>
              </div>
              <div>
                <div style={{ fontSize: '0.72rem', color: '#64748B' }}>Target %</div>
                <strong style={{ fontSize: '1.05rem', color: '#0E7490' }}>
                  {data.myRank.targetAchievementPct}% ({data.myRank.connectedCalls}/{data.myRank.periodTarget})
                </strong>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Own-Only Notice OR Full Leaderboard Table */}
      {isOwnOnly ? (
        <div className="ct-card" data-testid="ct-ranking-own-only-notice">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: '#475569', fontSize: '0.86rem' }}>
            <Shield size={18} color="#0E7490" style={{ flexShrink: 0 }} />
            <span>
              {data.myRank
                ? 'Your company is configured to show your personal rank only.'
                : 'No qualifying connected calls found for you in this period yet. Your company shows personal rank only.'}
            </span>
          </div>
        </div>
      ) : (
        <div className="ct-card" data-testid="ct-ranking-table-card">
          <div className="ct-card-header">
            <div>
              <h3 className="ct-card-title">
                <Trophy size={16} color="#0E7490" style={{ marginRight: 6, verticalAlign: 'middle' }} />
                Top Caller Leaderboard
              </h3>
              <p className="ct-card-subtitle">
                {data.visibilityMode === 'team_full'
                  ? 'Showing rankings for your own team only.'
                  : 'Showing ranked callers by qualified connected calls, talk time, and target achievement.'}
              </p>
            </div>
            <button type="button" className="ct-btn ct-btn-sm" onClick={() => void loadRanking()} disabled={loading}>
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
            </button>
          </div>

          {data.rankings.length === 0 ? (
            <div className="ct-state-box" style={{ border: 'none' }}>
              <Award size={26} color="#94A3B8" />
              <p className="ct-state-title">No qualifying calls in this period</p>
              <p className="ct-state-desc">
                Calls shorter than {data.filterStats.minDurationSeconds}s and repeated same-day calls are excluded automatically.
              </p>
            </div>
          ) : (
            <div className="ct-table-wrap">
              <table className="ct-table">
                <thead>
                  <tr>
                    <th>Rank</th>
                    <th>Employee</th>
                    <th>Qualified Connected</th>
                    <th>Talk Time</th>
                    <th>Target vs Actual</th>
                    <th>Excluded (Short / Repeat)</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rankings.map((entry) => {
                    const m = medalColor(entry.rank);
                    return (
                      <tr
                        key={entry.employeeId}
                        style={entry.isCurrentUser ? { background: '#ECFEFF' } : undefined}
                      >
                        <td>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              minWidth: 32,
                              height: 26,
                              padding: '0 8px',
                              borderRadius: 9999,
                              fontWeight: 800,
                              fontSize: '0.8rem',
                              background: m.bg,
                              color: m.color,
                              border: `1px solid ${m.border}`,
                            }}
                          >
                            #{entry.rank}
                          </span>
                        </td>
                        <td>
                          <div style={{ fontWeight: 700, color: '#1E293B' }}>
                            {entry.employeeName}{' '}
                            {entry.isCurrentUser && (
                              <span className="ct-scope-badge" style={{ marginLeft: 4 }}>You</span>
                            )}
                          </div>
                          <div style={{ fontSize: '0.75rem', color: '#64748B' }}>
                            {entry.employeeCode || '—'} · {entry.department}
                          </div>
                        </td>
                        <td>
                          <strong style={{ fontSize: '0.96rem', color: '#0F172A' }}>{entry.connectedCalls}</strong>
                        </td>
                        <td style={{ fontWeight: 600, color: '#334155' }}>{entry.talkTimeFormatted}</td>
                        <td style={{ minWidth: 150 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', marginBottom: 4 }}>
                            <span>
                              {entry.connectedCalls} / {entry.periodTarget}
                            </span>
                            <strong style={{ color: '#0E7490' }}>{entry.targetAchievementPct}%</strong>
                          </div>
                          <div style={{ height: 6, borderRadius: 9999, background: '#E2E8F0', overflow: 'hidden' }}>
                            <div
                              style={{
                                height: '100%',
                                width: `${Math.min(100, entry.targetAchievementPct)}%`,
                                background: entry.targetAchievementPct >= 100 ? '#22C55E' : '#0E7490',
                              }}
                            />
                          </div>
                        </td>
                        <td style={{ fontSize: '0.8rem', color: '#64748B' }}>
                          {entry.excludedShortCalls} short · {entry.excludedRepeatCalls} repeat
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
