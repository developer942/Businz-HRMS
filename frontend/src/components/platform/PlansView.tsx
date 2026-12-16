import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, Edit3, Info, Layers, Lock, Shield, X } from 'lucide-react';
import { saasService, type SaasPlanRecord } from '../../services/saasService';
import { formatCurrencyINR, isLocalTestEnvironment } from './portalHelpers';
import { PortalStateCard } from './PortalStateCard';

interface PlansViewProps {
  plans: SaasPlanRecord[];
  moduleCatalog: Array<{ moduleKey: string; displayName: string; category: string; isCore?: boolean }>;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onUpdated: () => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

export const PlansView: React.FC<PlansViewProps> = ({
  plans,
  moduleCatalog,
  loading = false,
  error = null,
  onRetry,
  onUpdated,
  onNotify,
}) => {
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
  const [applyToExistingCompanies, setApplyToExistingCompanies] = useState(false);
  const [reason, setReason] = useState('');

  const localTest = isLocalTestEnvironment();

  const groupedCatalog = useMemo(() => {
    const map = new Map<string, Array<{ moduleKey: string; displayName: string; category: string; isCore?: boolean }>>();
    for (const m of moduleCatalog) {
      const cat = m.category || 'General';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(m);
    }
    return Array.from(map.entries());
  }, [moduleCatalog]);

  const coreKeys = useMemo(() => moduleCatalog.filter((m) => m.isCore).map((m) => m.moduleKey), [moduleCatalog]);
  const allModuleKeys = useMemo(() => moduleCatalog.map((m) => m.moduleKey), [moduleCatalog]);
  const isAllSelected = allModuleKeys.length > 0 && allModuleKeys.every((k) => selectedModules.includes(k) || coreKeys.includes(k));

  const openEditor = (p: SaasPlanRecord) => {
    setEditing(p);
    setName(p.name);
    setMonthlyPrice(String(p.monthlyPrice ?? 0));
    setAnnualPrice(String(p.annualPrice ?? 0));
    setMaxEmployees(p.maxEmployees !== null && p.maxEmployees !== undefined ? String(p.maxEmployees) : '');
    setTrialDays(String(p.defaultTrialDays ?? 3));
    setGraceDays(String(p.defaultGraceDays ?? 7));
    setIsActive(p.isActive);
    setSelectedModules(Array.from(new Set([...(p.modules || []), ...coreKeys])));
    setApplyToExistingCompanies(false);
    setReason('');
  };

  const toggleMod = (key: string, isCore?: boolean) => {
    if (isCore) return;
    setSelectedModules((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const toggleAllModules = () => {
    if (isAllSelected) {
      setSelectedModules([...coreKeys]);
    } else {
      setSelectedModules([...allModuleKeys]);
    }
  };

  const toggleCategory = (items: Array<{ moduleKey: string; isCore?: boolean }>) => {
    const nonCore = items.filter((i) => !i.isCore).map((i) => i.moduleKey);
    const allInCatSelected = nonCore.every((k) => selectedModules.includes(k));
    if (allInCatSelected) {
      setSelectedModules((prev) => prev.filter((k) => !nonCore.includes(k)));
    } else {
      setSelectedModules((prev) => Array.from(new Set([...prev, ...nonCore])));
    }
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
        moduleKeys: Array.from(new Set([...selectedModules, ...coreKeys])),
        applyToExistingCompanies,
        reason: reason.trim() || `Updated ${editing.name} configuration`,
      });
      setEditing(null);
      onNotify(
        'success',
        applyToExistingCompanies
          ? `${name || editing.name} saved and applied to existing companies on this plan.`
          : `${name || editing.name} saved. Existing companies keep their locked limits and pricing.`
      );
      onUpdated();
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not save plan.');
    } finally {
      setSaving(false);
    }
  };

  if (loading && plans.length === 0) {
    return <PortalStateCard variant="loading" message="Loading subscription plans…" />;
  }
  if (error && plans.length === 0) {
    return <PortalStateCard variant="error" title="Unable to Load Plans" message={error} onRetry={onRetry} />;
  }

  const commercialOrder = ['BASIC', 'STANDARD', 'ADVANCED', 'CUSTOM'];
  const commercialPlans = plans
    .filter((p) => p.code !== 'GRANDFATHERED_VRM')
    .sort((a, b) => {
      const ia = commercialOrder.indexOf(a.code.toUpperCase());
      const ib = commercialOrder.indexOf(b.code.toUpperCase());
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  const legacyPlan = plans.find((p) => p.code === 'GRANDFATHERED_VRM');

  if (commercialPlans.length === 0 && !legacyPlan) {
    return <PortalStateCard variant="empty" title="No Subscription Plans Found" message="No subscription plans are configured in the database yet." />;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700, color: '#1E293B' }}>Plans</h2>
        <p style={{ margin: '4px 0 0', fontSize: 14, color: '#64748B' }}>
          Configure Basic, Standard, Advanced, and Custom plan pricing, employee limits, trial days, grace period, and HRMS modules.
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
          <strong>Existing companies are protected:</strong> Editing a plan applies only to new signups unless you explicitly choose to apply changes to existing companies. Plans with price 0 show "Price not set" — Free Trials are allowed, while Paid assignment is blocked.
        </div>
      </div>

      {/* 4 Commercial Plan Cards: Basic, Standard, Advanced, Custom */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
        {commercialPlans.map((p) => (
          <div
            key={p.id}
            data-testid={`plan-card-${p.code}`}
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
                  {p.assignedCompaniesCount} {p.assignedCompaniesCount === 1 ? 'company using it' : 'companies using it'}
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
                  <div style={{ fontSize: 18, fontWeight: 700, color: '#0E7490' }}>Custom pricing</div>
                  <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                    Set price, employee limit, and modules separately per company
                  </div>
                </div>
              ) : p.priceNotSet ? (
                <div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#B45309', fontSize: 15, fontWeight: 700 }}>
                    <AlertTriangle size={15} /> Price not set
                  </div>
                  <div style={{ fontSize: 12, color: '#92400E', marginTop: 4 }}>
                    Trial is allowed · Paid assignment is blocked until prices are set.
                  </div>
                </div>
              ) : (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                    <div>
                      <span style={{ fontSize: 21, fontWeight: 700, color: '#1E293B' }}>
                        {formatCurrencyINR(p.monthlyPrice, p.currency)}
                      </span>
                      <span style={{ fontSize: 12, color: '#64748B' }}> / month</span>
                    </div>
                    <div style={{ fontSize: 12, color: '#0E7490', fontWeight: 600 }}>
                      {p.annualPrice > 0 ? `${formatCurrencyINR(p.annualPrice, p.currency)} / year` : 'Yearly: Price not set'}
                    </div>
                  </div>
                  {localTest && (
                    <div style={{ marginTop: 6 }}>
                      <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', padding: '2px 7px', borderRadius: 9999, background: '#FEF3C7', color: '#92400E' }}>
                        Local Test Price
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Limits & Trial/Grace */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 13 }}>
              <div style={{ padding: '8px 10px', borderRadius: 10, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11, color: '#64748B' }}>Employee Limit</div>
                <div style={{ fontWeight: 700, color: '#1E293B', marginTop: 2 }}>
                  {p.maxEmployees ? `${p.maxEmployees} active` : 'Custom'}
                </div>
              </div>
              <div style={{ padding: '8px 10px', borderRadius: 10, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11, color: '#64748B' }}>Trial / Grace Days</div>
                <div style={{ fontWeight: 700, color: '#1E293B', marginTop: 2 }}>
                  {p.defaultTrialDays}d / {p.defaultGraceDays}d
                </div>
              </div>
            </div>

            {/* Modules count */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: '#475569' }}>
              <Layers size={15} color="#0E7490" />
              <span>
                <strong>{p.modules.length}</strong> modules included
              </span>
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
              <Edit3 size={14} /> Edit Plan
            </button>
          </div>
        ))}
      </div>

      {/* Legacy Plan Notice (VRM Structures) */}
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
                Unlimited active employees, all modules enabled, no expiry, and no suspension.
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
              maxWidth: 780,
              maxHeight: '90vh',
              overflow: 'hidden',
              background: '#FFFFFF',
              borderRadius: 20,
              border: '1px solid #E7ECF3',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div style={{ padding: '16px 24px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1E293B' }}>Edit {editing.name}</h3>
                <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748B' }}>
                  Configure prices, limits, trial/grace days, and included modules by category.
                </p>
              </div>
              <button type="button" onClick={() => setEditing(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748B' }} aria-label="Close">
                <X size={20} />
              </button>
            </div>

            <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14, flex: 1, minHeight: 0, overflowY: 'auto' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Plan Name</label>
                  <input value={name} onChange={(e) => setName(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Status</label>
                  <select value={isActive ? 'ACTIVE' : 'INACTIVE'} onChange={(e) => setIsActive(e.target.value === 'ACTIVE')} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, background: '#FFFFFF' }}>
                    <option value="ACTIVE">Active</option>
                    <option value="INACTIVE">Inactive</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, whiteSpace: 'nowrap' }}>
                    Monthly (₹){localTest ? ' · Test' : ''}
                  </label>
                  <input type="number" min={0} value={monthlyPrice} onChange={(e) => setMonthlyPrice(e.target.value)} style={{ width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, whiteSpace: 'nowrap' }}>
                    Yearly (₹){localTest ? ' · Test' : ''}
                  </label>
                  <input type="number" min={0} value={annualPrice} onChange={(e) => setAnnualPrice(e.target.value)} style={{ width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, whiteSpace: 'nowrap' }}>Employee Limit</label>
                  <input type="number" min={1} value={maxEmployees} onChange={(e) => setMaxEmployees(e.target.value)} placeholder="Custom" style={{ width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, whiteSpace: 'nowrap' }}>Trial Days</label>
                  <input type="number" min={0} max={365} value={trialDays} onChange={(e) => setTrialDays(e.target.value)} style={{ width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4, whiteSpace: 'nowrap' }}>Grace Days</label>
                  <input type="number" min={0} max={90} value={graceDays} onChange={(e) => setGraceDays(e.target.value)} style={{ width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }} />
                </div>
              </div>

              {/* Modules Grouped by Category with On/Off Switches & Select All */}
              <div style={{ border: '1px solid #E2E8F0', borderRadius: 14, overflow: 'hidden' }}>
                <div
                  style={{
                    padding: '10px 14px',
                    background: '#F8FAFC',
                    borderBottom: '1px solid #E2E8F0',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#1E293B' }}>
                    Included Modules ({selectedModules.length} / {allModuleKeys.length} enabled)
                  </div>
                  <button
                    type="button"
                    onClick={toggleAllModules}
                    style={{
                      padding: '5px 12px',
                      borderRadius: 9,
                      border: '1px solid #0E7490',
                      background: isAllSelected ? '#0E7490' : '#ECFEFF',
                      color: isAllSelected ? '#FFFFFF' : '#0E7490',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {isAllSelected ? 'Deselect Optional' : 'Select All'}
                  </button>
                </div>

                <div style={{ maxHeight: 240, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {groupedCatalog.map(([category, items]) => {
                    const nonCore = items.filter((i) => !i.isCore);
                    const allCatSelected = nonCore.length > 0 && nonCore.every((i) => selectedModules.includes(i.moduleKey));
                    return (
                      <div key={category}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                          <span style={{ fontSize: 12, fontWeight: 700, color: '#0E7490', textTransform: 'uppercase', letterSpacing: 0.4 }}>
                            {category}
                          </span>
                          {nonCore.length > 0 && (
                            <button
                              type="button"
                              onClick={() => toggleCategory(items)}
                              style={{ background: 'none', border: 'none', color: '#0E7490', fontSize: 12, fontWeight: 600, cursor: 'pointer', padding: 0 }}
                            >
                              {allCatSelected ? 'Clear category' : 'Select all'}
                            </button>
                          )}
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                          {items.map((m) => {
                            const checked = Boolean(m.isCore) || selectedModules.includes(m.moduleKey);
                            return (
                              <div
                                key={m.moduleKey}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  padding: '8px 10px',
                                  borderRadius: 10,
                                  border: checked ? '1px solid #A5F3FC' : '1px solid #E2E8F0',
                                  background: checked ? '#F8FEFF' : '#FAFBFD',
                                }}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 500, color: '#1E293B' }}>
                                  <span>{m.displayName}</span>
                                  {m.isCore && (
                                    <span title="Core module" style={{ display: 'inline-flex' }}>
                                      <Lock size={11} color="#64748B" />
                                    </span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={checked}
                                  aria-label={m.displayName}
                                  disabled={Boolean(m.isCore)}
                                  onClick={() => toggleMod(m.moduleKey, m.isCore)}
                                  style={{
                                    width: 36,
                                    height: 20,
                                    borderRadius: 9999,
                                    border: 'none',
                                    padding: 2,
                                    background: checked ? '#0E7490' : '#CBD5E1',
                                    cursor: m.isCore ? 'not-allowed' : 'pointer',
                                    opacity: m.isCore ? 0.65 : 1,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: checked ? 'flex-end' : 'flex-start',
                                    flexShrink: 0,
                                  }}
                                >
                                  <span style={{ width: 16, height: 16, borderRadius: 9999, background: '#FFFFFF' }} />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Explicit opt-in for applying changes to existing companies (OFF by default) */}
              {editing.assignedCompaniesCount > 0 && (
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    padding: '12px 14px',
                    borderRadius: 12,
                    background: applyToExistingCompanies ? '#FEF3C7' : '#F8FAFC',
                    border: applyToExistingCompanies ? '1px solid #FDE68A' : '1px solid #E2E8F0',
                    cursor: 'pointer',
                    fontSize: 13,
                    color: '#334155',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={applyToExistingCompanies}
                    onChange={(e) => setApplyToExistingCompanies(e.target.checked)}
                    style={{ accentColor: '#0E7490', marginTop: 2 }}
                  />
                  <div>
                    <strong style={{ color: '#1E293B' }}>
                      Also apply these changes to the {editing.assignedCompaniesCount} existing {editing.assignedCompaniesCount === 1 ? 'company' : 'companies'} on this plan
                    </strong>
                    <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                      Leave unchecked (recommended) so existing companies keep their current prices, limits, and modules untouched.
                    </div>
                  </div>
                </label>
              )}

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Reason for Change (recorded in Activity Log)</label>
                <input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Configured local test pricing for Basic plan"
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                />
              </div>
            </div>

            <div style={{ padding: '14px 24px', borderTop: '1px solid #E7ECF3', display: 'flex', justifyContent: 'flex-end', gap: 10, flexShrink: 0, background: '#FFFFFF' }}>
              <button type="button" onClick={() => setEditing(null)} style={{ padding: '9px 16px', borderRadius: 12, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#334155', fontWeight: 600, cursor: 'pointer' }}>
                Cancel
              </button>
              <button
                type="button"
                data-testid="save-plan-btn"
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
