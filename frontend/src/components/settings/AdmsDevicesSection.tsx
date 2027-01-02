import React, { useState, useEffect, useCallback } from 'react';
import {
  Cpu,
  Plus,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ShieldAlert,
  Edit3,
  Save,
  X,
  Info,
} from 'lucide-react';
import { API_BASE_URL } from '../../config/api';
import { authService } from '../../services/authService';

interface AdmsDevice {
  id: string;
  serialNumber: string;
  deviceName: string;
  deviceModel: string;
  isEnabled: boolean;
  allowedIps: string[];
  lastContactAt: string | null;
  lastPunchAt: string | null;
  lastIp: string | null;
  lastStamp: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  clockWarningMessage: string | null;
  clockWarningAt: string | null;
  createdAt: string;
}

interface AdmsParseError {
  id: string;
  deviceId: string | null;
  serialNumber: string;
  lineNumber: number;
  errorReason: string;
  lineSnippet: string;
  receivedAt: string;
}

interface AdmsSecurityAlert {
  id: string;
  serialNumber: string;
  alertType: string;
  sourceIp: string;
  endpoint: string;
  hitCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

function fmtIst(iso?: string | null): string {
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

function parseIpList(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export const AdmsDevicesSection: React.FC<{
  onDevicesChanged?: () => void;
  refreshTrigger?: number;
}> = ({
  onDevicesChanged,
  refreshTrigger = 0,
}) => {
  const [devices, setDevices] = useState<AdmsDevice[]>([]);
  const [parseErrors, setParseErrors] = useState<AdmsParseError[]>([]);
  const [securityAlerts, setSecurityAlerts] = useState<AdmsSecurityAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Add new device form
  const [showAddForm, setShowAddForm] = useState(false);
  const [serialNumber, setSerialNumber] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [deviceModel, setDeviceModel] = useState('eSSL AiFace Uranus');
  const [allowedIpsInput, setAllowedIpsInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Edit existing device
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editModel, setEditModel] = useState('');
  const [editIps, setEditIps] = useState('');
  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);

  const authHeaders = useCallback((): HeadersInit => {
    const token = authService.getToken();
    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }, []);

  const loadDevices = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/biometric-sync/adms/devices`, {
        headers: authHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Unable to load ADMS devices.');
      }
      setDevices(json.data?.devices || []);
      setParseErrors(json.data?.parseErrors || []);
      setSecurityAlerts(json.data?.securityAlerts || []);
      setNotice((prev) => (prev?.type === 'error' ? null : prev));
    } catch (e: any) {
      setNotice({ type: 'error', text: e?.message || 'Could not load ADMS devices.' });
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    loadDevices();
  }, [loadDevices, refreshTrigger]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE_URL}/biometric-sync/adms/devices`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          serialNumber: serialNumber.trim(),
          deviceName: deviceName.trim(),
          deviceModel: deviceModel.trim() || 'eSSL AiFace Uranus',
          allowedIps: parseIpList(allowedIpsInput),
          isEnabled: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Could not register ADMS device.');
      }
      setSerialNumber('');
      setDeviceName('');
      setDeviceModel('eSSL AiFace Uranus');
      setAllowedIpsInput('');
      setShowAddForm(false);
      setNotice({
        type: 'success',
        text: `Registered ADMS device ${json.data.deviceName} (${json.data.serialNumber}).`,
      });
      await loadDevices();
      onDevicesChanged?.();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Registration failed.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleEnabled = async (dev: AdmsDevice) => {
    setBusyDeviceId(dev.id);
    setNotice(null);
    try {
      const res = await fetch(
        `${API_BASE_URL}/biometric-sync/adms/devices/${encodeURIComponent(dev.id)}`,
        {
          method: 'PUT',
          headers: authHeaders(),
          body: JSON.stringify({ isEnabled: !dev.isEnabled }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Failed to update device status.');
      }
      setNotice({
        type: 'success',
        text: `${dev.deviceName} (${dev.serialNumber}) is now ${!dev.isEnabled ? 'Enabled' : 'Disabled'}.`,
      });
      await loadDevices();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Status update failed.' });
    } finally {
      setBusyDeviceId(null);
    }
  };

  const handleSaveEdit = async (dev: AdmsDevice) => {
    setBusyDeviceId(dev.id);
    setNotice(null);
    try {
      const res = await fetch(
        `${API_BASE_URL}/biometric-sync/adms/devices/${encodeURIComponent(dev.id)}`,
        {
          method: 'PUT',
          headers: authHeaders(),
          body: JSON.stringify({
            deviceName: editName.trim(),
            deviceModel: editModel.trim() || 'eSSL AiFace Uranus',
            allowedIps: parseIpList(editIps),
          }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Failed to save device changes.');
      }
      setEditingId(null);
      setNotice({ type: 'success', text: `Updated ${editName.trim()} (${dev.serialNumber}).` });
      await loadDevices();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Update failed.' });
    } finally {
      setBusyDeviceId(null);
    }
  };

  const handleClearWarnings = async (dev: AdmsDevice) => {
    setBusyDeviceId(dev.id);
    try {
      await fetch(
        `${API_BASE_URL}/biometric-sync/adms/devices/${encodeURIComponent(dev.id)}/clear-warnings`,
        { method: 'POST', headers: authHeaders() }
      );
      await loadDevices();
    } finally {
      setBusyDeviceId(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Registered ADMS Devices Card */}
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
            gap: '16px',
            flexWrap: 'wrap',
            padding: '12px 18px',
            borderBottom: '1px solid #F1F5F9',
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 320px' }}>
            <div style={{ fontSize: '0.94rem', fontWeight: 700, color: '#0F172A', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Cpu size={17} style={{ color: '#0E7490', flexShrink: 0 }} />
              <span>Registered ADMS Biometric Devices</span>
              {!loading && (
                <span
                  style={{
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: '9999px',
                    backgroundColor: '#F1F5F9',
                    color: '#475569',
                  }}
                >
                  {devices.length}
                </span>
              )}
            </div>
            <div style={{ fontSize: '0.77rem', color: '#64748B', marginTop: '3px', lineHeight: 1.4 }}>
              Direct Cloud Server Push for eSSL AiFace Uranus &amp; ZKTeco terminals. Accepts attendance punches only (templates &amp; photos discarded).
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            style={{
              height: '36px',
              padding: '0 16px',
              borderRadius: '10px',
              border: showAddForm ? '1px solid #CBD5E1' : 'none',
              backgroundColor: showAddForm ? '#FFFFFF' : '#0E7490',
              color: showAddForm ? '#334155' : '#FFFFFF',
              fontSize: '0.8rem',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            {showAddForm ? <X size={14} /> : <Plus size={15} />}
            <span>{showAddForm ? 'Close Form' : 'Register Device'}</span>
          </button>
        </div>

        {/* Card Body */}
        <div style={{ padding: '13px 18px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {notice && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: '10px',
                fontSize: '0.8rem',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                backgroundColor: notice.type === 'success' ? '#DCFCE7' : '#FEE2E2',
                color: notice.type === 'success' ? '#15803D' : '#B91C1C',
                border: `1px solid ${notice.type === 'success' ? '#BBF7D0' : '#FECACA'}`,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}>
                {notice.type === 'success' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                <span>{notice.text}</span>
              </span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Dismiss"
                style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: '2px', display: 'inline-flex' }}
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* Register Device Form */}
          {showAddForm && (
            <form
              onSubmit={handleRegister}
              style={{
                backgroundColor: '#F0FDFA',
                border: '1px solid #99F6E4',
                borderRadius: '14px',
                padding: '16px',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
              }}
            >
              <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#0F172A' }}>
                Register New ADMS Terminal
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                  gap: '12px',
                }}
              >
                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: '#334155', marginBottom: '5px' }}>
                    Device Serial Number *
                  </label>
                  <input
                    type="text"
                    required
                    value={serialNumber}
                    onChange={(e) => setSerialNumber(e.target.value)}
                    placeholder="e.g. UDP3263000256"
                    style={{ width: '100%', height: '38px', padding: '0 12px', borderRadius: '10px', border: '1px solid #CBD5E1', fontSize: '0.82rem', backgroundColor: '#FFFFFF' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: '#334155', marginBottom: '5px' }}>
                    Device Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={deviceName}
                    onChange={(e) => setDeviceName(e.target.value)}
                    placeholder="e.g. Main Gate AiFace Uranus"
                    style={{ width: '100%', height: '38px', padding: '0 12px', borderRadius: '10px', border: '1px solid #CBD5E1', fontSize: '0.82rem', backgroundColor: '#FFFFFF' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: '#334155', marginBottom: '5px' }}>
                    Model
                  </label>
                  <input
                    type="text"
                    value={deviceModel}
                    onChange={(e) => setDeviceModel(e.target.value)}
                    placeholder="eSSL AiFace Uranus"
                    style={{ width: '100%', height: '38px', padding: '0 12px', borderRadius: '10px', border: '1px solid #CBD5E1', fontSize: '0.82rem', backgroundColor: '#FFFFFF' }}
                  />
                </div>

                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: '#334155', marginBottom: '5px' }}>
                    Allowed Office IPs (Optional)
                  </label>
                  <input
                    type="text"
                    value={allowedIpsInput}
                    onChange={(e) => setAllowedIpsInput(e.target.value)}
                    placeholder="Leave empty for dynamic ISP IP, or enter static IP e.g. 49.205.10.20, 49.205.10.0/24"
                    style={{ width: '100%', height: '38px', padding: '0 12px', borderRadius: '10px', border: '1px solid #CBD5E1', fontSize: '0.82rem', backgroundColor: '#FFFFFF' }}
                  />
                  <div style={{ fontSize: '0.72rem', color: '#475569', marginTop: '5px' }}>
                    <strong>Note:</strong> Leave this empty if your office internet does not have a static IP, or the machine will be blocked when the IP changes.
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', paddingTop: '4px' }}>
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  style={{
                    height: '36px',
                    padding: '0 14px',
                    borderRadius: '10px',
                    border: '1px solid #CBD5E1',
                    backgroundColor: '#FFFFFF',
                    color: '#475569',
                    fontSize: '0.8rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  style={{
                    height: '36px',
                    padding: '0 18px',
                    borderRadius: '10px',
                    border: 'none',
                    backgroundColor: '#0E7490',
                    color: '#FFFFFF',
                    fontSize: '0.8rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {submitting ? 'Registering…' : 'Save Device'}
                </button>
              </div>
            </form>
          )}

          {/* Devices List */}
          {loading ? (
            <div style={{ padding: '24px', textAlign: 'center', color: '#64748B', fontSize: '0.82rem' }}>
              Loading registered ADMS devices…
            </div>
          ) : devices.length === 0 ? (
            <div
              style={{
                padding: '28px 20px',
                textAlign: 'center',
                color: '#64748B',
                fontSize: '0.82rem',
                border: '1px dashed #CBD5E1',
                borderRadius: '12px',
                backgroundColor: '#F8FAFC',
              }}
            >
              No ADMS devices registered yet. Click <strong>Register Device</strong> and enter the terminal&apos;s Serial Number.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {devices.map((dev) => {
                const isEditing = editingId === dev.id;
                return (
                  <div
                    key={dev.id}
                    style={{
                      border: '1px solid #E2E8F0',
                      borderRadius: '12px',
                      padding: '13px 16px',
                      backgroundColor: '#FAFCFF',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                    }}
                  >
                    {/* Device Header Row */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: '0.94rem', color: '#0F172A', letterSpacing: '-0.01em' }}>
                            {dev.deviceName}
                          </strong>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '5px',
                              padding: '3px 9px',
                              borderRadius: '9999px',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              backgroundColor: dev.isEnabled ? '#DCFCE7' : '#FEE2E2',
                              color: dev.isEnabled ? '#15803D' : '#B91C1C',
                            }}
                          >
                            <span
                              style={{
                                width: '6px',
                                height: '6px',
                                borderRadius: '50%',
                                backgroundColor: dev.isEnabled ? '#22C55E' : '#EF4444',
                              }}
                            />
                            {dev.isEnabled ? 'Enabled' : 'Disabled'}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '0.76rem', color: '#64748B' }}>
                          <code
                            style={{
                              padding: '2px 8px',
                              borderRadius: '6px',
                              backgroundColor: '#ECFEFF',
                              border: '1px solid #CFFAFE',
                              color: '#0E7490',
                              fontSize: '0.75rem',
                              fontWeight: 700,
                            }}
                          >
                            SN: {dev.serialNumber}
                          </code>
                          <span>·</span>
                          <span style={{ fontWeight: 500, color: '#475569' }}>{dev.deviceModel}</span>
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
                        <button
                          type="button"
                          disabled={busyDeviceId === dev.id}
                          onClick={() => handleToggleEnabled(dev)}
                          style={{
                            height: '32px',
                            padding: '0 12px',
                            borderRadius: '8px',
                            border: '1px solid #CBD5E1',
                            backgroundColor: '#FFFFFF',
                            color: '#334155',
                            fontSize: '0.76rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          {dev.isEnabled ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (isEditing) {
                              setEditingId(null);
                            } else {
                              setEditingId(dev.id);
                              setEditName(dev.deviceName);
                              setEditModel(dev.deviceModel);
                              setEditIps((dev.allowedIps || []).join(', '));
                            }
                          }}
                          style={{
                            height: '32px',
                            padding: '0 12px',
                            borderRadius: '8px',
                            border: isEditing ? '1px solid #CBD5E1' : '1px solid #A5F3FC',
                            backgroundColor: isEditing ? '#FFFFFF' : '#ECFEFF',
                            color: isEditing ? '#475569' : '#0E7490',
                            fontSize: '0.76rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                          }}
                        >
                          {isEditing ? <X size={13} /> : <Edit3 size={13} />}
                          <span>{isEditing ? 'Cancel' : 'Edit'}</span>
                        </button>
                      </div>
                    </div>

                    {/* Structured 4-Column Telemetry Grid */}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                        gap: '12px 16px',
                        paddingTop: '12px',
                        borderTop: '1px solid #E7ECF3',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '0.68rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'flex', alignItems: 'center', gap: '4px' }}>
                          <Clock size={11} /> Last Contact
                        </div>
                        <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#0F172A', marginTop: '3px', fontVariantNumeric: 'tabular-nums' }}>
                          {fmtIst(dev.lastContactAt)}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: '0.68rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                          Last Punch
                        </div>
                        <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#0F172A', marginTop: '3px', fontVariantNumeric: 'tabular-nums' }}>
                          {fmtIst(dev.lastPunchAt)}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: '0.68rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                          Last IP Address
                        </div>
                        <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#0F172A', marginTop: '3px', fontFamily: 'monospace' }}>
                          {dev.lastIp || '—'}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: '0.68rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                          Office IP Allowlist
                        </div>
                        <div style={{ fontSize: '0.8rem', fontWeight: 600, color: '#334155', marginTop: '3px', wordBreak: 'break-word' }}>
                          {dev.allowedIps?.length ? dev.allowedIps.join(', ') : 'Any IP (Dynamic)'}
                        </div>
                      </div>
                    </div>

                    {/* Inline Edit Panel */}
                    {isEditing && (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '12px',
                          padding: '14px',
                          borderRadius: '12px',
                          backgroundColor: '#FFFFFF',
                          border: '1px solid #CBD5E1',
                        }}
                      >
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
                          <div>
                            <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>Device Name</label>
                            <input
                              type="text"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              style={{ width: '100%', height: '36px', padding: '0 10px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.8rem' }}
                            />
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>Model</label>
                            <input
                              type="text"
                              value={editModel}
                              onChange={(e) => setEditModel(e.target.value)}
                              style={{ width: '100%', height: '36px', padding: '0 10px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.8rem' }}
                            />
                          </div>
                          <div style={{ gridColumn: '1 / -1' }}>
                            <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>Allowed Office IPs (Optional, comma-separated)</label>
                            <input
                              type="text"
                              value={editIps}
                              onChange={(e) => setEditIps(e.target.value)}
                              placeholder="Leave empty for dynamic ISP IP"
                              style={{ width: '100%', height: '36px', padding: '0 10px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.8rem' }}
                            />
                            <div style={{ fontSize: '0.71rem', color: '#64748B', marginTop: '4px' }}>
                              <strong>Note:</strong> Leave this empty if your office internet does not have a static IP, or the machine will be blocked when the IP changes.
                            </div>
                          </div>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            style={{
                              height: '34px',
                              padding: '0 12px',
                              borderRadius: '8px',
                              border: '1px solid #CBD5E1',
                              backgroundColor: '#FFFFFF',
                              color: '#475569',
                              fontSize: '0.78rem',
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busyDeviceId === dev.id}
                            onClick={() => handleSaveEdit(dev)}
                            style={{
                              height: '34px',
                              padding: '0 14px',
                              borderRadius: '8px',
                              border: 'none',
                              backgroundColor: '#0E7490',
                              color: '#FFFFFF',
                              fontSize: '0.78rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '5px',
                            }}
                          >
                            <Save size={13} /> Save Changes
                          </button>
                        </div>
                      </div>
                    )}

                    {dev.clockWarningMessage && (
                      <div
                        style={{
                          backgroundColor: '#FFFBEB',
                          border: '1px solid #FDE68A',
                          color: '#92400E',
                          borderRadius: '10px',
                          padding: '9px 12px',
                          fontSize: '0.76rem',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '10px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <span>
                          <strong>Check Machine Clock ({fmtIst(dev.clockWarningAt)}):</strong> {dev.clockWarningMessage}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleClearWarnings(dev)}
                          style={{
                            padding: '4px 10px',
                            borderRadius: '7px',
                            border: '1px solid #D97706',
                            backgroundColor: '#FFFFFF',
                            color: '#B45309',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          Dismiss Warning
                        </button>
                      </div>
                    )}

                    {dev.lastError && (
                      <div
                        style={{
                          backgroundColor: '#FEF2F2',
                          border: '1px solid #FECACA',
                          color: '#991B1B',
                          borderRadius: '10px',
                          padding: '9px 12px',
                          fontSize: '0.76rem',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '10px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <span>
                          <strong>Last Error ({fmtIst(dev.lastErrorAt)}):</strong> {dev.lastError}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleClearWarnings(dev)}
                          style={{
                            padding: '4px 10px',
                            borderRadius: '7px',
                            border: '1px solid #EF4444',
                            backgroundColor: '#FFFFFF',
                            color: '#DC2626',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          Clear
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Subtle Protocol & Transfer Footer Strip */}
        <div
          style={{
            backgroundColor: '#F8FAFC',
            borderTop: '1px solid #E7ECF3',
            padding: '10px 20px',
            fontSize: '0.73rem',
            color: '#64748B',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '8px',
            lineHeight: 1.45,
          }}
        >
          <Info size={14} style={{ color: '#0E7490', flexShrink: 0, marginTop: '2px' }} />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
            <span>
              <strong style={{ color: '#334155' }}>ADMS Paths:</strong> <code>/iclock/cdata</code>, <code>/iclock/getrequest</code>, <code>/iclock/devicecmd</code>
            </span>
            <span>
              <strong style={{ color: '#334155' }}>Mode:</strong> Read-only attendance push (no commands sent)
            </span>
            <span>
              <strong style={{ color: '#334155' }}>Serial Transfer:</strong> Platform Super Admin only
            </span>
          </div>
        </div>
      </div>

      {/* Damaged ATTLOG Lines (HR Visibility) */}
      {parseErrors.length > 0 && (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #FDE68A',
            borderRadius: '14px',
            padding: '14px 18px',
          }}
        >
          <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#92400E', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <AlertTriangle size={15} /> Recent Damaged Punch Lines Skipped ({parseErrors.length})
          </div>
          <div style={{ overflowX: 'auto', border: '1px solid #FEF3C7', borderRadius: '10px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.76rem' }}>
              <thead>
                <tr style={{ backgroundColor: '#FFFBEB', textAlign: 'left', color: '#78350F' }}>
                  <th style={{ padding: '8px 12px' }}>Time (IST)</th>
                  <th style={{ padding: '8px 12px' }}>Device SN</th>
                  <th style={{ padding: '8px 12px' }}>Line #</th>
                  <th style={{ padding: '8px 12px' }}>Reason</th>
                  <th style={{ padding: '8px 12px' }}>Line Preview</th>
                </tr>
              </thead>
              <tbody>
                {parseErrors.slice(0, 15).map((pe) => (
                  <tr key={pe.id} style={{ borderTop: '1px solid #FEF3C7' }}>
                    <td style={{ padding: '8px 12px', whiteSpace: 'nowrap' }}>{fmtIst(pe.receivedAt)}</td>
                    <td style={{ padding: '8px 12px' }}><code>{pe.serialNumber}</code></td>
                    <td style={{ padding: '8px 12px' }}>{pe.lineNumber}</td>
                    <td style={{ padding: '8px 12px', color: '#B45309' }}>{pe.errorReason}</td>
                    <td style={{ padding: '8px 12px', color: '#64748B' }}><code>{pe.lineSnippet}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Company-Scoped Blocked Security Alerts */}
      {securityAlerts.length > 0 && (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #FECACA',
            borderRadius: '14px',
            padding: '14px 18px',
          }}
        >
          <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#991B1B', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <ShieldAlert size={15} /> Blocked Device Connection Alerts ({securityAlerts.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.76rem', color: '#7F1D1D' }}>
            {securityAlerts.slice(0, 10).map((a) => (
              <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', padding: '7px 10px', backgroundColor: '#FEF2F2', borderRadius: '8px' }}>
                <span>
                  <strong>{a.alertType}</strong> · SN: <code>{a.serialNumber}</code> · IP: <code>{a.sourceIp}</code> ({a.hitCount}x)
                </span>
                <span>Last seen: {fmtIst(a.lastSeenAt)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
