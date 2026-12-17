import React, { useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, Check, Edit3, Info, Layers, Lock, Shield, X } from 'lucide-react';
import {
  saasService,
  type PlanUpdateImpactPreview,
  type SaasPlanRecord,
} from '../../services/saasService';
import { PORTAL_UI, formatCurrencyINR, isLocalTestEnvironment } from './portalHelpers';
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
  const [loadingImpact, setLoadingImpact] = useState(false);
  const [impactPreview, setImpactPreview] = useState<PlanUpdateImpactPreview | null>(null);
  const [showApplyConfirm, setShowApplyConfirm] = useState(false);

  const [name, setName] = useState('');
  const [monthlyPrice, setMonthlyPrice] = useState('0');
  const [annualPrice, setAnnualPrice] = useState('0');
  const [maxEmployees, setMaxEmployees] = useState('');
  const [trialDays, setTrialDays] = useState('3');
  const [graceDays, setGraceDays] = useState('7');
  const [isActive, setIsActive] = useState(true);
  const [selectedModules, setSelectedModules] = useState<string[]>([]);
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
    setImpactPreview(null);
    setShowApplyConfirm(false);
    setName(p.name);
    setMonthlyPrice(String(p.monthlyPrice ?? 0));
    setAnnualPrice(String(p.annualPrice ?? 0));
    setMaxEmployees(p.maxEmployees !== null && p.maxEmployees !== undefined ? String(p.maxEmployees) : '');
    setTrialDays(String(p.defaultTrialDays ?? 3));
    setGraceDays(String(p.defaultGraceDays ?? 7));
    setIsActive(p.isActive);
    setSelectedModules(Array.from(new Set([...(p.modules || []), ...coreKeys])));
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

  const finalModuleKeys = useMemo(
    () => Array.from(new Set([...selectedModules, ...coreKeys])),
    [selectedModules, coreKeys]
  );

  const handleRequestSave = async () => {
    if (!editing) return;
    setLoadingImpact(true);
    try {
      const preview = await saasService.previewPlanImpact(editing.code, finalModuleKeys);
      setImpactPreview(preview);
      setShowApplyConfirm(true);
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not load existing companies for this plan.');
    } finally {
      setLoadingImpact(false);
    }
  };

  const handleConfirmSave = async (applyToExisting: boolean) => {
    if (!editing) return;
    setSaving(true);
    try {
      const saved = await saasService.upsertPlan({
        code: editing.code,
        name: name.trim() || editing.name,
        monthlyPrice: Number(monthlyPrice || 0),
        annualPrice: Number(annualPrice || 0),
        maxEmployees: maxEmployees.trim() === '' ? null : Number(maxEmployees),
        defaultTrialDays: Number(trialDays || 3),
        defaultGraceDays: Number(graceDays || 7),
        isCustom: editing.isCustom,
        isActive,
        moduleKeys: finalModuleKeys,
        applyToExistingCompanies: applyToExisting,
        reason: reason.trim() || `Updated ${editing.name} configuration`,
      });
      const updatedCount = saved?.propagationSummary?.updatedCompaniesCount ?? impactPreview?.affectedCompaniesCount ?? 0;
      const keptCount = saved?.propagationSummary?.keptOverridesCount ?? impactPreview?.keptOverrides.length ?? 0;
      setShowApplyConfirm(false);
      setImpactPreview(null);
      setEditing(null);
      onNotify(
        'success',
        applyToExisting
          ? `${name || editing.name} saved and applied to ${updatedCount} existing ${updatedCount === 1 ? 'company' : 'companies'}${keptCount > 0 ? ` (${keptCount} company-specific ${keptCount === 1 ? 'override' : 'overrides'} kept)` : ''}. VRM Structures unchanged.`
          : `${name || editing.name} saved for new companies only. Existing companies keep their current modules, limits, and pricing.`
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: PORTAL_UI.gap }}>
      {/* Single Page Title */}
      <div className="sa-page-header">
        <div className="sa-page-header-left">
          <h2 style={PORTAL_UI.pageTitle}>Plans</h2>
          <p style={PORTAL_UI.pageSubtitle}>
            Configure Basic, Standard, Advanced, and Custom pricing, limits, trial days, and HRMS modules.
          </p>
        </div>
      </div>

      {/* Safeguard Info Banner */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '12px 18px',
          borderRadius: 12,
          background: '#ECFEFF',
          border: '1px solid #A5F3FC',
          color: '#0E7490',
          fontSize: 13,
          lineHeight: 1.45,
        }}
      >
        <Info size={16} style={{ flexShrink: 0 }} />
        <div>
          <strong>Existing companies are protected:</strong> Editing a plan applies only to new signups unless you explicitly choose to apply changes to existing companies. Plans with price 0 allow Free Trials only.
        </div>
      </div>

      {/* 4 Equal-Height Commercial Plan Cards: Basic, Standard, Advanced, Custom */}
      <div className="sa-plans-grid">
        {commercialPlans.map((p) => (
          <div
            key={p.id}
            data-testid={`plan-card-${p.code}`}
            style={{
              ...PORTAL_UI.card,
              border: p.priceNotSet ? '1px solid #FDE68A' : '1px solid #E7ECF3',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              height: '100%',
              opacity: p.isActive ? 1 : 0.72,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, minHeight: 44 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 16, fontWeight: 700, color: '#1E293B', lineHeight: 1.25 }}>{p.name}</div>
                <div style={{ fontSize: 12, color: '#64748B', marginTop: 3 }}>
                  {p.assignedCompaniesCount} {p.assignedCompaniesCount === 1 ? 'company using it' : 'companies using it'}
                </div>
              </div>
              <span
                style={{
                  padding: '3px 9px',
                  borderRadius: 9999,
                  fontSize: 11.5,
                  fontWeight: 600,
                  background: p.isActive ? '#DCFCE7' : '#F1F5F9',
                  color: p.isActive ? '#15803D' : '#64748B',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                {p.isActive ? 'Active' : 'Inactive'}
              </span>
            </div>

            {/* Pricing (equal minHeight across all 4 cards) */}
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 12,
                background: '#F8FAFC',
                border: '1px solid #F1F5F9',
                minHeight: 84,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                boxSizing: 'border-box',
              }}
            >
              {p.isCustom ? (
                <div>
                  <div style={{ fontSize: 17, fontWeight: 700, color: '#0E7490' }}>Custom pricing</div>
                  <div style={{ fontSize: 12, color: '#64748B', marginTop: 4, lineHeight: 1.4 }}>
                    Set price, employee limit, and modules per company
                  </div>
                </div>
              ) : p.priceNotSet ? (
                <div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#B45309', fontSize: 15, fontWeight: 700 }}>
                    <AlertTriangle size={15} /> Price not set
                  </div>
                  <div style={{ fontSize: 12, color: '#92400E', marginTop: 4, lineHeight: 1.4 }}>
                    Trial allowed · Paid blocked until prices are set.
                  </div>
                </div>
              ) : (
                <div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 4, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 20, fontWeight: 700, color: '#1E293B', fontVariantNumeric: 'tabular-nums' }}>
                      {formatCurrencyINR(p.monthlyPrice, p.currency)}
                    </span>
                    <span style={{ fontSize: 12, color: '#64748B' }}>/ month</span>
                  </div>
                  <div style={{ fontSize: 12, color: '#0E7490', fontWeight: 600, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
                    {p.annualPrice > 0 ? `${formatCurrencyINR(p.annualPrice, p.currency)} / year` : 'Yearly: Price not set'}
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
              <div style={{ padding: '10px 10px', borderRadius: 10, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11, color: '#64748B' }}>Employee Limit</div>
                <div style={{ fontWeight: 700, color: '#1E293B', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                  {p.maxEmployees ? `${p.maxEmployees} active` : 'Custom'}
                </div>
              </div>
              <div style={{ padding: '10px 10px', borderRadius: 10, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11, color: '#64748B' }}>Trial / Grace</div>
                <div style={{ fontWeight: 700, color: '#1E293B', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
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
              className="sa-btn-secondary"
              onClick={() => openEditor(p)}
              style={{
                ...PORTAL_UI.btnSecondary,
                marginTop: 'auto',
                width: '100%',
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
            ...PORTAL_UI.card,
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
                flexShrink: 0,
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
          <span style={{ padding: '4px 12px', borderRadius: 9999, background: '#ECFEFF', color: '#0E7490', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
            {legacyPlan.assignedCompaniesCount} company · Protected
          </span>
        </div>
      )}

      {/* Edit Plan Modal */}
      {editing && (
        <div style={PORTAL_UI.modalOverlay}>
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
            <div style={PORTAL_UI.modalHeader}>
              <div>
                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1E293B' }}>Edit {editing.name}</h3>
                <p style={{ margin: '2px 0 0', fontSize: 12.5, color: '#64748B' }}>
                  Configure prices, limits, trial/grace days, and included modules by category.
                </p>
              </div>
              <button type="button" onClick={() => setEditing(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748B', padding: 4 }} aria-label="Close">
                <X size={20} />
              </button>
            </div>

            <div style={{ ...PORTAL_UI.modalBody, flex: 1, minHeight: 0, overflowY: 'auto' }}>
              <div className="sa-form-grid-2">
                <div>
                  <label style={PORTAL_UI.label}>Plan Name</label>
                  <input value={name} onChange={(e) => setName(e.target.value)} style={PORTAL_UI.input} />
                </div>
                <div>
                  <label style={PORTAL_UI.label}>Status</label>
                  <select value={isActive ? 'ACTIVE' : 'INACTIVE'} onChange={(e) => setIsActive(e.target.value === 'ACTIVE')} style={PORTAL_UI.select}>
                    <option value="ACTIVE">Active</option>
                    <option value="INACTIVE">Inactive</option>
                  </select>
                </div>
              </div>

              <div className="sa-form-grid-2">
                <div>
                  <label style={PORTAL_UI.label}>
                    Monthly Price (₹){localTest ? ' · Test' : ''}
                  </label>
                  <input type="number" min={0} value={monthlyPrice} onChange={(e) => setMonthlyPrice(e.target.value)} style={PORTAL_UI.input} />
                </div>
                <div>
                  <label style={PORTAL_UI.label}>
                    Yearly Price (₹){localTest ? ' · Test' : ''}
                  </label>
                  <input type="number" min={0} value={annualPrice} onChange={(e) => setAnnualPrice(e.target.value)} style={PORTAL_UI.input} />
                </div>
              </div>

              <div className="sa-form-grid-3">
                <div>
                  <label style={PORTAL_UI.label}>Employee Limit</label>
                  <input type="number" min={1} value={maxEmployees} onChange={(e) => setMaxEmployees(e.target.value)} placeholder="Custom" style={PORTAL_UI.input} />
                </div>
                <div>
                  <label style={PORTAL_UI.label}>Trial Days</label>
                  <input type="number" min={0} max={365} value={trialDays} onChange={(e) => setTrialDays(e.target.value)} style={PORTAL_UI.input} />
                </div>
                <div>
                  <label style={PORTAL_UI.label}>Grace Days</label>
                  <input type="number" min={0} max={90} value={graceDays} onChange={(e) => setGraceDays(e.target.value)} style={PORTAL_UI.input} />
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

              {/* Clear explanation before clicking Save */}
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                  fontSize: 13,
                  color: '#334155',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                }}
              >
                <Shield size={16} color="#0E7490" style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <strong style={{ color: '#0F172A' }}>
                    {editing.assignedCompaniesCount} existing {editing.assignedCompaniesCount === 1 ? 'company' : 'companies'} on {editing.name}
                  </strong>
                  <div style={{ fontSize: 12, color: '#64748B', marginTop: 3, lineHeight: 1.45 }}>
                    When you click Save Plan, you will be asked whether to apply these changes to all companies on this plan or to new companies only. Any module changed separately for one company and VRM Structures are always kept safe.
                  </div>
                </div>
              </div>

              <div>
                <label style={PORTAL_UI.label}>Reason for Change (recorded in Activity Log)</label>
                <input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Updated plan module availability"
                  style={PORTAL_UI.input}
                />
              </div>
            </div>

            <div style={PORTAL_UI.modalFooter}>
              <button
                type="button"
                className="sa-btn-secondary"
                onClick={() => {
                  setShowApplyConfirm(false);
                  setImpactPreview(null);
                  setEditing(null);
                }}
                style={PORTAL_UI.btnSecondary}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="save-plan-btn"
                className="sa-btn-primary"
                disabled={saving || loadingImpact}
                onClick={handleRequestSave}
                style={PORTAL_UI.btnPrimary}
              >
                <Check size={15} /> {loadingImpact ? 'Checking companies…' : 'Save Plan'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Save Confirmation Dialog: "Apply to existing companies also?" */}
      {editing && showApplyConfirm && impactPreview && (
        <div
          data-testid="plan-apply-confirm-dialog"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.56)',
            zIndex: 1300,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            style={{
              background: '#FFFFFF',
              borderRadius: 20,
              width: '100%',
              maxWidth: 560,
              maxHeight: '88vh',
              overflowY: 'auto',
              boxShadow: '0 24px 48px rgba(15, 23, 42, 0.24)',
              border: '1px solid #E2E8F0',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div style={{ padding: '20px 24px 16px', borderBottom: '1px solid #E7ECF3', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#0F172A' }}>
                  Apply to existing companies also?
                </h3>
                <p style={{ margin: '6px 0 0', fontSize: 13, color: '#475569', lineHeight: 1.45 }}>
                  <strong data-testid="impact-companies-count" style={{ color: '#0E7490' }}>
                    {impactPreview.affectedCompaniesCount}{' '}
                    {impactPreview.affectedCompaniesCount === 1 ? 'company' : 'companies'}
                  </strong>{' '}
                  on <strong>{impactPreview.planName}</strong> will change if you choose Yes. VRM Structures will never change, and no existing data will be deleted.
                </p>
              </div>
              <button
                type="button"
                aria-label="Back to Edit Plan"
                onClick={() => setShowApplyConfirm(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748B', padding: 4 }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: '18px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              {(impactPreview.modulesTurningOff.length > 0 || impactPreview.modulesTurningOn.length > 0) && (
                <div style={{ padding: '12px 14px', borderRadius: 12, background: '#F8FAFC', border: '1px solid #E2E8F0', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#0F172A', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                    Module Changes in {impactPreview.planName}
                  </div>
                  {impactPreview.modulesTurningOff.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 700, color: '#B91C1C' }}>Turning OFF:</span>
                      {impactPreview.modulesTurningOff.map((m) => (
                        <span
                          key={m.moduleKey}
                          style={{ fontSize: 12, fontWeight: 600, padding: '2px 9px', borderRadius: 9999, background: '#FEE2E2', color: '#991B1B' }}
                        >
                          {m.displayName}
                        </span>
                      ))}
                    </div>
                  )}
                  {impactPreview.modulesTurningOn.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 700, color: '#15803D' }}>Turning ON:</span>
                      {impactPreview.modulesTurningOn.map((m) => (
                        <span
                          key={m.moduleKey}
                          style={{ fontSize: 12, fontWeight: 600, padding: '2px 9px', borderRadius: 9999, background: '#DCFCE7', color: '#166534' }}
                        >
                          {m.displayName}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {impactPreview.affectedCompanies.length > 0 && (
                <div style={{ padding: '12px 14px', borderRadius: 12, background: '#ECFEFF', border: '1px solid #A5F3FC' }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#0E7490', marginBottom: 6 }}>
                    Companies on {impactPreview.planName} ({impactPreview.affectedCompaniesCount})
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {impactPreview.affectedCompanies.map((c) => (
                      <span
                        key={c.companyId}
                        style={{ fontSize: 12, fontWeight: 600, padding: '3px 9px', borderRadius: 8, background: '#FFFFFF', border: '1px solid #CFFAFE', color: '#1E293B' }}
                      >
                        {c.companyName} ({c.companyCode})
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Company-specific overrides that will be KEPT untouched */}
              <div
                data-testid="kept-overrides-box"
                style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: impactPreview.keptOverrides.length > 0 ? '#FFFBEB' : '#F8FAFC',
                  border: impactPreview.keptOverrides.length > 0 ? '1px solid #FCD34D' : '1px solid #E2E8F0',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: impactPreview.keptOverrides.length > 0 ? '#92400E' : '#334155', marginBottom: 6 }}>
                  <Shield size={14} color={impactPreview.keptOverrides.length > 0 ? '#B45309' : '#0E7490'} />
                  <span>
                    Company-specific module changes kept ({impactPreview.keptOverrides.length})
                  </span>
                </div>
                {impactPreview.keptOverrides.length === 0 ? (
                  <div style={{ fontSize: 12, color: '#64748B' }}>
                    No modules were changed separately for individual companies on this plan.
                  </div>
                ) : (
                  <>
                    <div style={{ fontSize: 12, color: '#92400E', marginBottom: 8 }}>
                      These modules were changed separately for one company and will NOT be overwritten:
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 150, overflowY: 'auto' }}>
                      {impactPreview.keptOverrides.map((ov) => (
                        <div
                          key={`${ov.companyId}:${ov.moduleKey}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            padding: '6px 10px',
                            borderRadius: 8,
                            background: '#FFFFFF',
                            border: '1px solid #FDE68A',
                            fontSize: 12,
                          }}
                        >
                          <div style={{ color: '#1E293B', fontWeight: 600 }}>
                            {ov.companyName} <span style={{ color: '#64748B', fontWeight: 500 }}>— {ov.displayName}</span>
                          </div>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: 9999,
                              background: ov.isEnabled ? '#DCFCE7' : '#FEE2E2',
                              color: ov.isEnabled ? '#166534' : '#991B1B',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            Kept {ov.isEnabled ? 'ON' : 'OFF'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>

            <div style={{ padding: '16px 24px', borderTop: '1px solid #E7ECF3', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <button
                type="button"
                disabled={saving}
                onClick={() => setShowApplyConfirm(false)}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#64748B',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '6px 4px',
                }}
              >
                <ArrowLeft size={14} /> Back
              </button>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                <button
                  type="button"
                  data-testid="confirm-new-companies-only-btn"
                  className="sa-btn-secondary"
                  disabled={saving}
                  onClick={() => handleConfirmSave(false)}
                  style={PORTAL_UI.btnSecondary}
                >
                  {saving ? 'Saving…' : 'No, new companies only'}
                </button>
                <button
                  type="button"
                  data-testid="confirm-apply-all-companies-btn"
                  className="sa-btn-primary"
                  disabled={saving}
                  onClick={() => handleConfirmSave(true)}
                  style={PORTAL_UI.btnPrimary}
                >
                  <Check size={15} /> {saving ? 'Applying…' : 'Yes, all companies on this plan'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
