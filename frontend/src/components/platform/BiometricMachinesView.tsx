import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Clock,
  Cpu,
  History,
  RefreshCw,
  Search,
  ShieldCheck,
  Unlock,
  X,
} from 'lucide-react';
import { saasService } from '../../services/saasService';
import { PORTAL_UI } from './portalHelpers';

interface BiometricDeviceRow {
  id: string;
  companyId: string;
  companyName: string;
  companyCode: string;
  moduleEnabled: boolean;
  serialNumber: string;
  deviceName: string;
  deviceModel: string;
  status: 'ENABLED' | 'DISABLED' | 'RELEASED';
  isEnabled: boolean;
  lastContactAt: string | null;
  releasedAt: string | null;
  releasedBy: string | null;
  releaseReason: string | null;
  createdAt: string;
}

interface SerialReleaseRow {
  id: string;
  deviceId: string | null;
  serialNumber: string;
  deviceName: string;
  previousCompanyId: string;
  previousCompanyName: string;
  releasedBy: string;
  releaseReason: string;
  releasedAt: string;
}

interface BiometricMachinesViewProps {
  onNotify: (type: 'success' | 'error', text: string) => void;
  onOpenCompany: (companyId: string) => void;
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

export const BiometricMachinesView: React.FC<BiometricMachinesViewProps> = ({
  onNotify,
  onOpenCompany,
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState({
    totalActiveDevices: 0,
    enabledDevices: 0,
    disabledDevices: 0,
    releasedDevices: 0,
    companiesWithDevices: 0,
  });
  const [devices, setDevices] = useState<BiometricDeviceRow[]>([]);
  const [releaseHistory, setReleaseHistory] = useState<SerialReleaseRow[]>([]);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'ENABLED' | 'DISABLED' | 'RELEASED' | 'ALL'>('ACTIVE');
  const [companyFilter, setCompanyFilter] = useState<string>('ALL');

  // Release serial modal state
  const [releaseTarget, setReleaseTarget] = useState<BiometricDeviceRow | null>(null);
  const [releaseReason, setReleaseReason] = useState('');
  const [releasing, setReleasing] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await saasService.listBiometricDevices();
      setSummary(data.summary);
      setDevices(data.devices || []);
      setReleaseHistory(data.releaseHistory || []);
    } catch (err: any) {
      const msg = err?.message || 'Unable to load biometric machines.';
      setError(msg);
      onNotify('error', msg);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const companyOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of devices) {
      if (!map.has(d.companyId)) {
        map.set(d.companyId, `${d.companyName} (${d.companyCode})`);
      }
    }
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [devices]);

  const filteredDevices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return devices.filter((d) => {
      if (statusFilter === 'ACTIVE' && d.status === 'RELEASED') return false;
      if (statusFilter === 'ENABLED' && d.status !== 'ENABLED') return false;
      if (statusFilter === 'DISABLED' && d.status !== 'DISABLED') return false;
      if (statusFilter === 'RELEASED' && d.status !== 'RELEASED') return false;
      if (companyFilter !== 'ALL' && d.companyId !== companyFilter) return false;
      if (!q) return true;
      return (
        d.companyName.toLowerCase().includes(q) ||
        d.companyCode.toLowerCase().includes(q) ||
        d.serialNumber.toLowerCase().includes(q) ||
        d.deviceName.toLowerCase().includes(q) ||
        d.deviceModel.toLowerCase().includes(q)
      );
    });
  }, [devices, statusFilter, companyFilter, search]);

  const handleConfirmRelease = async () => {
    if (!releaseTarget) return;
    if (releaseReason.trim().length < 3) {
      onNotify('error', 'Please enter a reason (at least 3 characters) before releasing this serial number.');
      return;
    }
    setReleasing(true);
    try {
      await saasService.releaseBiometricDeviceSerial(releaseTarget.id, releaseReason.trim());
      onNotify(
        'success',
        `Released serial ${releaseTarget.serialNumber} from ${releaseTarget.companyName}. Historical punches remain with ${releaseTarget.companyName}.`
      );
      setReleaseTarget(null);
      setReleaseReason('');
      await loadData();
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not release serial number.');
    } finally {
      setReleasing(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Page Header */}
      <div className="sa-page-header">
        <div className="sa-page-header-left">
          <h1 style={{ margin: 0, fontSize: 26, fontWeight: 800, color: '#1E293B', display: 'flex', alignItems: 'center', gap: 10 }}>
            <Cpu size={24} color="#0E7490" />
            Biometric Machines (ADMS)
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: 13.5, color: '#64748B' }}>
            Platform directory of registered biometric terminals by company — status, last contact, and audited serial releases only.
          </p>
        </div>
        <div className="sa-page-actions">
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="sa-btn-secondary"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '9px 14px',
              borderRadius: 12,
              border: '1px solid #E2E8F0',
              background: '#FFFFFF',
              color: '#1E293B',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <RefreshCw size={15} />
            Refresh
          </button>
        </div>
      </div>

      {/* Strict Privacy Banner */}
      <div
        style={{
          padding: '11px 16px',
          borderRadius: 12,
          background: '#ECFEFF',
          border: '1px solid #A5F3FC',
          color: '#0E7490',
          fontSize: 13,
          fontWeight: 600,
          display: 'flex',
          alignItems: 'center',
          gap: 9,
        }}
      >
        <ShieldCheck size={17} style={{ flexShrink: 0 }} />
        <span>
          Privacy isolation enforced: this Super Admin view displays machine status and last contact time only. Employee punches and attendance records are never shown here.
        </span>
      </div>

      {/* KPI Summary Cards */}
      <div className="sa-kpi-grid">
        {[
          { label: 'Active Machines', value: summary.totalActiveDevices, sub: `Across ${summary.companiesWithDevices} company(ies)`, color: '#0E7490' },
          { label: 'Enabled', value: summary.enabledDevices, sub: 'Currently accepting pushes', color: '#15803D' },
          { label: 'Disabled', value: summary.disabledDevices, sub: 'Paused by company HR/CEO', color: '#B45309' },
          { label: 'Released Serials', value: summary.releasedDevices, sub: `${releaseHistory.length} audit log entr${releaseHistory.length === 1 ? 'y' : 'ies'}`, color: '#475569' },
        ].map((kpi) => (
          <div
            key={kpi.label}
            style={{
              background: '#FFFFFF',
              border: '1px solid #E7ECF3',
              borderRadius: 16,
              padding: '16px 18px',
              boxShadow: '0 1px 3px rgba(0, 0, 0, 0.04)',
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
              {kpi.label}
            </div>
            <div style={{ fontSize: 28, fontWeight: 800, color: kpi.color, marginTop: 4 }}>
              {kpi.value}
            </div>
            <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>{kpi.sub}</div>
          </div>
        ))}
      </div>

      {/* Machines Table Card */}
      <div
        style={{
          background: '#FFFFFF',
          border: '1px solid #E7ECF3',
          borderRadius: 16,
          padding: '18px 20px',
          boxShadow: '0 1px 3px rgba(0, 0, 0, 0.04)',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 380 }}>
            <Search size={15} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: '#94A3B8' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search company, serial number, or machine name…"
              style={{
                width: '100%',
                padding: '9px 12px 9px 34px',
                borderRadius: 10,
                border: '1px solid #E2E8F0',
                fontSize: 13,
                boxSizing: 'border-box',
              }}
            />
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <select
              value={companyFilter}
              onChange={(e) => setCompanyFilter(e.target.value)}
              style={{
                padding: '8px 11px',
                borderRadius: 10,
                border: '1px solid #E2E8F0',
                fontSize: 13,
                background: '#FFFFFF',
                color: '#1E293B',
              }}
            >
              <option value="ALL">All Companies</option>
              {companyOptions.map(([id, label]) => (
                <option key={id} value={id}>{label}</option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              style={{
                padding: '8px 11px',
                borderRadius: 10,
                border: '1px solid #E2E8F0',
                fontSize: 13,
                background: '#FFFFFF',
                color: '#1E293B',
              }}
            >
              <option value="ACTIVE">Active (Enabled + Disabled)</option>
              <option value="ENABLED">Enabled Only</option>
              <option value="DISABLED">Disabled Only</option>
              <option value="RELEASED">Released Only</option>
              <option value="ALL">All Machines</option>
            </select>
          </div>
        </div>

        {error && (
          <div style={{ padding: '10px 14px', borderRadius: 10, background: '#FEE2E2', color: '#B91C1C', fontSize: 13, fontWeight: 600 }}>
            {error}
          </div>
        )}

        {loading ? (
          <div style={{ padding: 28, textAlign: 'center', color: '#64748B', fontSize: 13.5 }}>
            Loading biometric machines…
          </div>
        ) : filteredDevices.length === 0 ? (
          <div style={{ padding: 32, textAlign: 'center', color: '#64748B', fontSize: 13.5, border: '1px dashed #CBD5E1', borderRadius: 12 }}>
            No biometric machines match the selected filter.
          </div>
        ) : (
          <div style={{ overflowX: 'auto', border: '1px solid #E7ECF3', borderRadius: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#475569', fontSize: 12 }}>
                  <th style={{ padding: '11px 14px' }}>Company</th>
                  <th style={{ padding: '11px 14px' }}>Machine</th>
                  <th style={{ padding: '11px 14px' }}>Serial Number</th>
                  <th style={{ padding: '11px 14px' }}>Status</th>
                  <th style={{ padding: '11px 14px' }}>Last Contact (IST)</th>
                  <th style={{ padding: '11px 14px', textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredDevices.map((d) => {
                  const statusStyle =
                    d.status === 'ENABLED'
                      ? { bg: '#DCFCE7', color: '#15803D', label: 'Enabled' }
                      : d.status === 'DISABLED'
                        ? { bg: '#FEF3C7', color: '#B45309', label: 'Disabled' }
                        : { bg: '#F1F5F9', color: '#475569', label: 'Released' };

                  return (
                    <tr key={d.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                      <td style={{ padding: '11px 14px' }}>
                        <button
                          type="button"
                          onClick={() => onOpenCompany(d.companyId)}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            color: '#0E7490',
                            fontWeight: 700,
                            fontSize: 13.5,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            textAlign: 'left',
                          }}
                        >
                          <Building2 size={14} />
                          <span>{d.companyName}</span>
                        </button>
                        <div style={{ marginTop: 3, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 11.5, color: '#64748B' }}>{d.companyCode}</span>
                          <span
                            style={{
                              padding: '1px 7px',
                              borderRadius: 9999,
                              fontSize: 10.5,
                              fontWeight: 700,
                              background: d.moduleEnabled ? '#ECFEFF' : '#FEE2E2',
                              color: d.moduleEnabled ? '#0E7490' : '#B91C1C',
                            }}
                          >
                            Module {d.moduleEnabled ? 'ON' : 'OFF'}
                          </span>
                        </div>
                      </td>
                      <td style={{ padding: '11px 14px' }}>
                        <div style={{ fontWeight: 700, color: '#1E293B' }}>{d.deviceName}</div>
                        <div style={{ fontSize: 12, color: '#64748B' }}>{d.deviceModel}</div>
                      </td>
                      <td style={{ padding: '11px 14px' }}>
                        <code
                          style={{
                            padding: '3px 8px',
                            borderRadius: 6,
                            background: '#F1F5F9',
                            color: '#0F172A',
                            fontWeight: 700,
                            fontSize: 12.5,
                          }}
                        >
                          {d.serialNumber}
                        </code>
                      </td>
                      <td style={{ padding: '11px 14px' }}>
                        <span
                          style={{
                            padding: '3px 10px',
                            borderRadius: 9999,
                            fontSize: 11.5,
                            fontWeight: 700,
                            background: statusStyle.bg,
                            color: statusStyle.color,
                          }}
                        >
                          {statusStyle.label}
                        </span>
                        {d.status === 'RELEASED' && d.releasedAt && (
                          <div style={{ fontSize: 11.5, color: '#64748B', marginTop: 3 }}>
                            Released {fmtIst(d.releasedAt)}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '11px 14px', whiteSpace: 'nowrap', color: '#334155' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <Clock size={13} color="#64748B" />
                          {fmtIst(d.lastContactAt)}
                        </span>
                      </td>
                      <td style={{ padding: '11px 14px', textAlign: 'right' }}>
                        {d.status !== 'RELEASED' ? (
                          <button
                            type="button"
                            onClick={() => {
                              setReleaseTarget(d);
                              setReleaseReason('');
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              padding: '6px 12px',
                              borderRadius: 10,
                              border: '1px solid #FECACA',
                              background: '#FEF2F2',
                              color: '#B91C1C',
                              fontSize: 12.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <Unlock size={13} />
                            Release Serial
                          </button>
                        ) : (
                          <span style={{ fontSize: 12, color: '#94A3B8' }}>Released</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Serial Release Audit History */}
      <div
        style={{
          background: '#FFFFFF',
          border: '1px solid #E7ECF3',
          borderRadius: 16,
          padding: '18px 20px',
          boxShadow: '0 1px 3px rgba(0, 0, 0, 0.04)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <History size={17} color="#0E7490" />
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#1E293B' }}>
            Serial Number Release Audit Log
          </h2>
        </div>
        {releaseHistory.length === 0 ? (
          <div style={{ fontSize: 13, color: '#64748B', padding: '10px 0' }}>
            No serial numbers have been released yet.
          </div>
        ) : (
          <div style={{ overflowX: 'auto', border: '1px solid #E7ECF3', borderRadius: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#475569', fontSize: 12 }}>
                  <th style={{ padding: '10px 12px' }}>Released At (IST)</th>
                  <th style={{ padding: '10px 12px' }}>Serial Number</th>
                  <th style={{ padding: '10px 12px' }}>Previous Company</th>
                  <th style={{ padding: '10px 12px' }}>Released By</th>
                  <th style={{ padding: '10px 12px' }}>Reason</th>
                </tr>
              </thead>
              <tbody>
                {releaseHistory.map((r) => (
                  <tr key={r.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                    <td style={{ padding: '9px 12px', whiteSpace: 'nowrap' }}>{fmtIst(r.releasedAt)}</td>
                    <td style={{ padding: '9px 12px' }}>
                      <code style={{ padding: '2px 7px', borderRadius: 6, background: '#F1F5F9', fontWeight: 700 }}>
                        {r.serialNumber}
                      </code>
                    </td>
                    <td style={{ padding: '9px 12px', fontWeight: 600, color: '#1E293B' }}>{r.previousCompanyName}</td>
                    <td style={{ padding: '9px 12px', color: '#334155' }}>{r.releasedBy}</td>
                    <td style={{ padding: '9px 12px', color: '#475569' }}>{r.releaseReason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Release Serial Confirmation Modal */}
      {releaseTarget && (
        <div style={PORTAL_UI.modalOverlay}>
          <div
            style={{
              width: '100%',
              maxWidth: 500,
              background: '#FFFFFF',
              borderRadius: 20,
              border: '1px solid #E7ECF3',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.12)',
              overflow: 'hidden',
            }}
          >
            <div style={PORTAL_UI.modalHeader}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertTriangle size={18} color="#B91C1C" />
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#1E293B' }}>
                  Release Biometric Serial Number
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setReleaseTarget(null)}
                style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: '#FFFBEB',
                  border: '1px solid #FDE68A',
                  color: '#92400E',
                  fontSize: 13,
                  lineHeight: 1.5,
                }}
              >
                You are releasing serial <strong>{releaseTarget.serialNumber}</strong> ({releaseTarget.deviceName}) from{' '}
                <strong>{releaseTarget.companyName}</strong>.
                <br />
                • All past biometric punches and attendance stay strictly with <strong>{releaseTarget.companyName}</strong>.
                <br />
                • The serial becomes free so another company can register this machine.
                <br />
                • Your admin identity and timestamp are permanently recorded in the audit log.
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 700, color: '#1E293B', marginBottom: 6 }}>
                  Reason for Release *
                </label>
                <textarea
                  rows={3}
                  value={releaseReason}
                  onChange={(e) => setReleaseReason(e.target.value)}
                  placeholder="e.g. Registered under wrong company by mistake, or machine moved/sold to another branch"
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: '1px solid #CBD5E1',
                    fontSize: 13,
                    boxSizing: 'border-box',
                    resize: 'vertical',
                  }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button
                  type="button"
                  disabled={releasing}
                  onClick={() => setReleaseTarget(null)}
                  style={{
                    padding: '9px 16px',
                    borderRadius: 12,
                    border: '1px solid #E2E8F0',
                    background: '#FFFFFF',
                    color: '#475569',
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={releasing || releaseReason.trim().length < 3}
                  onClick={() => void handleConfirmRelease()}
                  style={{
                    padding: '9px 16px',
                    borderRadius: 12,
                    border: 'none',
                    background: releaseReason.trim().length >= 3 ? '#DC2626' : '#CBD5E1',
                    color: '#FFFFFF',
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: releaseReason.trim().length >= 3 ? 'pointer' : 'not-allowed',
                  }}
                >
                  {releasing ? 'Releasing…' : 'Confirm Release Serial'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
