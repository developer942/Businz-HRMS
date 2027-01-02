import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw, Trophy, Users } from 'lucide-react';
import {
  callTrackingService,
  type CallRankingEmployeeVisibility,
  type CallRankingSettings,
} from '../../services/callTrackingService';

interface RankingSettingsPanelProps {
  onNotice: (type: 'success' | 'error', text: string) => void;
  onSettingsChanged?: (settings: CallRankingSettings) => void;
}

export const RankingSettingsPanel: React.FC<RankingSettingsPanelProps> = ({
  onNotice,
  onSettingsChanged,
}) => {
  const [settings, setSettings] = useState<CallRankingSettings | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);

  const onSettingsChangedRef = useRef(onSettingsChanged);
  onSettingsChangedRef.current = onSettingsChanged;
  const requestSeqRef = useRef(0);

  const loadSettings = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await callTrackingService.getRankingSettings();
      if (seq !== requestSeqRef.current) return;
      if (!res?.data) {
        throw new Error('Unable to load Top Caller Ranking settings.');
      }
      setSettings(res.data);
      onSettingsChangedRef.current?.(res.data);
    } catch (err: any) {
      if (seq !== requestSeqRef.current) return;
      setError(err?.message || 'Unable to load Top Caller Ranking settings.');
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadSettings();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [loadSettings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const res = await callTrackingService.updateRankingSettings({
        enabled: settings.enabled,
        minDurationSeconds: Math.max(0, Math.min(3600, Number(settings.minDurationSeconds) || 0)),
        excludeRepeatSameDay: settings.excludeRepeatSameDay,
        employeeVisibility: settings.employeeVisibility,
      });
      setSettings(res.data);
      onSettingsChangedRef.current?.(res.data);
      onNotice('success', 'Top Caller Ranking settings saved.');
    } catch (err: any) {
      onNotice('error', err?.message || 'Could not save Top Caller Ranking settings.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="ct-card" data-testid="ct-ranking-settings-loading">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: '#64748B', fontSize: '0.88rem' }}>
          <Loader2 size={18} className="animate-spin" color="#0E7490" />
          Loading Top Caller Ranking settings...
        </div>
      </div>
    );
  }

  if (error || !settings) {
    return (
      <div className="ct-card" data-testid="ct-ranking-settings-error">
        <div className="ct-card-header" style={{ marginBottom: 10 }}>
          <div>
            <h3 className="ct-card-title">Top Caller Ranking Settings (CEO Only)</h3>
            <p className="ct-card-subtitle">
              Control leaderboard visibility, minimum connected call duration, and duplicate-number protection (OFF by default).
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#DC2626', fontSize: '0.88rem' }}>
            <AlertTriangle size={18} />
            <span>{error || 'Unable to load Top Caller Ranking settings.'}</span>
          </div>
          <button
            type="button"
            className="ct-btn ct-btn-sm"
            onClick={() => void loadSettings()}
            data-testid="ct-ranking-settings-retry-btn"
          >
            <RefreshCw size={13} /> Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="ct-card" onSubmit={handleSave} data-testid="ct-ranking-settings-panel">
      <div className="ct-card-header">
        <div>
          <h3 className="ct-card-title">Top Caller Ranking Settings (CEO Only)</h3>
          <p className="ct-card-subtitle">
            Control leaderboard visibility, minimum connected call duration, and duplicate-number protection (OFF by default).
          </p>
        </div>
      </div>

      <div className="ct-toggle-grid">
        <div className="ct-toggle-row">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <span className="ct-kpi-icon" style={{ background: '#FEF3C7', color: '#B45309' }}>
              <Trophy size={16} />
            </span>
            <div>
              <div style={{ fontWeight: 700, fontSize: '0.9rem', color: '#1E293B' }}>Enable Top Caller Ranking</div>
              <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: 2 }}>
                Show Today / Week / Month ranking tab by connected calls, talk time, and target %.
              </div>
            </div>
          </div>
          <label className="ct-switch" aria-label="Enable Top Caller Ranking">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })}
              data-testid="ct-ranking-enable-toggle"
            />
            <span className="ct-switch-slider" />
          </label>
        </div>

        <div className="ct-toggle-row">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <span className="ct-kpi-icon" style={{ background: '#ECFEFF', color: '#0E7490' }}>
              <Users size={16} />
            </span>
            <div>
              <div style={{ fontWeight: 700, fontSize: '0.9rem', color: '#1E293B' }}>Exclude Same-Day Repeat Calls</div>
              <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: 2 }}>
                Count at most one qualifying call per customer number per employee per day.
              </div>
            </div>
          </div>
          <label className="ct-switch" aria-label="Exclude repeated calls to same number on same day">
            <input
              type="checkbox"
              checked={settings.excludeRepeatSameDay}
              onChange={(e) => setSettings({ ...settings, excludeRepeatSameDay: e.target.checked })}
              data-testid="ct-ranking-dedupe-toggle"
            />
            <span className="ct-switch-slider" />
          </label>
        </div>
      </div>

      <div className="ct-form-grid" style={{ marginTop: 14 }}>
        <div className="ct-field">
          <label htmlFor="ct-ranking-min-sec">Minimum Call Duration (seconds, default 10)</label>
          <input
            id="ct-ranking-min-sec"
            type="number"
            min={0}
            max={3600}
            className="ct-input"
            value={settings.minDurationSeconds}
            onChange={(e) =>
              setSettings({ ...settings, minDurationSeconds: Number(e.target.value) })
            }
            required
            data-testid="ct-ranking-min-duration-input"
          />
          <div style={{ fontSize: '0.75rem', color: '#64748B', marginTop: 4 }}>
            Connected calls shorter than {settings.minDurationSeconds}s are ignored in ranking.
          </div>
        </div>

        <div className="ct-field">
          <label htmlFor="ct-ranking-visibility">What Employees Can See</label>
          <select
            id="ct-ranking-visibility"
            className="ct-select"
            value={settings.employeeVisibility}
            onChange={(e) =>
              setSettings({
                ...settings,
                employeeVisibility: e.target.value as CallRankingEmployeeVisibility,
              })
            }
            data-testid="ct-ranking-visibility-select"
          >
            <option value="own_only">Own rank only (recommended for privacy)</option>
            <option value="full_ranking">Full company ranking leaderboard</option>
          </select>
          <div style={{ fontSize: '0.75rem', color: '#64748B', marginTop: 4 }}>
            CEO/HR always see full company ranking; Managers always see their own team ranking.
          </div>
        </div>
      </div>

      <div style={{ marginTop: 16, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <button
          type="submit"
          className="ct-btn ct-btn-primary"
          disabled={saving}
          data-testid="ct-ranking-save-btn"
        >
          {saving ? 'Saving...' : 'Save Ranking Settings'}
        </button>
        {settings.updatedByName && (
          <span style={{ fontSize: '0.78rem', color: '#64748B' }}>
            Last updated by {settings.updatedByName}
          </span>
        )}
      </div>
    </form>
  );
};
