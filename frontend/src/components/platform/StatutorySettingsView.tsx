import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  History,
  Plus,
  RefreshCw,
  Scale,
  ShieldAlert,
  X,
} from 'lucide-react';
import { saasService } from '../../services/saasService';
import {
  resolveStatutorySettingsAsOf,
  type StatutorySettingRecord,
  type StatutorySettingUnit,
} from '../../services/statutoryFormulaEngine';
import {
  PORTAL_UI,
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY,
} from './portalHelpers';

interface StatutorySettingsViewProps {
  onNotify: (type: 'success' | 'error', text: string) => void;
}

const KNOWN_KEY_DEFAULTS: Record<string, { label: string; unit: StatutorySettingUnit; helper: string }> = {
  WAGE_PERCENT: {
    label: 'Statutory Wage Floor Percentage',
    unit: 'PERCENT',
    helper: 'Used in auto variable WAGES = MAX(Included, (Included + Excluded) * WAGE_PERCENT / 100)',
  },
  EPF_RATE: {
    label: 'EPF Employee Contribution Rate',
    unit: 'PERCENT',
    helper: 'Standard EPF employee contribution percentage (e.g. 12%)',
  },
  EPF_LIMIT: {
    label: 'EPF Statutory Wage Ceiling',
    unit: 'INR',
    helper: 'Monthly statutory wage ceiling for EPF calculation (e.g. ₹15,000 / ₹25,000)',
  },
  ESIC_RATE: {
    label: 'ESIC Employee Contribution Rate',
    unit: 'PERCENT',
    helper: 'Standard ESIC employee contribution percentage (e.g. 0.75%)',
  },
  ESIC_LIMIT: {
    label: 'ESIC Statutory Wage Ceiling',
    unit: 'INR',
    helper: 'Monthly statutory wage ceiling for ESIC eligibility (e.g. ₹21,000)',
  },
};

const formatSettingValue = (val: number, unit: string): string => {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  if (unit === 'PERCENT') return `${n}%`;
  if (unit === 'INR') return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  return n.toLocaleString('en-IN', { maximumFractionDigits: 4 });
};

export const StatutorySettingsView: React.FC<StatutorySettingsViewProps> = ({ onNotify }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<StatutorySettingRecord[]>([]);
  const [asOfDate, setAsOfDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [filterKey, setFilterKey] = useState<string>('ALL');

  // Add / Update Value Modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [formKey, setFormKey] = useState<string>('EPF_LIMIT');
  const [customKey, setCustomKey] = useState<string>('');
  const [formLabel, setFormLabel] = useState<string>(KNOWN_KEY_DEFAULTS.EPF_LIMIT.label);
  const [formUnit, setFormUnit] = useState<StatutorySettingUnit>('INR');
  const [formValue, setFormValue] = useState<string>('');
  const [formEffectiveFrom, setFormEffectiveFrom] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [formNotes, setFormNotes] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);

  // Mandatory Confirmation Dialog before saving (Addition 3)
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await saasService.getStatutorySettings({ asOf: asOfDate });
      setHistory(Array.isArray(res?.history) ? res.history : []);
    } catch (err: any) {
      const msg = err?.message || 'Unable to load statutory settings.';
      setError(msg);
      onNotify('error', msg);
    } finally {
      setLoading(false);
    }
  }, [asOfDate, onNotify]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const resolvedAsOf = useMemo(
    () => resolveStatutorySettingsAsOf(history, asOfDate),
    [history, asOfDate]
  );

  const allSettingKeys = useMemo(() => {
    const keys = new Set<string>(Object.keys(KNOWN_KEY_DEFAULTS));
    history.forEach((h) => {
      if (h.settingKey) keys.add(h.settingKey.toUpperCase());
    });
    return Array.from(keys);
  }, [history]);

  const activeIds = useMemo(() => {
    const ids = new Set<string>();
    Object.values(resolvedAsOf.records).forEach((r) => ids.add(r.id));
    return ids;
  }, [resolvedAsOf]);

  const filteredHistory = useMemo(() => {
    if (filterKey === 'ALL') return history;
    return history.filter((row) => row.settingKey === filterKey);
  }, [history, filterKey]);

  const openAddModal = (presetKey?: string, isSameDateCorrection?: StatutorySettingRecord) => {
    const key = (presetKey || 'EPF_LIMIT').toUpperCase();
    const isKnown = Boolean(KNOWN_KEY_DEFAULTS[key]);
    setFormKey(isKnown ? key : '__CUSTOM__');
    setCustomKey(isKnown ? '' : key);
    const meta = KNOWN_KEY_DEFAULTS[key];
    setFormLabel(isSameDateCorrection?.label || meta?.label || key);
    setFormUnit(isSameDateCorrection?.unit || meta?.unit || 'INR');
    setFormValue(isSameDateCorrection ? String(isSameDateCorrection.value) : '');
    setFormEffectiveFrom(
      isSameDateCorrection?.effectiveFrom || new Date().toISOString().slice(0, 10)
    );
    setFormNotes(
      isSameDateCorrection
        ? `Correction for ${key} effective ${formatDateDDMMYYYY(isSameDateCorrection.effectiveFrom)}`
        : ''
    );
    setFormError(null);
    setShowConfirmDialog(false);
    setShowAddModal(true);
  };

  const resolvedTargetKey = (formKey === '__CUSTOM__' ? customKey : formKey).trim().toUpperCase();

  const handleKeySelectChange = (nextKey: string) => {
    setFormKey(nextKey);
    if (nextKey !== '__CUSTOM__') {
      const meta = KNOWN_KEY_DEFAULTS[nextKey];
      if (meta) {
        setFormLabel(meta.label);
        setFormUnit(meta.unit);
      }
    } else {
      setFormLabel('');
      setFormUnit('INR');
    }
  };

  const previousEffectiveOnTargetDate = useMemo(() => {
    if (!resolvedTargetKey || !formEffectiveFrom) return null;
    const res = resolveStatutorySettingsAsOf(history, formEffectiveFrom);
    return res.records[resolvedTargetKey] || null;
  }, [history, resolvedTargetKey, formEffectiveFrom]);

  const isSameDateOverwriteCorrection = Boolean(
    previousEffectiveOnTargetDate &&
    previousEffectiveOnTargetDate.effectiveFrom === formEffectiveFrom
  );

  const handleProceedToConfirm = () => {
    setFormError(null);
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(resolvedTargetKey)) {
      setFormError('Setting key must start with a letter and use uppercase letters, numbers, or underscores (e.g. EPF_LIMIT).');
      return;
    }
    const num = Number(formValue);
    if (formValue.trim() === '' || !Number.isFinite(num) || num < 0) {
      setFormError('Please enter a valid non-negative numeric value.');
      return;
    }
    if (formUnit === 'PERCENT' && num > 100) {
      setFormError('Percentage values cannot exceed 100%.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(formEffectiveFrom)) {
      setFormError('Please select a valid Effective From date.');
      return;
    }
    if (!formLabel.trim()) {
      setFormError('Please enter a clear label for this statutory setting.');
      return;
    }
    setShowConfirmDialog(true);
  };

  const handleConfirmSave = async () => {
    setSaving(true);
    try {
      const res = await saasService.createStatutorySetting({
        settingKey: resolvedTargetKey,
        label: formLabel.trim(),
        value: Number(formValue),
        unit: formUnit,
        effectiveFrom: formEffectiveFrom,
        notes: formNotes.trim() || undefined,
      });
      setHistory(Array.isArray(res?.history) ? res.history : []);
      setShowConfirmDialog(false);
      setShowAddModal(false);
      onNotify(
        'success',
        `Saved ${resolvedTargetKey} = ${formatSettingValue(Number(formValue), formUnit)} effective from ${formatDateDDMMYYYY(formEffectiveFrom)}. Old history preserved.`
      );
    } catch (err: any) {
      const msg = err?.message || 'Failed to save statutory setting.';
      setFormError(msg);
      setShowConfirmDialog(false);
      onNotify('error', msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: PORTAL_UI.gap }}>
      {/* Page Header */}
      <div className="sa-page-header">
        <div className="sa-page-header-left">
          <h1 style={PORTAL_UI.pageTitle}>Statutory Settings</h1>
          <p style={PORTAL_UI.pageSubtitle}>
            Manage effective-dated EPF, ESIC, and Wage Floor rates and limits across all companies. Every change appends a new dated row and preserves full audit history.
          </p>
        </div>
        <div className="sa-page-actions">
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              height: 40,
              padding: '0 12px',
              borderRadius: 12,
              border: '1px solid #E2E8F0',
              background: '#FFFFFF',
            }}
          >
            <Calendar size={15} color="#0E7490" />
            <span style={{ fontSize: 12.5, fontWeight: 600, color: '#64748B', whiteSpace: 'nowrap' }}>
              Effective on:
            </span>
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value || new Date().toISOString().slice(0, 10))}
              aria-label="Preview effective date"
              style={{
                border: 'none',
                outline: 'none',
                fontSize: 13,
                fontWeight: 600,
                color: '#1E293B',
                background: 'transparent',
                cursor: 'pointer',
              }}
            />
          </div>
          <button
            type="button"
            className="sa-btn-secondary"
            onClick={() => void loadSettings()}
            style={PORTAL_UI.btnSecondary}
            disabled={loading}
          >
            <RefreshCw size={15} />
            Refresh
          </button>
          <button
            type="button"
            className="sa-btn-primary"
            onClick={() => openAddModal('EPF_LIMIT')}
            style={PORTAL_UI.btnPrimary}
          >
            <Plus size={16} />
            Add / Update Rate
          </button>
        </div>
      </div>

      {/* Info Banner */}
      <div
        style={{
          ...PORTAL_UI.card,
          padding: '14px 18px',
          background: '#ECFEFF',
          border: '1px solid #A5F3FC',
          display: 'flex',
          alignItems: 'flex-start',
          gap: 12,
        }}
      >
        <Scale size={18} color="#0E7490" style={{ flexShrink: 0, marginTop: 2 }} />
        <div style={{ fontSize: 13, color: '#155E75', lineHeight: 1.5 }}>
          <strong>How payroll resolves statutory values:</strong> Each monthly payroll automatically uses the value effective on the <strong>last calendar day of that payroll month</strong>. Processed and paid payslips store a permanent snapshot and are never changed by future updates. To fix a wrong entry, add a new row with the <strong>same key and Effective From date</strong> — the latest saved row wins while the old row remains in history.
        </div>
      </div>

      {error && (
        <div
          style={{
            ...PORTAL_UI.card,
            background: '#FEF2F2',
            border: '1px solid #FECACA',
            color: '#B91C1C',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <span style={{ fontSize: 13.5, fontWeight: 600 }}>{error}</span>
          <button type="button" onClick={() => void loadSettings()} style={PORTAL_UI.btnPrimary}>
            Retry
          </button>
        </div>
      )}

      {/* Active Effective Values Grid */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <h2 style={PORTAL_UI.sectionTitle}>
            Active Values on {formatDateDDMMYYYY(asOfDate)}
          </h2>
          <span style={{ fontSize: 12.5, color: '#64748B' }}>
            Companies view these values read-only in Payroll Settings
          </span>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
            gap: 16,
          }}
        >
          {allSettingKeys.map((key) => {
            const rec = resolvedAsOf.records[key];
            const meta = KNOWN_KEY_DEFAULTS[key];
            const unit = rec?.unit || meta?.unit || 'INR';
            return (
              <div
                key={key}
                style={{
                  ...PORTAL_UI.card,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <code
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        padding: '3px 8px',
                        borderRadius: 6,
                        background: '#ECFEFF',
                        color: '#0E7490',
                      }}
                    >
                      {key}
                    </code>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        padding: '2px 8px',
                        borderRadius: 9999,
                        background: rec ? '#DCFCE7' : '#F1F5F9',
                        color: rec ? '#15803D' : '#64748B',
                      }}
                    >
                      {rec ? 'Active' : 'Not set'}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: '#334155', marginTop: 10 }}>
                    {rec?.label || meta?.label || key}
                  </div>
                  <div style={{ fontSize: 26, fontWeight: 800, color: '#1E293B', marginTop: 6 }}>
                    {rec ? formatSettingValue(rec.value, unit) : '—'}
                  </div>
                  <div style={{ fontSize: 12, color: '#64748B', marginTop: 6 }}>
                    {rec ? `Effective from ${formatDateDDMMYYYY(rec.effectiveFrom)}` : 'No effective row on this date'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, paddingTop: 10, borderTop: '1px solid #F1F5F9' }}>
                  <button
                    type="button"
                    onClick={() => openAddModal(key)}
                    style={{
                      flex: 1,
                      height: 34,
                      borderRadius: 9,
                      border: '1px solid #CBD5E1',
                      background: '#FFFFFF',
                      color: '#0E7490',
                      fontSize: 12.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    New Date / Change
                  </button>
                  {rec && (
                    <button
                      type="button"
                      onClick={() => openAddModal(key, rec)}
                      title="Correct a wrong entry on the same Effective From date"
                      style={{
                        height: 34,
                        padding: '0 10px',
                        borderRadius: 9,
                        border: '1px solid #FDE68A',
                        background: '#FFFBEB',
                        color: '#B45309',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Correct
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Full Effective-Dated Audit History Table */}
      <div style={PORTAL_UI.tableCard}>
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid #E7ECF3',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <History size={17} color="#0E7490" />
            <h2 style={PORTAL_UI.sectionTitle}>Complete Statutory Change History</h2>
            <span
              style={{
                fontSize: 12,
                fontWeight: 700,
                padding: '2px 9px',
                borderRadius: 9999,
                background: '#F1F5F9',
                color: '#475569',
              }}
            >
              {filteredHistory.length} rows
            </span>
          </div>
          <select
            value={filterKey}
            onChange={(e) => setFilterKey(e.target.value)}
            aria-label="Filter by statutory key"
            style={{ ...PORTAL_UI.select, width: 220, height: 36, fontSize: 13 }}
          >
            <option value="ALL">All Settings</option>
            {allSettingKeys.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
            <thead>
              <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3' }}>
                <th style={PORTAL_UI.th}>Setting Key</th>
                <th style={PORTAL_UI.thRight}>Value</th>
                <th style={PORTAL_UI.th}>Effective From</th>
                <th style={PORTAL_UI.th}>Status on {formatDateDDMMYYYY(asOfDate)}</th>
                <th style={PORTAL_UI.th}>Changed By</th>
                <th style={PORTAL_UI.th}>Recorded At</th>
                <th style={PORTAL_UI.th}>Notes</th>
              </tr>
            </thead>
            <tbody>
              {loading && history.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: 32, textAlign: 'center', color: '#64748B' }}>
                    Loading statutory settings...
                  </td>
                </tr>
              ) : filteredHistory.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: 32, textAlign: 'center', color: '#64748B' }}>
                    No statutory setting rows found.
                  </td>
                </tr>
              ) : (
                filteredHistory.map((row) => {
                  const isActive = activeIds.has(row.id);
                  const isFuture = row.effectiveFrom > asOfDate;
                  const statusLabel = isActive ? 'Active' : isFuture ? 'Scheduled' : 'Superseded';
                  const badgeStyle = isActive
                    ? { background: '#DCFCE7', color: '#15803D', border: '1px solid #BBF7D0' }
                    : isFuture
                      ? { background: '#ECFEFF', color: '#0E7490', border: '1px solid #A5F3FC' }
                      : { background: '#F1F5F9', color: '#64748B', border: '1px solid #E2E8F0' };
                  return (
                    <tr key={row.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                      <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>
                        <code style={{ fontWeight: 700, color: '#0E7490', fontSize: 12.5 }}>{row.settingKey}</code>
                        <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>{row.label}</div>
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'right', fontWeight: 700, color: '#1E293B', whiteSpace: 'nowrap' }}>
                        {formatSettingValue(row.value, row.unit)}
                      </td>
                      <td style={{ padding: '12px 14px', whiteSpace: 'nowrap', fontWeight: 600, color: '#334155' }}>
                        {formatDateDDMMYYYY(row.effectiveFrom)}
                      </td>
                      <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '3px 10px',
                            borderRadius: 9999,
                            fontSize: 11.5,
                            fontWeight: 700,
                            ...badgeStyle,
                          }}
                        >
                          {isActive && <CheckCircle2 size={12} />}
                          {statusLabel}
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>
                        <div style={{ fontWeight: 600, color: '#1E293B' }}>{row.changedByName}</div>
                        {row.changedByEmail && (
                          <div style={{ fontSize: 11.5, color: '#64748B' }}>{row.changedByEmail}</div>
                        )}
                      </td>
                      <td style={{ padding: '12px 14px', whiteSpace: 'nowrap', color: '#475569' }}>
                        {formatDateTimeDDMMYYYY(row.createdAt)}
                      </td>
                      <td style={{ padding: '12px 14px', color: '#475569', maxWidth: 280 }}>
                        {row.notes || '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Update Statutory Setting Modal */}
      {showAddModal && (
        <div style={PORTAL_UI.modalOverlay}>
          <div
            style={{
              width: '100%',
              maxWidth: 540,
              background: '#FFFFFF',
              borderRadius: 20,
              border: '1px solid #E7ECF3',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.14)',
              overflow: 'hidden',
            }}
          >
            <div style={PORTAL_UI.modalHeader}>
              <div>
                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1E293B' }}>
                  Add Effective-Dated Statutory Value
                </h3>
                <p style={{ margin: '2px 0 0', fontSize: 12.5, color: '#64748B' }}>
                  Appends a new history row — never overwrites or deletes existing rows.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowAddModal(false);
                  setShowConfirmDialog(false);
                }}
                style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', padding: 4 }}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            {!showConfirmDialog ? (
              <>
                <div style={PORTAL_UI.modalBody}>
                  {formError && (
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: '#FEF2F2',
                        border: '1px solid #FECACA',
                        color: '#B91C1C',
                        fontSize: 13,
                        fontWeight: 600,
                      }}
                    >
                      {formError}
                    </div>
                  )}

                  <div className="sa-form-grid-2">
                    <div>
                      <label style={PORTAL_UI.label}>Statutory Setting *</label>
                      <select
                        value={formKey}
                        onChange={(e) => handleKeySelectChange(e.target.value)}
                        style={PORTAL_UI.select}
                      >
                        {Object.keys(KNOWN_KEY_DEFAULTS).map((k) => (
                          <option key={k} value={k}>
                            {k}
                          </option>
                        ))}
                        <option value="__CUSTOM__">+ Custom Setting Key...</option>
                      </select>
                    </div>
                    <div>
                      <label style={PORTAL_UI.label}>Effective From *</label>
                      <input
                        type="date"
                        value={formEffectiveFrom}
                        onChange={(e) => setFormEffectiveFrom(e.target.value)}
                        style={PORTAL_UI.input}
                      />
                    </div>
                  </div>

                  {formKey === '__CUSTOM__' && (
                    <div>
                      <label style={PORTAL_UI.label}>Custom Key (UPPER_SNAKE_CASE) *</label>
                      <input
                        type="text"
                        placeholder="e.g. BONUS_WAGE_LIMIT"
                        value={customKey}
                        onChange={(e) => setCustomKey(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))}
                        style={PORTAL_UI.input}
                      />
                    </div>
                  )}

                  <div>
                    <label style={PORTAL_UI.label}>Display Label *</label>
                    <input
                      type="text"
                      value={formLabel}
                      onChange={(e) => setFormLabel(e.target.value)}
                      style={PORTAL_UI.input}
                    />
                  </div>

                  <div className="sa-form-grid-2">
                    <div>
                      <label style={PORTAL_UI.label}>New Value *</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        placeholder={formUnit === 'PERCENT' ? 'e.g. 12 or 0.75' : 'e.g. 25000'}
                        value={formValue}
                        onChange={(e) => setFormValue(e.target.value)}
                        style={PORTAL_UI.input}
                      />
                    </div>
                    <div>
                      <label style={PORTAL_UI.label}>Unit *</label>
                      <select
                        value={formUnit}
                        onChange={(e) => setFormUnit(e.target.value as StatutorySettingUnit)}
                        style={PORTAL_UI.select}
                      >
                        <option value="INR">Currency (₹ INR)</option>
                        <option value="PERCENT">Percentage (%)</option>
                        <option value="NUMBER">Plain Number</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label style={PORTAL_UI.label}>Reason / Gazette Reference</label>
                    <textarea
                      rows={2}
                      placeholder="e.g. EPFO circular update or correction of typo in earlier entry"
                      value={formNotes}
                      onChange={(e) => setFormNotes(e.target.value)}
                      style={PORTAL_UI.textarea}
                    />
                  </div>

                  {isSameDateOverwriteCorrection && previousEffectiveOnTargetDate && (
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: '#FFFBEB',
                        border: '1px solid #FDE68A',
                        color: '#92400E',
                        fontSize: 12.5,
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 8,
                      }}
                    >
                      <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                      <span>
                        <strong>Same-date correction detected:</strong> An entry already exists for <code>{resolvedTargetKey}</code> on {formatDateDDMMYYYY(formEffectiveFrom)} ({formatSettingValue(previousEffectiveOnTargetDate.value, previousEffectiveOnTargetDate.unit)}). Saving will append this newer row so it takes precedence while keeping the previous entry in audit history.
                      </span>
                    </div>
                  )}
                </div>

                <div style={PORTAL_UI.modalFooter}>
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    style={PORTAL_UI.btnSecondary}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleProceedToConfirm}
                    style={PORTAL_UI.btnPrimary}
                  >
                    Review & Confirm
                  </button>
                </div>
              </>
            ) : (
              /* Mandatory Confirmation Box (Addition 3) */
              <>
                <div style={PORTAL_UI.modalBody}>
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 12,
                      background: '#FFFBEB',
                      border: '1px solid #FCD34D',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 10,
                    }}
                  >
                    <ShieldAlert size={20} color="#B45309" style={{ flexShrink: 0, marginTop: 2 }} />
                    <div style={{ fontSize: 13.5, color: '#78350F', lineHeight: 1.5 }}>
                      <strong>Platform-wide Payroll Impact Confirmation</strong>
                      <div style={{ marginTop: 4 }}>
                        This change applies to <strong>all companies</strong> for payroll periods ending on or after <strong>{formatDateDDMMYYYY(formEffectiveFrom)}</strong>. Already processed and paid payrolls will <strong>never</strong> be changed.
                      </div>
                    </div>
                  </div>

                  <div
                    style={{
                      padding: 14,
                      borderRadius: 12,
                      background: '#F8FAFC',
                      border: '1px solid #E2E8F0',
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: 12,
                      fontSize: 13,
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 600 }}>SETTING KEY</div>
                      <div style={{ fontWeight: 700, color: '#0E7490', marginTop: 2 }}>{resolvedTargetKey}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 600 }}>EFFECTIVE FROM</div>
                      <div style={{ fontWeight: 700, color: '#1E293B', marginTop: 2 }}>{formatDateDDMMYYYY(formEffectiveFrom)}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 600 }}>PREVIOUS VALUE ON THIS DATE</div>
                      <div style={{ fontWeight: 700, color: '#64748B', marginTop: 2 }}>
                        {previousEffectiveOnTargetDate
                          ? formatSettingValue(previousEffectiveOnTargetDate.value, previousEffectiveOnTargetDate.unit)
                          : 'None'}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 600 }}>NEW VALUE</div>
                      <div style={{ fontWeight: 800, color: '#0E7490', fontSize: 15, marginTop: 2 }}>
                        {formatSettingValue(Number(formValue), formUnit)}
                      </div>
                    </div>
                    {formNotes.trim() && (
                      <div style={{ gridColumn: '1 / -1' }}>
                        <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 600 }}>NOTES</div>
                        <div style={{ color: '#334155', marginTop: 2 }}>{formNotes.trim()}</div>
                      </div>
                    )}
                  </div>
                </div>

                <div style={PORTAL_UI.modalFooter}>
                  <button
                    type="button"
                    onClick={() => setShowConfirmDialog(false)}
                    disabled={saving}
                    style={PORTAL_UI.btnSecondary}
                  >
                    Back to Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleConfirmSave()}
                    disabled={saving}
                    style={PORTAL_UI.btnPrimary}
                  >
                    {saving ? 'Saving...' : 'Confirm & Save for All Companies'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
