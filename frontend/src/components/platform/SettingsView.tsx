import React, { useEffect, useState } from 'react';
import { Bell, Check, Clock, Copy, KeyRound, Play, Shield, ShieldCheck, Sliders } from 'lucide-react';
import {
  saasService,
  type AlertRuleConfig,
  type SuperAdminSecuritySettings,
  type SystemJobDescriptor,
} from '../../services/saasService';
import { formatDateTimeDDMMYYYY, formatStatusLabel, getStatusBadgeStyle } from './portalHelpers';
import { PortalStateCard } from './PortalStateCard';

interface SettingsViewProps {
  onNotify: (type: 'success' | 'error', text: string) => void;
  onSessionTimeoutUpdated: (minutes: number) => void;
}

type SettingsTab = 'jobs' | 'security' | 'alerts';

export const SettingsView: React.FC<SettingsViewProps> = ({ onNotify, onSessionTimeoutUpdated }) => {
  const [subTab, setSubTab] = useState<SettingsTab>('jobs');
  const [jobs, setJobs] = useState<SystemJobDescriptor[]>([]);
  const [runningJob, setRunningJob] = useState<string | null>(null);
  const [security, setSecurity] = useState<SuperAdminSecuritySettings | null>(null);
  const [alertRules, setAlertRules] = useState<AlertRuleConfig[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 2FA setup & disable states
  const [setupData, setSetupData] = useState<{ secret: string; otpauthUri: string; account: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [disableCode, setDisableCode] = useState('');
  const [disableReason, setDisableReason] = useState('');
  const [timeoutInput, setTimeoutInput] = useState('30');
  const [savingTimeout, setSavingTimeout] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const [j, s, a] = await Promise.all([
        saasService.listSystemJobs(),
        saasService.getSecuritySettings(),
        saasService.listAlertRules(),
      ]);
      setJobs(j || []);
      setSecurity(s);
      setTimeoutInput(String(s?.sessionTimeoutMinutes || 30));
      setAlertRules(a || []);
    } catch (err: any) {
      const msg = err?.message || 'Cannot connect to the database. Please try again.';
      setError(msg);
      onNotify('error', msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleRunJob = async (jobKey: 'subscription_lifecycle_sweep' | 'renewal_alerts_sweep') => {
    setRunningJob(jobKey);
    try {
      await saasService.runSystemJob(jobKey);
      const updated = await saasService.listSystemJobs();
      setJobs(updated);
      onNotify('success', 'System job completed.');
    } catch (err: any) {
      onNotify('error', err?.message || 'Job failed.');
    } finally {
      setRunningJob(null);
    }
  };

  const handleStart2fa = async () => {
    try {
      const res = await saasService.setup2fa();
      setSetupData(res);
      setTotpCode('');
      setBackupCodes(null);
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not start 2FA setup.');
    }
  };

  const handleConfirm2fa = async () => {
    try {
      const res = await saasService.confirm2fa(totpCode.trim());
      setBackupCodes(res.backupCodes);
      setSetupData(null);
      setTotpCode('');
      onNotify('success', 'Two-factor authentication is now enabled. Save your recovery codes safely.');
      const fresh = await saasService.getSecuritySettings();
      setSecurity(fresh);
    } catch (err: any) {
      onNotify('error', err?.message || 'Invalid 6-digit code.');
    }
  };

  const handleDisable2fa = async () => {
    try {
      await saasService.disable2fa(disableCode.trim(), disableReason.trim() || 'Disabled from Super Admin Security settings');
      setDisableCode('');
      setDisableReason('');
      onNotify('success', 'Two-factor authentication disabled.');
      const fresh = await saasService.getSecuritySettings();
      setSecurity(fresh);
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not disable 2FA.');
    }
  };

  const handleSaveTimeout = async () => {
    const mins = Number(timeoutInput);
    if (!Number.isFinite(mins) || mins < 5 || mins > 480) {
      onNotify('error', 'Session timeout must be between 5 and 480 minutes.');
      return;
    }
    setSavingTimeout(true);
    try {
      const res = await saasService.updateSessionTimeout(mins);
      onSessionTimeoutUpdated(res.sessionTimeoutMinutes);
      onNotify('success', `Super Admin session timeout updated to ${res.sessionTimeoutMinutes} minutes.`);
      const fresh = await saasService.getSecuritySettings();
      setSecurity(fresh);
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not update session timeout.');
    } finally {
      setSavingTimeout(false);
    }
  };

  const handleSaveAlertRules = async () => {
    try {
      const updated = await saasService.updateAlertRules(alertRules, 'Updated renewal reminder schedule');
      setAlertRules(updated);
      onNotify('success', 'Renewal alert schedule saved.');
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not save alert rules.');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700, color: '#1E293B' }}>Settings</h2>
        <p style={{ margin: '4px 0 0', fontSize: 14, color: '#64748B' }}>
          Manage automated system jobs, Super Admin two-factor login, session timeout, and renewal alert rules.
        </p>
      </div>

      {/* Sub-tabs */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {[
          { key: 'jobs', label: 'System Jobs', icon: <Sliders size={15} /> },
          { key: 'security', label: 'Security & 2FA', icon: <ShieldCheck size={15} /> },
          { key: 'alerts', label: 'Renewal Alerts', icon: <Bell size={15} /> },
        ].map((t) => {
          const active = subTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setSubTab(t.key as SettingsTab)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                padding: '9px 16px',
                borderRadius: 12,
                border: active ? '1px solid #0E7490' : '1px solid #E7ECF3',
                background: active ? '#0E7490' : '#FFFFFF',
                color: active ? '#FFFFFF' : '#334155',
                fontSize: 14,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t.icon}
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Loading / Error State */}
      {loading && jobs.length === 0 && !security ? (
        <PortalStateCard variant="loading" message="Loading platform settings…" />
      ) : error && jobs.length === 0 && !security ? (
        <PortalStateCard variant="error" title="Unable to Load Settings" message={error} onRetry={() => void loadAll()} />
      ) : (
        <>
      {/* SUB-TAB 1: SYSTEM JOBS */}
      {subTab === 'jobs' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {loading && jobs.length === 0 ? (
            <div style={{ padding: 32, textAlign: 'center', color: '#64748B' }}>Loading system jobs…</div>
          ) : (
            jobs.map((job) => (
              <div
                key={job.jobKey}
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E7ECF3',
                  borderRadius: 16,
                  padding: 20,
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 16,
                  boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
                }}
              >
                <div style={{ flex: '1 1 320px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#1E293B' }}>{job.name}</h3>
                    <span style={{ ...getStatusBadgeStyle(job.lastStatus), padding: '3px 10px', borderRadius: 9999, fontSize: 11, fontWeight: 600 }}>
                      {formatStatusLabel(job.lastStatus)}
                    </span>
                  </div>
                  <p style={{ margin: '6px 0 0', fontSize: 13, color: '#64748B' }}>{job.description}</p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginTop: 10, fontSize: 12, color: '#475569' }}>
                    <span>Schedule: <strong>{job.scheduleLabel}</strong></span>
                    <span>Last run: <strong>{formatDateTimeDDMMYYYY(job.lastRunAt)}</strong></span>
                    {job.lastTriggeredBy && <span>Triggered by: <strong>{job.lastTriggeredBy}</strong></span>}
                  </div>
                  {job.lastError && (
                    <div style={{ marginTop: 8, padding: '8px 12px', borderRadius: 8, background: '#FEF2F2', color: '#B91C1C', fontSize: 12 }}>
                      Error: {job.lastError}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  disabled={runningJob === job.jobKey}
                  onClick={() => handleRunJob(job.jobKey)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '9px 16px',
                    borderRadius: 12,
                    border: '1px solid #0E7490',
                    background: '#ECFEFF',
                    color: '#0E7490',
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: runningJob === job.jobKey ? 'wait' : 'pointer',
                  }}
                >
                  <Play size={14} /> {runningJob === job.jobKey ? 'Running…' : 'Run now'}
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {/* SUB-TAB 2: SECURITY & 2FA */}
      {subTab === 'security' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Two-Factor Authentication Card */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 22 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <KeyRound size={18} color="#0E7490" />
                  <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#1E293B' }}>
                    Two-Factor Login (Authenticator App)
                  </h3>
                </div>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748B' }}>
                  Require a 6-digit code from Google Authenticator, Authy, or Microsoft Authenticator every time a Super Admin signs in.
                </p>
              </div>
              <span
                style={{
                  padding: '4px 12px',
                  borderRadius: 9999,
                  fontSize: 12,
                  fontWeight: 700,
                  background: security?.totpEnabled ? '#DCFCE7' : '#FEF3C7',
                  color: security?.totpEnabled ? '#15803D' : '#B45309',
                }}
              >
                {security?.totpEnabled ? '2FA Enabled' : '2FA Not Enabled'}
              </span>
            </div>

            {!security?.totpEnabled && !setupData && (
              <div style={{ marginTop: 16 }}>
                <button
                  type="button"
                  onClick={handleStart2fa}
                  style={{ padding: '10px 18px', borderRadius: 12, border: 'none', background: '#0E7490', color: '#FFFFFF', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
                >
                  Set Up Two-Factor Login
                </button>
              </div>
            )}

            {setupData && (
              <div style={{ marginTop: 16, padding: 16, borderRadius: 14, background: '#F8FAFC', border: '1px solid #E2E8F0', display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: '#1E293B' }}>
                  1. Add this key to your Authenticator App ({setupData.account})
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <code style={{ padding: '8px 12px', borderRadius: 8, background: '#FFFFFF', border: '1px solid #CBD5E1', fontSize: 14, letterSpacing: 1.5, fontWeight: 700 }}>
                    {setupData.secret}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(setupData.secret);
                      onNotify('success', 'Authenticator key copied.');
                    }}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '8px 12px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                  >
                    <Copy size={13} /> Copy Key
                  </button>
                </div>
                <div style={{ fontSize: 12, color: '#64748B', wordBreak: 'break-all' }}>
                  URI: <code>{setupData.otpauthUri}</code>
                </div>
                <div style={{ fontSize: 14, fontWeight: 600, color: '#1E293B', marginTop: 4 }}>
                  2. Enter the 6-digit code from your app to confirm
                </div>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                    style={{ width: 160, padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 16, letterSpacing: 3, textAlign: 'center' }}
                  />
                  <button
                    type="button"
                    onClick={handleConfirm2fa}
                    style={{ padding: '10px 18px', borderRadius: 10, border: 'none', background: '#15803D', color: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}
                  >
                    Verify & Enable 2FA
                  </button>
                  <button
                    type="button"
                    onClick={() => setSetupData(null)}
                    style={{ padding: '10px 14px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#475569', cursor: 'pointer' }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {backupCodes && (
              <div style={{ marginTop: 16, padding: 16, borderRadius: 14, background: '#FEF3C7', border: '1px solid #FDE68A' }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#92400E', marginBottom: 8 }}>
                  Save Your One-Time Recovery Codes Now (shown only once)
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 8 }}>
                  {backupCodes.map((c) => (
                    <code key={c} style={{ padding: '6px 8px', background: '#FFFFFF', borderRadius: 8, textAlign: 'center', fontWeight: 700, fontSize: 13 }}>
                      {c}
                    </code>
                  ))}
                </div>
              </div>
            )}

            {security?.totpEnabled && (
              <div style={{ marginTop: 16, padding: 14, borderRadius: 12, background: '#FAFBFD', border: '1px solid #E2E8F0' }}>
                <div style={{ fontSize: 13, color: '#475569', marginBottom: 10 }}>
                  Recovery codes remaining: <strong>{security.backupCodesRemaining}</strong> · Verified: {formatDateTimeDDMMYYYY(security.totpVerifiedAt)}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <input
                    value={disableCode}
                    onChange={(e) => setDisableCode(e.target.value)}
                    placeholder="Current 6-digit code or backup code"
                    style={{ padding: '8px 12px', borderRadius: 9, border: '1px solid #CBD5E1', fontSize: 13, width: 220 }}
                  />
                  <input
                    value={disableReason}
                    onChange={(e) => setDisableReason(e.target.value)}
                    placeholder="Reason for disabling"
                    style={{ padding: '8px 12px', borderRadius: 9, border: '1px solid #CBD5E1', fontSize: 13, flex: '1 1 180px' }}
                  />
                  <button
                    type="button"
                    onClick={handleDisable2fa}
                    style={{ padding: '8px 14px', borderRadius: 9, border: '1px solid #FECACA', background: '#FEF2F2', color: '#B91C1C', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                  >
                    Disable 2FA
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Session Timeout Card */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 22 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Clock size={18} color="#0E7490" />
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#1E293B' }}>Super Admin Session Timeout</h3>
            </div>
            <p style={{ margin: '4px 0 14px', fontSize: 13, color: '#64748B' }}>
              Automatically signs out the Super Admin Portal after inactivity and enforces strict server-side token expiry.
            </p>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              {[15, 30, 60, 120].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setTimeoutInput(String(m))}
                  style={{
                    padding: '7px 14px',
                    borderRadius: 10,
                    border: Number(timeoutInput) === m ? '1px solid #0E7490' : '1px solid #CBD5E1',
                    background: Number(timeoutInput) === m ? '#0E7490' : '#FFFFFF',
                    color: Number(timeoutInput) === m ? '#FFFFFF' : '#334155',
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {m} mins
                </button>
              ))}
              <input
                type="number"
                min={5}
                max={480}
                value={timeoutInput}
                onChange={(e) => setTimeoutInput(e.target.value)}
                style={{ width: 90, padding: '8px 10px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }}
              />
              <button
                type="button"
                disabled={savingTimeout}
                onClick={handleSaveTimeout}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 16px', borderRadius: 10, border: 'none', background: '#0E7490', color: '#FFFFFF', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
              >
                <Check size={14} /> {savingTimeout ? 'Saving…' : 'Save Timeout'}
              </button>
            </div>
          </div>

          {/* Data Privacy Boundary Card */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 22 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <Shield size={18} color="#15803D" />
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#1E293B' }}>Tenant Data Privacy Controls</h3>
            </div>
            <p style={{ margin: '0 0 12px', fontSize: 13, color: '#64748B' }}>
              Enforced on the backend API so private employee data never enters the Super Admin Portal:
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10, fontSize: 13 }}>
              {[
                'Employee salaries hidden',
                'Bank, PAN & Aadhaar hidden',
                'Uploaded documents hidden',
                'GPS locations & routes hidden',
                'Company admins blocked (403)',
              ].map((item) => (
                <div key={item} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 12px', borderRadius: 10, background: '#F0FDF4', color: '#15803D', fontWeight: 600 }}>
                  <Check size={14} /> {item}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 3: RENEWAL ALERT RULES */}
      {subTab === 'alerts' && (
        <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#1E293B' }}>Renewal Reminder Schedule</h3>
              <p style={{ margin: '2px 0 0', fontSize: 13, color: '#64748B' }}>
                Choose which days before expiry automatic reminders are queued (runs hourly via System Jobs).
              </p>
            </div>
            <button
              type="button"
              onClick={handleSaveAlertRules}
              style={{ padding: '9px 16px', borderRadius: 10, border: 'none', background: '#0E7490', color: '#FFFFFF', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
            >
              Save Schedule
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {alertRules.map((rule, idx) => (
              <div
                key={rule.milestoneDays}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}
              >
                <div style={{ fontSize: 14, fontWeight: 600, color: '#1E293B' }}>
                  {rule.milestoneDays === 0 ? 'On expiry day' : `${rule.milestoneDays} days before expiry`}
                </div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={rule.isActive}
                    onChange={(e) => {
                      const next = [...alertRules];
                      next[idx] = { ...rule, isActive: e.target.checked };
                      setAlertRules(next);
                    }}
                    style={{ accentColor: '#0E7490' }}
                  />
                  <span>{rule.isActive ? 'Enabled' : 'Paused'}</span>
                </label>
              </div>
            ))}
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
};
