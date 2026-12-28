import React, { useState, useEffect, useCallback } from 'react';
import {
  Cpu,
  Plus,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ShieldAlert,
  Trash2,
  RefreshCw,
  Edit3,
  Save,
  X,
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

export const AdmsDevicesSection: React.FC<{ onDevicesChanged?: () => void }> = ({
  onDevicesChanged,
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
    } catch (e: any) {
      setNotice({ type: 'error', text: e?.message || 'Could not load ADMS devices.' });
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    loadDevices();
  }, [loadDevices]);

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

  const handleDelete = async (dev: AdmsDevice) => {
    if (!window.confirm(`Remove ADMS device "${dev.deviceName}" (${dev.serialNumber})? Past synced punches will not be deleted.`)) {
      return;
    }
    setBusyDeviceId(dev.id);
    setNotice(null);
    try {
      const res = await fetch(
        `${API_BASE_URL}/biometric-sync/adms/devices/${encodeURIComponent(dev.id)}`,
        { method: 'DELETE', headers: authHeaders() }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json?.error?.message || 'Could not remove device.');
      }
      setNotice({ type: 'success', text: `Removed ADMS device ${dev.serialNumber}.` });
      await loadDevices();
      onDevicesChanged?.();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Delete failed.' });
    } finally {
      setBusyDeviceId(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {/* Header + Add Device CTA */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid #E2E8F0',
          borderRadius: '14px',
          padding: '14px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: '0.88rem', fontWeight: 700, color: '#0F172A', display: 'flex', alignItems: 'center', gap: '7px' }}>
              <Cpu size={16} style={{ color: '#0E7490' }} /> Registered ADMS Biometric Devices
            </div>
            <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: '2px' }}>
              Direct Cloud Server Push for eSSL AiFace Uranus &amp; ZKTeco ADMS terminals. Receives attendance punches only (templates &amp; photos are discarded).
            </div>
          </div>

          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              onClick={loadDevices}
              style={{
                padding: '7px 11px',
                borderRadius: '10px',
                border: '1px solid #E2E8F0',
                backgroundColor: '#F8FAFC',
                color: '#475569',
                fontSize: '0.76rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
              }}
            >
              <RefreshCw size={13} /> Refresh
            </button>
            <button
              type="button"
              onClick={() => setShowAddForm((prev) => !prev)}
              style={{
                padding: '7px 13px',
                borderRadius: '10px',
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
              <Plus size={14} /> {showAddForm ? 'Close Form' : 'Register Device'}
            </button>
          </div>
        </div>

        {/* Cloud Push Endpoints Quick Reference */}
        <div
          style={{
            backgroundColor: '#F8FAFC',
            border: '1px solid #E7ECF3',
            borderRadius: '10px',
            padding: '9px 12px',
            fontSize: '0.73rem',
            color: '#475569',
            display: 'flex',
            flexWrap: 'wrap',
            gap: '8px 18px',
          }}
        >
          <span>
            <strong>ADMS Paths:</strong> <code>/iclock/cdata</code>, <code>/iclock/getrequest</code>, <code>/iclock/devicecmd</code>
          </span>
          <span>
            <strong>Mode:</strong> Attendance punches only (never sends machine commands)
          </span>
        </div>

        {notice && (
          <div
            style={{
              padding: '9px 12px',
              borderRadius: '10px',
              fontSize: '0.78rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: '7px',
              backgroundColor: notice.type === 'success' ? '#DCFCE7' : '#FEE2E2',
              color: notice.type === 'success' ? '#15803D' : '#B91C1C',
              border: `1px solid ${notice.type === 'success' ? '#BBF7D0' : '#FECACA'}`,
            }}
          >
            {notice.type === 'success' ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
            <span>{notice.text}</span>
          </div>
        )}

        {/* Register Device Form */}
        {showAddForm && (
          <form
            onSubmit={handleRegister}
            style={{
              backgroundColor: '#ECFEFF',
              border: '1px solid #A5F3FC',
              borderRadius: '12px',
              padding: '12px 14px',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
              gap: '10px',
              alignItems: 'end',
            }}
          >
            <div>
              <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: '#0F172A', marginBottom: '4px' }}>
                Device Serial Number *
              </label>
              <input
                type="text"
                required
                value={serialNumber}
                onChange={(e) => setSerialNumber(e.target.value)}
                placeholder="e.g. CEXX241200123"
                style={{ width: '100%', padding: '7px 10px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.8rem', backgroundColor: '#FFFFFF' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: '#0F172A', marginBottom: '4px' }}>
                Device Name *
              </label>
              <input
                type="text"
                required
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="e.g. Main Gate AiFace Uranus"
                style={{ width: '100%', padding: '7px 10px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.8rem', backgroundColor: '#FFFFFF' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: '#0F172A', marginBottom: '4px' }}>
                Model
              </label>
              <input
                type="text"
                value={deviceModel}
                onChange={(e) => setDeviceModel(e.target.value)}
                placeholder="eSSL AiFace Uranus"
                style={{ width: '100%', padding: '7px 10px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.8rem', backgroundColor: '#FFFFFF' }}
              />
            </div>

            <div style={{ gridColumn: '1 / -1' }}>
              <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: '#0F172A', marginBottom: '4px' }}>
                Allowed Office IPs (Optional)
              </label>
              <input
                type="text"
                value={allowedIpsInput}
                onChange={(e) => setAllowedIpsInput(e.target.value)}
                placeholder="Leave empty for dynamic ISP IP, or enter static IP e.g. 49.205.10.20, 49.205.10.0/24"
                style={{ width: '100%', padding: '7px 10px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.8rem', backgroundColor: '#FFFFFF' }}
              />
              <div style={{ fontSize: '0.71rem', color: '#475569', marginTop: '4px' }}>
                <strong>Note:</strong> Leave this empty if your office internet does not have a static IP, or the machine will be blocked when the IP changes.
              </div>
            </div>

            <div>
              <button
                type="submit"
                disabled={submitting}
                style={{
                  width: '100%',
                  padding: '8px 14px',
                  borderRadius: '8px',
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
          <div style={{ padding: '16px', textAlign: 'center', color: '#64748B', fontSize: '0.8rem' }}>
            Loading registered ADMS devices…
          </div>
        ) : devices.length === 0 ? (
          <div style={{ padding: '20px', textAlign: 'center', color: '#64748B', fontSize: '0.8rem', border: '1px dashed #CBD5E1', borderRadius: '10px' }}>
            No ADMS devices registered yet. Click <strong>Register Device</strong> and enter the terminal&apos;s Serial Number.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {devices.map((dev) => {
              const isEditing = editingId === dev.id;
              return (
                <div
                  key={dev.id}
                  style={{
                    border: '1px solid #E2E8F0',
                    borderRadius: '12px',
                    padding: '12px 14px',
                    backgroundColor: '#FFFFFF',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '0.86rem', color: '#0F172A' }}>{dev.deviceName}</strong>
                      <code style={{ padding: '2px 7px', borderRadius: '6px', backgroundColor: '#F1F5F9', color: '#0E7490', fontSize: '0.75rem', fontWeight: 700 }}>
                        SN: {dev.serialNumber}
                      </code>
                      <span style={{ fontSize: '0.74rem', color: '#64748B' }}>{dev.deviceModel}</span>
                      <span
                        style={{
                          padding: '2px 8px',
                          borderRadius: '9999px',
                          fontSize: '0.7rem',
                          fontWeight: 700,
                          backgroundColor: dev.isEnabled ? '#DCFCE7' : '#FEE2E2',
                          color: dev.isEnabled ? '#15803D' : '#B91C1C',
                        }}
                      >
                        {dev.isEnabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>

                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        disabled={busyDeviceId === dev.id}
                        onClick={() => handleToggleEnabled(dev)}
                        style={{
                          padding: '5px 10px',
                          borderRadius: '8px',
                          border: '1px solid #CBD5E1',
                          backgroundColor: '#FFFFFF',
                          color: '#334155',
                          fontSize: '0.74rem',
                          fontWeight: 700,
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
                          padding: '5px 9px',
                          borderRadius: '8px',
                          border: '1px solid #CBD5E1',
                          backgroundColor: '#FFFFFF',
                          color: '#0E7490',
                          fontSize: '0.74rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                        }}
                      >
                        {isEditing ? <X size={12} /> : <Edit3 size={12} />} {isEditing ? 'Cancel' : 'Edit'}
                      </button>
                      <button
                        type="button"
                        disabled={busyDeviceId === dev.id}
                        onClick={() => handleDelete(dev)}
                        style={{
                          padding: '5px 8px',
                          borderRadius: '8px',
                          border: '1px solid #FECACA',
                          backgroundColor: '#FEF2F2',
                          color: '#DC2626',
                          fontSize: '0.74rem',
                          cursor: 'pointer',
                        }}
                        title="Remove device"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>

                  {isEditing && (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                        gap: '8px',
                        padding: '10px',
                        borderRadius: '10px',
                        backgroundColor: '#F8FAFC',
                        border: '1px solid #E2E8F0',
                        alignItems: 'end',
                      }}
                    >
                      <div>
                        <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, marginBottom: '3px' }}>Device Name</label>
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          style={{ width: '100%', padding: '6px 8px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.78rem' }}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, marginBottom: '3px' }}>Model</label>
                        <input
                          type="text"
                          value={editModel}
                          onChange={(e) => setEditModel(e.target.value)}
                          style={{ width: '100%', padding: '6px 8px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.78rem' }}
                        />
                      </div>
                      <div style={{ gridColumn: '1 / -1' }}>
                        <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, marginBottom: '3px' }}>Allowed Office IPs (Optional, comma-separated)</label>
                        <input
                          type="text"
                          value={editIps}
                          onChange={(e) => setEditIps(e.target.value)}
                          placeholder="Leave empty for dynamic ISP IP"
                          style={{ width: '100%', padding: '6px 8px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.78rem' }}
                        />
                        <div style={{ fontSize: '0.7rem', color: '#475569', marginTop: '3px' }}>
                          <strong>Note:</strong> Leave this empty if your office internet does not have a static IP, or the machine will be blocked when the IP changes.
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busyDeviceId === dev.id}
                        onClick={() => handleSaveEdit(dev)}
                        style={{
                          padding: '7px 12px',
                          borderRadius: '8px',
                          border: 'none',
                          backgroundColor: '#0E7490',
                          color: '#FFFFFF',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '5px',
                        }}
                      >
                        <Save size={13} /> Save
                      </button>
                    </div>
                  )}

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 18px', fontSize: '0.74rem', color: '#475569' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <Clock size={12} /> Last Contact: <strong>{fmtIst(dev.lastContactAt)}</strong>
                    </span>
                    <span>
                      Last Punch: <strong>{fmtIst(dev.lastPunchAt)}</strong>
                    </span>
                    <span>
                      Last IP: <strong>{dev.lastIp || '—'}</strong>
                    </span>
                    <span>
                      Office IP Allowlist:{' '}
                      <strong>{dev.allowedIps?.length ? dev.allowedIps.join(', ') : 'Any IP'}</strong>
                    </span>
                  </div>

                  {dev.clockWarningMessage && (
                    <div
                      style={{
                        backgroundColor: '#FFFBEB',
                        border: '1px solid #FDE68A',
                        color: '#92400E',
                        borderRadius: '8px',
                        padding: '8px 10px',
                        fontSize: '0.75rem',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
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
                          padding: '3px 8px',
                          borderRadius: '6px',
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
                        borderRadius: '8px',
                        padding: '8px 10px',
                        fontSize: '0.75rem',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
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
                          padding: '3px 8px',
                          borderRadius: '6px',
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

      {/* Damaged ATTLOG Lines (HR Visibility) */}
      {parseErrors.length > 0 && (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid #FDE68A',
            borderRadius: '12px',
            padding: '12px 14px',
          }}
        >
          <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#92400E', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <AlertTriangle size={14} /> Recent Damaged Punch Lines Skipped ({parseErrors.length})
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.75rem' }}>
              <thead>
                <tr style={{ backgroundColor: '#FFFBEB', textAlign: 'left', color: '#78350F' }}>
                  <th style={{ padding: '6px 8px' }}>Time (IST)</th>
                  <th style={{ padding: '6px 8px' }}>Device SN</th>
                  <th style={{ padding: '6px 8px' }}>Line #</th>
                  <th style={{ padding: '6px 8px' }}>Reason</th>
                  <th style={{ padding: '6px 8px' }}>Line Preview</th>
                </tr>
              </thead>
              <tbody>
                {parseErrors.slice(0, 15).map((pe) => (
                  <tr key={pe.id} style={{ borderTop: '1px solid #FEF3C7' }}>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>{fmtIst(pe.receivedAt)}</td>
                    <td style={{ padding: '6px 8px' }}><code>{pe.serialNumber}</code></td>
                    <td style={{ padding: '6px 8px' }}>{pe.lineNumber}</td>
                    <td style={{ padding: '6px 8px', color: '#B45309' }}>{pe.errorReason}</td>
                    <td style={{ padding: '6px 8px', color: '#64748B' }}><code>{pe.lineSnippet}</code></td>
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
            borderRadius: '12px',
            padding: '12px 14px',
          }}
        >
          <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#991B1B', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <ShieldAlert size={14} /> Blocked Device Connection Alerts ({securityAlerts.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.75rem', color: '#7F1D1D' }}>
            {securityAlerts.slice(0, 10).map((a) => (
              <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', padding: '5px 8px', backgroundColor: '#FEF2F2', borderRadius: '6px' }}>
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
