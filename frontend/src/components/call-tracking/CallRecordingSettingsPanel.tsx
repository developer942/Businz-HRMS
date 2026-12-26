import React, { useCallback, useEffect, useState } from 'react';
import { HardDrive, Loader2, Shield, Wifi, Volume2 } from 'lucide-react';
import {
  callTrackingService,
  type CallRecordingSettings,
  type CallRecordingStorageSummary,
} from '../../services/callTrackingService';

interface CallRecordingSettingsPanelProps {
  onNotice?: (type: 'success' | 'error', text: string) => void;
}

function formatStorageBytes(bytes: number): string {
  const b = Math.max(0, Number(bytes || 0));
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const CallRecordingSettingsPanel: React.FC<CallRecordingSettingsPanelProps> = ({
  onNotice,
}) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<CallRecordingSettings | null>(null);
  const [storage, setStorage] = useState<CallRecordingStorageSummary | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await callTrackingService.getRecordingSettings();
      setSettings(res.data.settings);
      setStorage(res.data.storage);
    } catch (err: any) {
      setError(err?.message || 'Unable to load Call Recording Sync settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const res = await callTrackingService.updateRecordingSettings({
        enabled: settings.enabled,
        wifiOnlyDefault: settings.wifiOnlyDefault,
        retentionDays: settings.retentionDays,
      });
      setSettings(res.data.settings);
      setStorage(res.data.storage);
      onNotice?.(
        'success',
        res.data.settings.enabled
          ? 'Call Recording Sync enabled for this company. Employees must still accept separate recording consent and pick their dialer folder.'
          : 'Call Recording Sync turned OFF for this company.'
      );
    } catch (err: any) {
      onNotice?.('error', err?.message || 'Failed to save Call Recording Sync settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ct-card" data-testid="ct-recording-settings-card">
      <div className="ct-card-header">
        <div>
          <h3 className="ct-card-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Volume2 size={17} color="#0E7490" />
            Call Recording Sync (Dialer Folder Only)
          </h3>
          <p className="ct-card-subtitle">
            Uploads only existing audio files recorded by the phone&apos;s own dialer after separate employee consent. The app never records calls and never deletes files from employee phones.
          </p>
        </div>
        <span className={`ct-pill ${settings?.enabled ? 'ct-pill-ok' : 'ct-pill-stale'}`}>
          {settings?.enabled ? 'ON (Opt-In)' : 'OFF by Default'}
        </span>
      </div>

      {loading ? (
        <div className="ct-state-box" style={{ border: 'none', padding: '18px 0' }}>
          <Loader2 size={20} color="#0E7490" className="animate-spin" />
          <p className="ct-state-desc">Loading recording settings...</p>
        </div>
      ) : error || !settings ? (
        <div className="ct-state-box" style={{ border: 'none', padding: '18px 0' }}>
          <p className="ct-state-desc" style={{ color: '#DC2626' }}>
            {error || 'Unable to load settings.'}
          </p>
          <button type="button" className="ct-btn ct-btn-sm" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : (
        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="ct-form-grid">
            <div className="ct-field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  data-testid="ct-recording-enabled-toggle"
                  checked={settings.enabled}
                  onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })}
                  style={{ accentColor: '#0E7490', width: 16, height: 16 }}
                />
                <span>Enable Call Recording Sync for this company</span>
              </label>
              <span style={{ fontSize: '0.75rem', color: '#64748B' }}>
                OFF by default. Employees must also accept separate consent & pick their dialer folder.
              </span>
            </div>

            <div className="ct-field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  data-testid="ct-recording-wifi-toggle"
                  checked={settings.wifiOnlyDefault}
                  onChange={(e) =>
                    setSettings({ ...settings, wifiOnlyDefault: e.target.checked })
                  }
                  style={{ accentColor: '#0E7490', width: 16, height: 16 }}
                />
                <Wifi size={14} color="#0E7490" />
                <span>Wi-Fi only upload by default</span>
              </label>
              <span style={{ fontSize: '0.75rem', color: '#64748B' }}>
                Saves mobile data; recordings queue and upload automatically on Wi-Fi.
              </span>
            </div>

            <div className="ct-field">
              <label>Recording Retention (Days, default 30)</label>
              <input
                type="number"
                min={1}
                max={3650}
                className="ct-input"
                value={settings.retentionDays}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    retentionDays: Math.max(1, Number(e.target.value) || 30),
                  })
                }
                required
              />
            </div>

            <div className="ct-field">
              <label>Auto-Delete Policy</label>
              <div
                style={{
                  height: 38,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '0 10px',
                  borderRadius: 10,
                  background: '#FEF3C7',
                  color: '#92400E',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                }}
              >
                <Shield size={14} />
                Auto-delete OFF (until approved)
              </div>
            </div>
          </div>

          {/* Storage Used Summary */}
          {storage && (
            <div
              data-testid="ct-recording-storage-summary"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 18,
                padding: '12px 14px',
                borderRadius: 12,
                background: '#F8FAFC',
                border: '1px solid #E2E8F0',
                fontSize: '0.84rem',
                color: '#334155',
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <HardDrive size={15} color="#0E7490" />
                <span>
                  Storage Used: <strong>{formatStorageBytes(storage.totalStorageBytes)}</strong>
                </span>
              </div>
              <div>
                Synced Recordings: <strong>{storage.totalRecordings}</strong>
              </div>
              <div>
                Older than {storage.retentionPreview.retentionDays} days (dry-run only):{' '}
                <strong>{storage.retentionPreview.wouldDeleteRecordings}</strong> (
                {formatStorageBytes(storage.retentionPreview.wouldFreeBytes)})
              </div>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button
              type="submit"
              className="ct-btn ct-btn-primary"
              data-testid="ct-recording-settings-save"
              disabled={saving}
            >
              {saving ? 'Saving...' : 'Save Recording Settings'}
            </button>
            {settings.updatedByName && (
              <span style={{ fontSize: '0.76rem', color: '#64748B' }}>
                Updated by {settings.updatedByName}
              </span>
            )}
          </div>
        </form>
      )}
    </div>
  );
};
