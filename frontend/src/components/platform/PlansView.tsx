import React, { useState } from 'react';
import { AlertTriangle, Check, Edit3, Info, Layers, Shield, X } from 'lucide-react';
import { saasService, type SaasPlanRecord } from '../../services/saasService';
import { formatCurrencyINR } from './portalHelpers';

interface PlansViewProps {
  plans: SaasPlanRecord[];
  moduleCatalog: Array<{ moduleKey: string; displayName: string; category: string; isCore?: boolean }>;
  onUpdated: () => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

export const PlansView: React.FC<PlansViewProps> = ({ plans, moduleCatalog, onUpdated, onNotify }) => {
  const [editing, setEditing] = useState<SaasPlanRecord | null>(null);
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState('');
  const [monthlyPrice, setMonthlyPrice] = useState('0');
  const [annualPrice, setAnnualPrice] = useState('0');
  const [maxEmployees, setMaxEmployees] = useState('');
  const [trialDays, setTrialDays] = useState('3');
  const [graceDays, setGraceDays] = useState('7');
  const [isActive, setIsActive] = useState(true);
  const [selectedModules, setSelectedModules] = useState<string[]>([]);
  const [reason, setReason] = useState('');

  const openEditor = (p: SaasPlanRecord) => {
    setEditing(p);
    setName(p.name);
    setMonthlyPrice(String(p.monthlyPrice ?? 0));
    setAnnualPrice(String(p.annualPrice ?? 0));
    setMaxEmployees(p.maxEmployees !== null && p.maxEmployees !== undefined ? String(p.maxEmployees) : '');
    setTrialDays(String(p.defaultTrialDays ?? 3));
    setGraceDays(String(p.defaultGraceDays ?? 7));
    setIsActive(p.isActive);
    setSelectedModules(p.modules || []);
    setReason('');
  };

  const toggleMod = (key: string, isCore?: boolean) => {
    if (isCore) return;
    setSelectedModules((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const handleSave = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      await saasService.upsertPlan({
        code: editing.code,
        name: name.trim() || editing.name,
        monthlyPrice: Number(monthlyPrice || 0),
        annualPrice: Number(annualPrice || 0),
        maxEmployees: maxEmployees.trim() === '' ? null : Number(maxEmployees),
        defaultTrialDays: Number(trialDays || 3),
        defaultGraceDays: Number(graceDays || 7),
        isCustom: editing.isCustom,
        isActive,
        moduleKeys: selectedModules,
        reason: reason.trim() || `Updated ${editing.name} configuration`,
      });
      setEditing(null);
      onNotify('success', `${name || editing.name} saved. Existing customers keep their locked limits and pricing.`);
      onUpdated();
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not save plan.');
    } finally {
      setSaving(false);
    }
  };

  const commercialPlans = plans.filter((p) => p.code !== 'GRANDFATHERED_VRM');
  const legacyPlan = plans.find((p) => p.code === 'GRANDFATHERED_VRM');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700, color: '#1E293B' }}>Plans</h2>
        <p style={{ margin: '4px 0 0', fontSize: 14, color: '#64748B' }}>
          Configure pricing, employee limits, trial days, grace period, and included HRMS modules.
        </p>
      </div>

      {/* Safeguard Info Banner */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: 10,
          padding: '12px 16px',
          borderRadius: 12,
          background: '#ECFEFF',
          border: '1px solid #A5F3FC',
          color: '#0E7490',
          fontSize: 13,
        }}
      >
        <Info size={17} style={{ flexShrink: 0, marginTop: 1 }} />
        <div>
          <strong>Existing customers are protected:</strong> Editing a plan applies only to new signups or manual plan changes. Existing companies keep their locked seat limit and price until you explicitly update them.
        </div>
      </div>

      {/* Commercial Plans Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
        {commercialPlans.map((p) => (
          <div
            key={p.id}
            style={{
              background: '#FFFFFF',
              border: p.priceNotSet ? '1px solid #FDE68A' : '1px solid #E7ECF3',
              borderRadius: 16,
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
              opacity: p.isActive ? 1 : 0.72,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
              <div>
                <div style={{ fontSize: 17, fontWeight: 700, color: '#1E293B' }}>{p.name}</div>
                <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                  Code: {p.code} · {p.assignedCompaniesCount} {p.assignedCompaniesCount === 1 ? 'company' : 'companies'}
                </div>
              </div>
              <span
                style={{
                  padding: '3px 9px',
                  borderRadius: 9999,
                  fontSize: 11,
                  fontWeight: 600,
                  background: p.isActive ? '#DCFCE7' : '#F1F5F9',
                  color: p.isActive ? '#15803D' : '#64748B',
                }}
              >
                {p.isActive ? 'Active' : 'Inactive'}
              </span>
            </div>

            {/* Pricing */}
            <div style={{ padding: '12px 14px', borderRadius: 12, background: '#F8FAFC', border: '1px solid #F1F5F9' }}>
              {p.isCustom ? (
                <div>
                  <div style={{ fontSize: 20, fontWeight: 700, color: '#0E7490' }}>Custom pricing</div>
                  <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>Set price & limit per company</div>
                </div>
              ) : p.priceNotSet ? (
                <div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#B45309', fontSize: 15, fontWeight: 700 }}>
                    <AlertTriangle size={15} /> Price not set
                  </div>
                  <div style={{ fontSize: 12, color: '#92400E', marginTop: 4 }}>
                    Cannot be assigned as a paid plan to new customers until monthly or yearly price is configured.
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <div>
                    <span style={{ fontSize: 22, fontWeight: 700, color: '#1E293B' }}>
                      {formatCurrencyINR(p.monthlyPrice, p.currency)}
                    </span>
                    <span style={{ fontSize: 12, color: '#64748B' }}> / month</span>
                  </div>
                  <div style={{ fontSize: 12, color: '#0E7490', fontWeight: 600 }}>
                    {formatCurrencyINR(p.annualPrice, p.currency)} / year
                  </div>
                </div>
              )}
            </div>

            {/* Limits */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 13 }}>
              <div style={{ padding: '8px 10px', borderRadius: 10, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11, color: '#64748B' }}>Employee Limit</div>
                <div style={{ fontWeight: 700, color: '#1E293B', marginTop: 2 }}>
                  {p.maxEmployees ? `${p.maxEmployees} active` : 'Custom'}
                </div>
              </div>
              <div style={{ padding: '8px 10px', borderRadius: 10, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11, color: '#64748B' }}>Trial / Grace</div>
                <div style={{ fontWeight: 700, color: '#1E293B', marginTop: 2 }}>
                  {p.defaultTrialDays}d / {p.defaultGraceDays}d
                </div>
              </div>
            </div>

            {/* Modules count */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: '#475569' }}>
              <Layers size={15} color="#0E7490" />
              <span>{p.modules.length} included HRMS modules & integrations</span>
            </div>

            <button
              type="button"
              onClick={() => openEditor(p)}
              style={{
                marginTop: 'auto',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                padding: '9px 14px',
                borderRadius: 12,
                border: '1px solid #CBD5E1',
                background: '#FFFFFF',
                color: '#1E293B',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Edit3 size={14} /> Edit Plan & Prices
            </button>
          </div>
        ))}
      </div>

      {/* Legacy Plan Notice */}
      {legacyPlan && (
        <div
          style={{
            background: '#FFFFFF',
            border: '1px solid #E7ECF3',
            borderRadius: 16,
            padding: 18,
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span
              style={{
                width: 38,
                height: 38,
                borderRadius: 12,
                background: '#ECFEFF',
                color: '#0E7490',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <Shield size={18} />
            </span>
            <div>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#1E293B' }}>
                Legacy plan (VRM Structures)
              </div>
              <div style={{ fontSize: 13, color: '#64748B', marginTop: 2 }}>
                Founding customer plan with unlimited employees, all active modules enabled, and no automatic expiry or suspension.
              </div>
            </div>
          </div>
          <span style={{ padding: '4px 12px', borderRadius: 9999, background: '#ECFEFF', color: '#0E7490', fontSize: 12, fontWeight: 600 }}>
            {legacyPlan.assignedCompaniesCount} company · Protected
          </span>
        </div>
      )}

      {/* Edit Plan Modal */}
      {editing && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'rgba(15, 23, 42, 0.45)',
            display: 'grid',
            placeItems: 'center',
            padding: 16,
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 680,
              maxHeight: '90vh',
              overflowY: 'auto',
              background: '#FFFFFF',
              borderRadius: 20,
              border: '1px solid #E7ECF3',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)',
            }}
          >
            <div style={{ padding: '18px 24px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1E293B' }}>Edit {editing.name}</h3>
                <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748B' }}>
                  Existing companies on this plan keep their locked price and employee limit.
                </p>
              </div>
              <button type="button" onClick={() => setEditing(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748B' }}>
                <X size={20} />
              </button>
            </div>

            <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Plan Name</label>
                  <input value={name} onChange={(e) => setName(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Status</label>
                  <select value={isActive ? 'ACTIVE' : 'INACTIVE'} onChange={(e) => setIsActive(e.target.value === 'ACTIVE')} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, background: '#FFFFFF' }}>
                    <option value="ACTIVE">Active</option>
                    <option value="INACTIVE">Inactive</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Monthly Price (₹)</label>
                  <input type="number" min={0} value={monthlyPrice} onChange={(e) => setMonthlyPrice(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Yearly Price (₹)</label>
                  <input type="number" min={0} value={annualPrice} onChange={(e) => setAnnualPrice(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Employee Limit</label>
                  <input type="number" min={1} value={maxEmployees} onChange={(e) => setMaxEmployees(e.target.value)} placeholder="Custom" style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Trial Days</label>
                  <input type="number" min={0} max={365} value={trialDays} onChange={(e) => setTrialDays(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Grace Days</label>
                  <input type="number" min={0} max={90} value={graceDays} onChange={(e) => setGraceDays(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }} />
                </div>
              </div>

              <div>
                <div style={{ fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 8 }}>
                  Included Modules ({selectedModules.length} selected)
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(195px, 1fr))', gap: 8, maxHeight: 200, overflowY: 'auto', padding: 12, borderRadius: 12, border: '1px solid #E2E8F0', background: '#FAFBFD' }}>
                  {moduleCatalog.map((m) => (
                    <label key={m.moduleKey} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#334155', cursor: m.isCore ? 'not-allowed' : 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(m.isCore) || selectedModules.includes(m.moduleKey)}
                        disabled={Boolean(m.isCore)}
                        onChange={() => toggleMod(m.moduleKey, m.isCore)}
                        style={{ accentColor: '#0E7490' }}
                      />
                      <span>{m.displayName}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Reason for Change (recorded in Activity Log)</label>
                <input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Updated commercial plan pricing"
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }}
                />
              </div>
            </div>

            <div style={{ padding: '14px 24px', borderTop: '1px solid #E7ECF3', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => setEditing(null)} style={{ padding: '9px 16px', borderRadius: 12, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#334155', fontWeight: 600, cursor: 'pointer' }}>
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleSave}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 18px', borderRadius: 12, border: 'none', background: '#0E7490', color: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}
              >
                <Check size={15} /> {saving ? 'Saving…' : 'Save Plan'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
