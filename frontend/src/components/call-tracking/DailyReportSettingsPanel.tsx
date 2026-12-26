import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Calendar,
  CheckCircle2,
  Clock,
  Eye,
  Loader2,
  Mail,
  RefreshCw,
  Shield,
  Users,
  X,
} from 'lucide-react';
import {
  callTrackingService,
  type CallDailyReportPayload,
  type CallDailyReportPreviewResponse,
  type CallDailyReportRunRecord,
  type CallDailyReportSettings,
} from '../../services/callTrackingService';

interface DailyReportSettingsPanelProps {
  onNotice: (type: 'success' | 'error', text: string) => void;
}

function getIstTodayYmd(): string {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
}

export const DailyReportSettingsPanel: React.FC<DailyReportSettingsPanelProps> = ({ onNotice }) => {
  const [settings, setSettings] = useState<CallDailyReportSettings | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);

  // Preview state
  const [previewOpen, setPreviewOpen] = useState<boolean>(false);
  const [previewDate, setPreviewDate] = useState<string>(getIstTodayYmd);
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<CallDailyReportPreviewResponse | null>(null);
  const [selectedAudienceIdx, setSelectedAudienceIdx] = useState<number>(0); // 0 = CEO company, 1+ = Managers
  const [previewSubTab, setPreviewSubTab] = useState<'notification' | 'email' | 'breakdown'>('notification');

  // Delivery run history
  const [runs, setRuns] = useState<CallDailyReportRunRecord[]>([]);
  const [runsLoading, setRunsLoading] = useState<boolean>(false);

  const loadSettingsAndRuns = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sRes, rRes] = await Promise.all([
        callTrackingService.getDailyReportSettings(),
        callTrackingService.listDailyReportRuns(20).catch(() => ({ data: [] as CallDailyReportRunRecord[] })),
      ]);
      setSettings(sRes.data);
      setRuns(rRes.data);
    } catch (err: any) {
      setError(err?.message || 'Unable to load Daily Report settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettingsAndRuns();
  }, [loadSettingsAndRuns]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const res = await callTrackingService.updateDailyReportSettings({
        notifyEnabled: settings.notifyEnabled,
        emailEnabled: settings.emailEnabled,
        sendTimeIst: settings.sendTimeIst,
      });
      setSettings(res.data);
      onNotice('success', 'Daily Call Report schedule & channel switches saved.');
    } catch (err: any) {
      onNotice('error', err?.message || 'Could not save Daily Call Report settings.');
    } finally {
      setSaving(false);
    }
  };

  const fetchPreview = useCallback(async (targetDate: string) => {
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await callTrackingService.previewDailyReport(targetDate);
      setPreviewData(res.data);
      setSelectedAudienceIdx(0);
    } catch (err: any) {
      setPreviewError(err?.message || 'Unable to build daily report preview.');
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  const handleOpenPreview = () => {
    setPreviewOpen(true);
    void fetchPreview(previewDate);
  };

  const refreshRuns = async () => {
    setRunsLoading(true);
    try {
      const res = await callTrackingService.listDailyReportRuns(20);
      setRuns(res.data);
    } catch {
      // Ignore silent refresh error
    } finally {
      setRunsLoading(false);
    }
  };

  const audienceOptions: CallDailyReportPayload[] = [];
  if (previewData?.companyPreview) audienceOptions.push(previewData.companyPreview);
  if (previewData?.managerPreviews) audienceOptions.push(...previewData.managerPreviews);
  const activePayload: CallDailyReportPayload | null = audienceOptions[selectedAudienceIdx] || null;

  if (loading) {
    return (
      <div className="ct-card" data-testid="ct-daily-report-loading">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: '#64748B', fontSize: '0.88rem' }}>
          <Loader2 size={18} className="animate-spin" color="#0E7490" />
          Loading Daily Call Report settings...
        </div>
      </div>
    );
  }

  if (error || !settings) {
    return (
      <div className="ct-card" data-testid="ct-daily-report-error">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#DC2626', fontSize: '0.88rem' }}>
            <AlertTriangle size={18} />
            <span>{error || 'Unable to load Daily Call Report settings.'}</span>
          </div>
          <button type="button" className="ct-btn ct-btn-sm" onClick={() => void loadSettingsAndRuns()}>
            <RefreshCw size={13} /> Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <form className="ct-card" onSubmit={handleSave} data-testid="ct-daily-report-panel">
        <div className="ct-card-header">
          <div>
            <h3 className="ct-card-title">Daily Call Summary Report (CEO & Managers)</h3>
            <p className="ct-card-subtitle">
              Automatic working-day summary at your chosen IST time (default 7:00 PM IST). Follows company working days &amp; holidays. CEO receives the whole company; each Manager receives only their own team.
            </p>
          </div>
          <button
            type="button"
            className="ct-btn"
            onClick={handleOpenPreview}
            data-testid="ct-daily-report-preview-btn"
          >
            <Eye size={15} color="#0E7490" />
            Preview Report
          </button>
        </div>

        <div className="ct-toggle-grid">
          <div className="ct-toggle-row">
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <span className="ct-kpi-icon" style={{ background: '#ECFEFF', color: '#0E7490' }}>
                <Bell size={16} />
              </span>
              <div>
                <div style={{ fontWeight: 700, fontSize: '0.9rem', color: '#1E293B' }}>App Notification</div>
                <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: 2 }}>
                  Send daily summary inside BUSINZ HRMS notifications (OFF by default).
                </div>
              </div>
            </div>
            <label className="ct-switch" aria-label="Toggle daily report app notification">
              <input
                type="checkbox"
                checked={settings.notifyEnabled}
                onChange={(e) => setSettings({ ...settings, notifyEnabled: e.target.checked })}
                data-testid="ct-daily-report-notify-toggle"
              />
              <span className="ct-switch-slider" />
            </label>
          </div>

          <div className="ct-toggle-row">
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <span className="ct-kpi-icon" style={{ background: '#F3E8FF', color: '#7C3AED' }}>
                <Mail size={16} />
              </span>
              <div>
                <div style={{ fontWeight: 700, fontSize: '0.9rem', color: '#1E293B' }}>Email Summary</div>
                <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: 2 }}>
                  Send summary via company email without full phone numbers (OFF by default).
                </div>
              </div>
            </div>
            <label className="ct-switch" aria-label="Toggle daily report email summary">
              <input
                type="checkbox"
                checked={settings.emailEnabled}
                onChange={(e) => setSettings({ ...settings, emailEnabled: e.target.checked })}
                data-testid="ct-daily-report-email-toggle"
              />
              <span className="ct-switch-slider" />
            </label>
          </div>
        </div>

        <div className="ct-form-grid" style={{ marginTop: 14 }}>
          <div className="ct-field">
            <label htmlFor="ct-daily-report-time">
              <Clock size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />
              Daily Send Time (IST — default 19:00 / 7:00 PM)
            </label>
            <input
              id="ct-daily-report-time"
              type="time"
              className="ct-input"
              value={settings.sendTimeIst}
              onChange={(e) => setSettings({ ...settings, sendTimeIst: e.target.value })}
              required
              data-testid="ct-daily-report-time-input"
            />
          </div>
          <div className="ct-field">
            <label>Privacy &amp; Delivery Safeguards</label>
            <div
              style={{
                padding: '9px 12px',
                borderRadius: 10,
                background: '#F8FAFC',
                border: '1px solid #E2E8F0',
                fontSize: '0.79rem',
                color: '#475569',
                lineHeight: 1.45,
              }}
            >
              Skips non-working days &amp; holidays automatically · Never sends twice even after a server restart · No phone numbers in emails.
            </div>
          </div>
        </div>

        <div style={{ marginTop: 16, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button
            type="submit"
            className="ct-btn ct-btn-primary"
            disabled={saving}
            data-testid="ct-daily-report-save-btn"
          >
            {saving ? 'Saving...' : 'Save Daily Report Settings'}
          </button>
          {settings.updatedByName && (
            <span style={{ fontSize: '0.78rem', color: '#64748B' }}>
              Last updated by {settings.updatedByName}
            </span>
          )}
        </div>
      </form>

      {/* Delivery Log Card */}
      <div className="ct-card" data-testid="ct-daily-report-runs-card">
        <div className="ct-card-header">
          <div>
            <h3 className="ct-card-title">Daily Report Delivery Log</h3>
            <p className="ct-card-subtitle">
              Database-locked send history (guarantees each recipient receives at most one report per day per channel).
            </p>
          </div>
          <button type="button" className="ct-btn ct-btn-sm" onClick={() => void refreshRuns()} disabled={runsLoading}>
            <RefreshCw size={13} className={runsLoading ? 'animate-spin' : ''} /> Refresh
          </button>
        </div>

        {runs.length === 0 ? (
          <div style={{ fontSize: '0.84rem', color: '#64748B', padding: '8px 0' }}>
            No daily reports have been dispatched yet. Turn on Notification or Email above, or click <strong>Preview Report</strong> to inspect samples without sending.
          </div>
        ) : (
          <div className="ct-table-wrap">
            <table className="ct-table">
              <thead>
                <tr>
                  <th>Date (IST)</th>
                  <th>Recipient</th>
                  <th>Scope</th>
                  <th>Channel</th>
                  <th>Status</th>
                  <th>Sent At (IST)</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{r.reportDateDisplay}</td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{r.recipientName}</div>
                      <div style={{ fontSize: '0.74rem', color: '#64748B' }}>{r.recipientRole}</div>
                    </td>
                    <td>{r.scopeType === 'company' ? 'Whole Company' : 'Own Team'}</td>
                    <td style={{ textTransform: 'capitalize' }}>{r.channel}</td>
                    <td>
                      <span
                        className={`ct-pill ${
                          r.status === 'sent' || r.status === 'captured_local'
                            ? 'ct-pill-ok'
                            : r.status === 'failed'
                              ? 'ct-pill-missed'
                              : 'ct-pill-stale'
                        }`}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td style={{ whiteSpace: 'nowrap', fontSize: '0.8rem', color: '#475569' }}>
                      {r.sentAtIst || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* CEO PREVIEW MODAL (READ-ONLY — ZERO REAL EMAILS SENT) */}
      {previewOpen && (
        <div className="ct-modal-backdrop" onClick={() => setPreviewOpen(false)}>
          <div
            className="ct-modal ct-modal-wide"
            onClick={(e) => e.stopPropagation()}
            data-testid="ct-daily-report-preview-modal"
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.15rem', color: '#1E293B' }}>
                  Daily Call Report Preview (No Emails Sent)
                </h3>
                <p style={{ margin: '3px 0 0', fontSize: '0.82rem', color: '#64748B' }}>
                  Inspect exact notification and email samples for CEO (company-wide) and Managers (team-only).
                </p>
              </div>
              <button
                type="button"
                className="ct-btn ct-btn-sm"
                onClick={() => setPreviewOpen(false)}
                aria-label="Close preview"
              >
                <X size={15} />
              </button>
            </div>

            {/* Date Picker + Day Status */}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '10px 14px',
                borderRadius: 12,
                background: '#F8FAFC',
                border: '1px solid #E7ECF3',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Calendar size={15} color="#0E7490" />
                <label htmlFor="ct-preview-date" style={{ fontSize: '0.82rem', fontWeight: 600, color: '#334155' }}>
                  Report Date:
                </label>
                <input
                  id="ct-preview-date"
                  type="date"
                  className="ct-input"
                  style={{ height: 34 }}
                  value={previewDate}
                  onChange={(e) => {
                    setPreviewDate(e.target.value);
                    void fetchPreview(e.target.value);
                  }}
                />
              </div>

              {previewData && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: '0.78rem' }}>
                  <span className="ct-scope-badge">
                    {previewData.schedule.weekdayName} · {previewData.schedule.sendTimeIst} IST
                  </span>
                  {previewData.schedule.isHoliday ? (
                    <span className="ct-pill ct-pill-stale">
                      Holiday: {previewData.schedule.holidayName} (Auto-send skipped)
                    </span>
                  ) : !previewData.schedule.isWorkingDay ? (
                    <span className="ct-pill ct-pill-stale">Non-working day (Auto-send skipped)</span>
                  ) : previewData.schedule.wouldSendOnDate ? (
                    <span className="ct-pill ct-pill-ok">
                      <CheckCircle2 size={12} /> Scheduled to send
                    </span>
                  ) : (
                    <span className="ct-pill ct-pill-stale">
                      Switches OFF (Preview only)
                    </span>
                  )}
                </div>
              )}
            </div>

            {previewLoading ? (
              <div className="ct-state-box" style={{ border: 'none', padding: '32px 12px' }}>
                <Loader2 size={24} color="#0E7490" className="animate-spin" />
                <p className="ct-state-desc">Generating live daily summary preview...</p>
              </div>
            ) : previewError ? (
              <div className="ct-state-box" style={{ border: 'none', padding: '24px 12px' }}>
                <AlertTriangle size={24} color="#DC2626" />
                <p className="ct-state-desc">{previewError}</p>
                <button type="button" className="ct-btn ct-btn-primary ct-btn-sm" onClick={() => void fetchPreview(previewDate)}>
                  Retry
                </button>
              </div>
            ) : activePayload ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {/* Audience Selector (CEO vs Managers) */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {audienceOptions.map((aud, idx) => (
                    <button
                      key={`${aud.recipientEmployeeId}-${idx}`}
                      type="button"
                      className={`ct-preset-btn ${selectedAudienceIdx === idx ? 'active' : ''}`}
                      onClick={() => setSelectedAudienceIdx(idx)}
                      data-testid={`ct-preview-audience-${idx}`}
                    >
                      {aud.recipientRole === 'CEO' ? (
                        <>
                          <Shield size={12} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                          CEO: {aud.recipientName} (Whole Company)
                        </>
                      ) : (
                        <>
                          <Users size={12} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                          Manager: {aud.recipientName} ({aud.scopeLabel})
                        </>
                      )}
                    </button>
                  ))}
                </div>

                {/* Incomplete Data Warning */}
                {activePayload.incompleteDataWarning && (
                  <div className="ct-warning-banner" data-testid="ct-preview-unsynced-warning">
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                      <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                      <span>{activePayload.incompleteDataWarning}</span>
                    </div>
                  </div>
                )}

                {/* Metrics Row */}
                <div className="ct-preview-kpi-grid">
                  <div className="ct-preview-kpi">
                    <span>Total Calls</span>
                    <strong>{activePayload.metrics.totalCalls}</strong>
                  </div>
                  <div className="ct-preview-kpi">
                    <span>Connected</span>
                    <strong style={{ color: '#15803D' }}>{activePayload.metrics.connectedCalls}</strong>
                  </div>
                  <div className="ct-preview-kpi">
                    <span>Missed</span>
                    <strong style={{ color: '#DC2626' }}>{activePayload.metrics.missedCalls}</strong>
                  </div>
                  <div className="ct-preview-kpi">
                    <span>Not Called Back</span>
                    <strong style={{ color: '#B91C1C' }}>{activePayload.metrics.missedNotCalledBack}</strong>
                  </div>
                  <div className="ct-preview-kpi">
                    <span>Talk Time</span>
                    <strong>{activePayload.metrics.talkTimeFormatted}</strong>
                  </div>
                  <div className="ct-preview-kpi">
                    <span>Target vs Actual</span>
                    <strong style={{ color: '#0E7490' }}>
                      {activePayload.metrics.actualCalls}/{activePayload.metrics.targetCalls} ({activePayload.metrics.targetAchievementPct}%)
                    </strong>
                  </div>
                  <div className="ct-preview-kpi">
                    <span>Phones Not Synced</span>
                    <strong style={{ color: activePayload.metrics.phonesNotSyncedCount > 0 ? '#B45309' : '#15803D' }}>
                      {activePayload.metrics.phonesNotSyncedCount}
                    </strong>
                  </div>
                </div>

                {/* Preview Format Tabs */}
                <div className="ct-tabs" style={{ paddingBottom: 8 }}>
                  <button
                    type="button"
                    className={`ct-tab ${previewSubTab === 'notification' ? 'active' : ''}`}
                    onClick={() => setPreviewSubTab('notification')}
                  >
                    <Bell size={14} /> App Notification Sample
                  </button>
                  <button
                    type="button"
                    className={`ct-tab ${previewSubTab === 'email' ? 'active' : ''}`}
                    onClick={() => setPreviewSubTab('email')}
                  >
                    <Mail size={14} /> Email Sample (No Phone Numbers)
                  </button>
                  <button
                    type="button"
                    className={`ct-tab ${previewSubTab === 'breakdown' ? 'active' : ''}`}
                    onClick={() => setPreviewSubTab('breakdown')}
                  >
                    <Users size={14} /> Employee Breakdown ({activePayload.employeeBreakdown.length})
                  </button>
                </div>

                {previewSubTab === 'notification' && (
                  <div
                    style={{
                      padding: 16,
                      borderRadius: 12,
                      background: '#F8FAFC',
                      border: '1px solid #E2E8F0',
                    }}
                    data-testid="ct-preview-notification-box"
                  >
                    <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#0E7490', marginBottom: 4 }}>
                      IN-APP NOTIFICATION · TO: {activePayload.recipientName} ({activePayload.recipientRole})
                    </div>
                    <div style={{ fontSize: '0.96rem', fontWeight: 700, color: '#0F172A', marginBottom: 6 }}>
                      {activePayload.notificationSample.title}
                    </div>
                    <div style={{ fontSize: '0.86rem', color: '#334155', lineHeight: 1.55 }}>
                      {activePayload.notificationSample.message}
                    </div>
                  </div>
                )}

                {previewSubTab === 'email' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="ct-preview-email-box">
                    <div
                      style={{
                        padding: '10px 14px',
                        borderRadius: 10,
                        background: '#F8FAFC',
                        border: '1px solid #E2E8F0',
                        fontSize: '0.82rem',
                        color: '#334155',
                      }}
                    >
                      <div>
                        <strong>To:</strong> {activePayload.emailSample.to || '(No email address on profile)'}
                      </div>
                      <div>
                        <strong>Subject:</strong> {activePayload.emailSample.subject}
                      </div>
                    </div>
                    <pre
                      style={{
                        margin: 0,
                        padding: 14,
                        borderRadius: 12,
                        background: '#FFFFFF',
                        border: '1px solid #E7ECF3',
                        fontSize: '0.8rem',
                        lineHeight: 1.55,
                        color: '#1E293B',
                        whiteSpace: 'pre-wrap',
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                        maxHeight: 320,
                        overflowY: 'auto',
                      }}
                    >
                      {activePayload.emailSample.text}
                    </pre>
                  </div>
                )}

                {previewSubTab === 'breakdown' && (
                  <div className="ct-table-wrap">
                    <table className="ct-table">
                      <thead>
                        <tr>
                          <th>Employee</th>
                          <th>Total</th>
                          <th>Connected</th>
                          <th>Missed</th>
                          <th>Not Called Back</th>
                          <th>Talk Time</th>
                          <th>Target</th>
                          <th>Phone Sync</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activePayload.employeeBreakdown.length === 0 ? (
                          <tr>
                            <td colSpan={8} style={{ textAlign: 'center', color: '#64748B', padding: 18 }}>
                              No calls or tracked phones in this scope for {activePayload.reportDateDisplay}.
                            </td>
                          </tr>
                        ) : (
                          activePayload.employeeBreakdown.map((row) => (
                            <tr key={row.employeeId}>
                              <td>
                                <div style={{ fontWeight: 600 }}>{row.employeeName}</div>
                                <div style={{ fontSize: '0.74rem', color: '#64748B' }}>{row.department}</div>
                              </td>
                              <td><strong>{row.totalCalls}</strong></td>
                              <td style={{ color: '#15803D', fontWeight: 600 }}>{row.connectedCalls}</td>
                              <td style={{ color: '#DC2626' }}>{row.missedCalls}</td>
                              <td style={{ color: '#B91C1C', fontWeight: 600 }}>{row.missedNotCalledBack}</td>
                              <td>{row.talkTimeFormatted}</td>
                              <td>{row.totalCalls}/{row.dailyTarget} ({row.targetAchievementPct}%)</td>
                              <td>
                                <span className={`ct-pill ${row.phoneSynced ? 'ct-pill-ok' : 'ct-pill-stale'}`}>
                                  {row.phoneSynced ? 'Synced' : 'Not Synced'}
                                </span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </>
  );
};
