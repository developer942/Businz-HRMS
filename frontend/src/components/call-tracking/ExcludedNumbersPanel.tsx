import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Plus, ShieldOff, Trash2, Lock, Users } from 'lucide-react';
import {
  callTrackingService,
  type CallExcludedNumbersResponse,
} from '../../services/callTrackingService';

interface ExcludedNumbersPanelProps {
  onNotice?: (type: 'success' | 'error', text: string) => void;
}

export const ExcludedNumbersPanel: React.FC<ExcludedNumbersPanelProps> = ({ onNotice }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<CallExcludedNumbersResponse | null>(null);

  const [compPhone, setCompPhone] = useState('');
  const [compLabel, setCompLabel] = useState('');
  const [savingComp, setSavingComp] = useState(false);

  const [persPhone, setPersPhone] = useState('');
  const [persLabel, setPersLabel] = useState('');
  const [savingPers, setSavingPers] = useState(false);

  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await callTrackingService.getExcludedNumbers();
      setData(res.data);
    } catch (err: any) {
      setError(err?.message || 'Unable to load excluded numbers.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAdd = async (scope: 'company' | 'personal', e: React.FormEvent) => {
    e.preventDefault();
    const phone = (scope === 'company' ? compPhone : persPhone).trim();
    const label = (scope === 'company' ? compLabel : persLabel).trim();
    if (!phone) return;
    if (scope === 'company') setSavingComp(true);
    else setSavingPers(true);

    try {
      await callTrackingService.addExcludedNumber({
        scope,
        phoneNumber: phone,
        label: label || undefined,
      });
      if (scope === 'company') {
        setCompPhone('');
        setCompLabel('');
      } else {
        setPersPhone('');
        setPersLabel('');
      }
      onNotice?.(
        'success',
        scope === 'company'
          ? 'Company internal number excluded. Calls and recordings will never upload.'
          : 'Personal number excluded. Calls and recordings will never upload.'
      );
      await load();
    } catch (err: any) {
      onNotice?.('error', err?.message || 'Could not add excluded number.');
    } finally {
      setSavingComp(false);
      setSavingPers(false);
    }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await callTrackingService.deleteExcludedNumber(id);
      onNotice?.('success', 'Excluded number removed.');
      await load();
    } catch (err: any) {
      onNotice?.('error', err?.message || 'Could not remove excluded number.');
    } finally {
      setDeletingId(null);
    }
  };

  if (loading && !data) {
    return (
      <div className="ct-card">
        <div className="ct-state-box" style={{ border: 'none' }}>
          <Loader2 size={22} color="#0E7490" className="animate-spin" />
          <p className="ct-state-desc">Loading excluded numbers...</p>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="ct-card">
        <div className="ct-state-box" style={{ border: 'none' }}>
          <p className="ct-state-desc" style={{ color: '#DC2626' }}>
            {error || 'Unable to load excluded numbers.'}
          </p>
          <button type="button" className="ct-btn ct-btn-sm" onClick={() => void load()}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }} data-testid="ct-excluded-numbers-panel">
      {/* 1. Company Internal Excluded Numbers (CEO/HR editable, all company roles read) */}
      <div className="ct-card">
        <div className="ct-card-header">
          <div>
            <h3 className="ct-card-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <ShieldOff size={16} color="#0E7490" />
              Company Internal Numbers ({data.companyNumbers.length})
            </h3>
            <p className="ct-card-subtitle">
              CEO and HR can add company internal numbers (e.g. office landline, staff numbers). Calls and recordings for these numbers are blocked on both the phone and server.
            </p>
          </div>
        </div>

        {data.canManageCompanyNumbers && (
          <form
            onSubmit={(e) => void handleAdd('company', e)}
            style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}
          >
            <input
              type="tel"
              className="ct-input"
              style={{ flex: '1 1 180px' }}
              placeholder="Phone number (e.g. +91 98400 12345)"
              value={compPhone}
              onChange={(e) => setCompPhone(e.target.value)}
              required
            />
            <input
              type="text"
              className="ct-input"
              style={{ flex: '1 1 180px' }}
              placeholder="Label (optional, e.g. Office Reception)"
              value={compLabel}
              onChange={(e) => setCompLabel(e.target.value)}
            />
            <button type="submit" className="ct-btn ct-btn-primary" disabled={savingComp}>
              <Plus size={14} /> {savingComp ? 'Adding...' : 'Add Company Number'}
            </button>
          </form>
        )}

        {data.companyNumbers.length === 0 ? (
          <p className="ct-state-desc">No company internal numbers excluded yet.</p>
        ) : (
          <div className="ct-table-wrap">
            <table className="ct-table">
              <thead>
                <tr>
                  <th>Phone Number</th>
                  <th>Label</th>
                  <th>Added By</th>
                  {data.canManageCompanyNumbers && <th>Action</th>}
                </tr>
              </thead>
              <tbody>
                {data.companyNumbers.map((n) => (
                  <tr key={n.id}>
                    <td style={{ fontWeight: 600 }}>{n.phoneNumber}</td>
                    <td>{n.label || '—'}</td>
                    <td style={{ fontSize: '0.8rem', color: '#64748B' }}>
                      {n.createdByName || 'Admin'} · {n.createdAtIst}
                    </td>
                    {data.canManageCompanyNumbers && (
                      <td>
                        <button
                          type="button"
                          className="ct-btn ct-btn-sm"
                          style={{ color: '#DC2626' }}
                          disabled={deletingId === n.id}
                          onClick={() => void handleDelete(n.id)}
                        >
                          <Trash2 size={13} /> Remove
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 2. My Personal Excluded Numbers (Private to logged-in employee only) */}
      <div className="ct-card">
        <div className="ct-card-header">
          <div>
            <h3 className="ct-card-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <Lock size={16} color="#0E7490" />
              My Personal Excluded Numbers ({data.myPersonalNumbers.length})
            </h3>
            <p className="ct-card-subtitle">
              Private to you. Managers only see how many personal numbers you excluded — never the numbers themselves.
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleAdd('personal', e)}
          style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}
        >
          <input
            type="tel"
            className="ct-input"
            style={{ flex: '1 1 180px' }}
            placeholder="Personal phone number"
            value={persPhone}
            onChange={(e) => setPersPhone(e.target.value)}
            required
          />
          <input
            type="text"
            className="ct-input"
            style={{ flex: '1 1 180px' }}
            placeholder="Label (optional, e.g. Family)"
            value={persLabel}
            onChange={(e) => setPersLabel(e.target.value)}
          />
          <button type="submit" className="ct-btn ct-btn-primary" disabled={savingPers}>
            <Plus size={14} /> {savingPers ? 'Adding...' : 'Add Personal Number'}
          </button>
        </form>

        {data.myPersonalNumbers.length === 0 ? (
          <p className="ct-state-desc">You have not added any personal excluded numbers yet.</p>
        ) : (
          <div className="ct-table-wrap">
            <table className="ct-table">
              <thead>
                <tr>
                  <th>Phone Number</th>
                  <th>Label</th>
                  <th>Added</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {data.myPersonalNumbers.map((n) => (
                  <tr key={n.id}>
                    <td style={{ fontWeight: 600 }}>{n.phoneNumber}</td>
                    <td>{n.label || '—'}</td>
                    <td style={{ fontSize: '0.8rem', color: '#64748B' }}>{n.createdAtIst}</td>
                    <td>
                      <button
                        type="button"
                        className="ct-btn ct-btn-sm"
                        style={{ color: '#DC2626' }}
                        disabled={deletingId === n.id}
                        onClick={() => void handleDelete(n.id)}
                      >
                        <Trash2 size={13} /> Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 3. Staff Personal Exclusions — COUNTS ONLY for Managers / CEO / HR */}
      {data.teamPersonalCounts.length > 0 && (
        <div className="ct-card" data-testid="ct-team-personal-counts">
          <div className="ct-card-header">
            <div>
              <h3 className="ct-card-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <Users size={16} color="#0E7490" />
                Staff Personal Exclusions (Counts Only)
              </h3>
              <p className="ct-card-subtitle">
                For employee privacy, managers and admins see only the count of personal excluded numbers — never the phone numbers.
              </p>
            </div>
          </div>
          <div className="ct-table-wrap">
            <table className="ct-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Department</th>
                  <th>Personal Numbers Excluded</th>
                </tr>
              </thead>
              <tbody>
                {data.teamPersonalCounts.map((row) => (
                  <tr key={row.employeeId}>
                    <td>
                      <strong>{row.employeeName}</strong>{' '}
                      <span style={{ color: '#64748B', fontSize: '0.76rem' }}>{row.employeeCode}</span>
                    </td>
                    <td>{row.department}</td>
                    <td>
                      <span className="ct-pill ct-pill-ok">{row.personalExcludedCount}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
