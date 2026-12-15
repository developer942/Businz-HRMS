import React, { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Copy, Link2, ShieldCheck, X } from 'lucide-react';
import { saasService, type SaasPlanRecord } from '../../services/saasService';
import { formatCurrencyINR } from './portalHelpers';

interface AddCompanyWizardProps {
  plans: SaasPlanRecord[];
  moduleCatalog: Array<{ moduleKey: string; displayName: string; category: string; isCore?: boolean; dependsOn?: string[] }>;
  onClose: () => void;
  onCreated: (companyId: string) => void;
}

export const AddCompanyWizard: React.FC<AddCompanyWizardProps> = ({
  plans,
  moduleCatalog,
  onClose,
  onCreated,
}) => {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdResult, setCreatedResult] = useState<{
    companyId: string;
    companyName: string;
    inviteUrl?: string;
    inviteEmail?: string;
    expiresAt?: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  // Step 1: Company Details
  const [name, setName] = useState('');
  const [companyCode, setCompanyCode] = useState('');
  const [legalName, setLegalName] = useState('');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [currency, setCurrency] = useState('INR');

  // Step 2: Plan & Modules
  const selectablePlans = useMemo(
    () => plans.filter((p) => p.code !== 'GRANDFATHERED_VRM' && p.isActive),
    [plans]
  );
  const [startWithTrial, setStartWithTrial] = useState(true);
  const [planCode, setPlanCode] = useState<string>(() => selectablePlans[0]?.code || 'STANDARD');
  const [trialDays, setTrialDays] = useState<number>(7);
  const [billingCycle, setBillingCycle] = useState<'MONTHLY' | 'ANNUAL' | 'CUSTOM'>('MONTHLY');
  const [customMaxEmployees, setCustomMaxEmployees] = useState<string>('');
  const [customPrice, setCustomPrice] = useState<string>('');
  const [customModules, setCustomModules] = useState<string[]>(() =>
    moduleCatalog.filter((m) => m.isCore).map((m) => m.moduleKey)
  );

  // Step 3: First Admin (Invite Link ONLY — never plain password)
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');

  const selectedPlan = useMemo(
    () => selectablePlans.find((p) => p.code === planCode) || selectablePlans[0],
    [selectablePlans, planCode]
  );

  const isSelectedPlanBlockedForPaid = Boolean(!startWithTrial && selectedPlan?.priceNotSet);

  const toggleModule = (key: string) => {
    const meta = moduleCatalog.find((m) => m.moduleKey === key);
    if (meta?.isCore) return;
    setCustomModules((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const canAdvance = (): boolean => {
    setError(null);
    if (step === 1) {
      if (!name.trim()) {
        setError('Please enter the company name.');
        return false;
      }
      if (companyCode.trim().replace(/[^A-Za-z0-9_-]/g, '').length < 2) {
        setError('Please enter a short company code (at least 2 letters or numbers, e.g. ACME).');
        return false;
      }
      return true;
    }
    if (step === 2) {
      if (!selectedPlan) {
        setError('Please choose a plan.');
        return false;
      }
      if (isSelectedPlanBlockedForPaid) {
        setError(`"${selectedPlan.name}" has no price set yet. Start a free trial instead, or set plan prices in Plans first.`);
        return false;
      }
      if (startWithTrial && (!Number.isInteger(trialDays) || trialDays < 1 || trialDays > 365)) {
        setError('Trial duration must be between 1 and 365 days.');
        return false;
      }
      return true;
    }
    if (step === 3) {
      if (!adminName.trim()) {
        setError('Please enter the first admin name.');
        return false;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail.trim())) {
        setError('Please enter a valid admin email address.');
        return false;
      }
      return true;
    }
    return true;
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const payload: any = {
        companyCode: companyCode.trim().toUpperCase(),
        name: name.trim(),
        legalName: legalName.trim() || name.trim(),
        displayName: name.trim(),
        timezone,
        currency,
        planCode,
        startWithTrial,
        trialDays: startWithTrial ? trialDays : 0,
        billingCycle: startWithTrial ? 'CUSTOM' : billingCycle,
        adminName: adminName.trim(),
        adminEmail: adminEmail.trim().toLowerCase(),
        sendInviteLink: true,
      };
      if (planCode === 'CUSTOM' || customMaxEmployees.trim()) {
        if (customMaxEmployees.trim()) payload.maxEmployeesOverride = Number(customMaxEmployees);
        if (customPrice.trim()) payload.customPrice = Number(customPrice);
      }
      if (planCode === 'CUSTOM' && customModules.length > 0) {
        payload.moduleKeys = customModules;
      }

      const res = await saasService.registerCompany(payload);
      const companyId = res?.company?.companyId || res?.company?.id;
      const invitePath = res?.adminInvite?.invitePath;
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setCreatedResult({
        companyId,
        companyName: name.trim(),
        inviteUrl: invitePath ? `${origin}${invitePath}` : undefined,
        inviteEmail: res?.adminInvite?.email || adminEmail.trim().toLowerCase(),
        expiresAt: res?.adminInvite?.expiresAt,
      });
    } catch (err: any) {
      setError(err?.message || 'Could not create company.');
    } finally {
      setSubmitting(false);
    }
  };

  const stepLabels = ['Company Details', 'Plan & Modules', 'First Admin', 'Review'];

  return (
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
          boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)',
          border: '1px solid #E7ECF3',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '18px 24px',
            borderBottom: '1px solid #E7ECF3',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: 19, fontWeight: 700, color: '#1E293B' }}>
              {createdResult ? 'Company Created' : 'Add New Company'}
            </h3>
            <p style={{ margin: '2px 0 0', fontSize: 13, color: '#64748B' }}>
              {createdResult
                ? 'Share the secure one-time invite link with the company admin.'
                : `Step ${step} of 4 — ${stepLabels[step - 1]}`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => (createdResult ? onCreated(createdResult.companyId) : onClose())}
            style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', padding: 6 }}
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>

        {createdResult ? (
          <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div
              style={{
                padding: 16,
                borderRadius: 14,
                background: '#DCFCE7',
                border: '1px solid #BBF7D0',
                color: '#15803D',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                fontSize: 14,
                fontWeight: 600,
              }}
            >
              <Check size={18} />
              {createdResult.companyName} is ready with its own isolated workspace.
            </div>

            {createdResult.inviteUrl && (
              <div
                style={{
                  padding: 16,
                  borderRadius: 14,
                  background: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 600, color: '#1E293B' }}>
                  <Link2 size={16} color="#0E7490" />
                  One-Time Admin Invite Link
                </div>
                <p style={{ margin: '6px 0 12px', fontSize: 13, color: '#64748B' }}>
                  Send this link to <strong>{createdResult.inviteEmail}</strong>. They will set their own password securely. The link expires in 48 hours and can only be used once.
                </p>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    readOnly
                    value={createdResult.inviteUrl}
                    style={{
                      flex: 1,
                      padding: '10px 12px',
                      borderRadius: 10,
                      border: '1px solid #CBD5E1',
                      fontSize: 12,
                      color: '#334155',
                      background: '#FFFFFF',
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(createdResult.inviteUrl || '');
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '10px 14px',
                      borderRadius: 10,
                      border: 'none',
                      background: '#0E7490',
                      color: '#FFFFFF',
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    <Copy size={14} />
                    {copied ? 'Copied' : 'Copy Link'}
                  </button>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
              <button
                type="button"
                onClick={() => onCreated(createdResult.companyId)}
                style={{
                  background: '#0E7490',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: 12,
                  padding: '10px 20px',
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Open Company Details
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Stepper Indicator */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, padding: '14px 24px', background: '#F8FAFC', borderBottom: '1px solid #E7ECF3' }}>
              {stepLabels.map((lbl, idx) => {
                const num = idx + 1;
                const active = step === num;
                const done = step > num;
                return (
                  <div key={lbl} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 9999,
                        fontSize: 12,
                        fontWeight: 700,
                        display: 'grid',
                        placeItems: 'center',
                        background: done || active ? '#0E7490' : '#E2E8F0',
                        color: done || active ? '#FFFFFF' : '#64748B',
                        flexShrink: 0,
                      }}
                    >
                      {done ? <Check size={13} /> : num}
                    </span>
                    <span style={{ fontSize: 12, fontWeight: active ? 700 : 500, color: active ? '#1E293B' : '#64748B' }}>
                      {lbl}
                    </span>
                  </div>
                );
              })}
            </div>

            <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
              {error && (
                <div style={{ padding: '10px 14px', borderRadius: 10, background: '#FEE2E2', color: '#B91C1C', fontSize: 13 }}>
                  {error}
                </div>
              )}

              {step === 1 && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 180px', gap: 14 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                        Company Name *
                      </label>
                      <input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. Acme Manufacturing Pvt Ltd"
                        style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                        Company Code *
                      </label>
                      <input
                        value={companyCode}
                        onChange={(e) => setCompanyCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))}
                        placeholder="e.g. ACME"
                        style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }}
                      />
                    </div>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                      Legal Name (optional)
                    </label>
                    <input
                      value={legalName}
                      onChange={(e) => setLegalName(e.target.value)}
                      placeholder="Registered company legal name"
                      style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }}
                    />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                        Time Zone
                      </label>
                      <select
                        value={timezone}
                        onChange={(e) => setTimezone(e.target.value)}
                        style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, background: '#FFFFFF' }}
                      >
                        <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                        <option value="Asia/Dubai">Asia/Dubai (GST)</option>
                        <option value="Asia/Singapore">Asia/Singapore (SGT)</option>
                        <option value="UTC">UTC</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                        Currency
                      </label>
                      <select
                        value={currency}
                        onChange={(e) => setCurrency(e.target.value)}
                        style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, background: '#FFFFFF' }}
                      >
                        <option value="INR">INR (₹)</option>
                        <option value="USD">USD ($)</option>
                        <option value="AED">AED</option>
                      </select>
                    </div>
                  </div>
                </>
              )}

              {step === 2 && (
                <>
                  <div style={{ display: 'flex', gap: 10 }}>
                    <button
                      type="button"
                      onClick={() => setStartWithTrial(true)}
                      style={{
                        flex: 1,
                        padding: '10px 14px',
                        borderRadius: 12,
                        border: startWithTrial ? '2px solid #0E7490' : '1px solid #E2E8F0',
                        background: startWithTrial ? '#ECFEFF' : '#FFFFFF',
                        color: '#1E293B',
                        fontWeight: 600,
                        fontSize: 13,
                        cursor: 'pointer',
                      }}
                    >
                      Start with Free Trial
                    </button>
                    <button
                      type="button"
                      onClick={() => setStartWithTrial(false)}
                      style={{
                        flex: 1,
                        padding: '10px 14px',
                        borderRadius: 12,
                        border: !startWithTrial ? '2px solid #0E7490' : '1px solid #E2E8F0',
                        background: !startWithTrial ? '#ECFEFF' : '#FFFFFF',
                        color: '#1E293B',
                        fontWeight: 600,
                        fontSize: 13,
                        cursor: 'pointer',
                      }}
                    >
                      Assign Paid Plan Directly
                    </button>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                    {selectablePlans.map((p) => {
                      const disabledForPaid = !startWithTrial && p.priceNotSet;
                      const isSel = planCode === p.code;
                      return (
                        <button
                          key={p.code}
                          type="button"
                          disabled={disabledForPaid}
                          onClick={() => setPlanCode(p.code)}
                          style={{
                            textAlign: 'left',
                            padding: 14,
                            borderRadius: 12,
                            border: isSel ? '2px solid #0E7490' : '1px solid #E2E8F0',
                            background: disabledForPaid ? '#F8FAFC' : isSel ? '#ECFEFF' : '#FFFFFF',
                            opacity: disabledForPaid ? 0.65 : 1,
                            cursor: disabledForPaid ? 'not-allowed' : 'pointer',
                          }}
                        >
                          <div style={{ fontSize: 14, fontWeight: 700, color: '#1E293B' }}>{p.name}</div>
                          <div style={{ fontSize: 12, color: '#64748B', marginTop: 4 }}>
                            {p.isCustom
                              ? 'Custom employee limit'
                              : `Up to ${p.maxEmployees} employees`}
                          </div>
                          <div style={{ marginTop: 8, fontSize: 12, fontWeight: 600 }}>
                            {p.isCustom ? (
                              <span style={{ color: '#0E7490' }}>Custom pricing</span>
                            ) : p.priceNotSet ? (
                              <span style={{ color: '#B45309' }}>Price not set</span>
                            ) : (
                              <span style={{ color: '#15803D' }}>{formatCurrencyINR(p.monthlyPrice)}/mo</span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {startWithTrial ? (
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                        Free Trial Length (days)
                      </label>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        {[3, 7, 14, 30].map((d) => (
                          <button
                            key={d}
                            type="button"
                            onClick={() => setTrialDays(d)}
                            style={{
                              padding: '7px 14px',
                              borderRadius: 10,
                              border: trialDays === d ? '1px solid #0E7490' : '1px solid #CBD5E1',
                              background: trialDays === d ? '#0E7490' : '#FFFFFF',
                              color: trialDays === d ? '#FFFFFF' : '#334155',
                              fontSize: 13,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            {d} days
                          </button>
                        ))}
                        <input
                          type="number"
                          min={1}
                          max={365}
                          value={trialDays}
                          onChange={(e) => setTrialDays(Number(e.target.value))}
                          style={{ width: 90, padding: '7px 10px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13 }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                        Billing Period
                      </label>
                      <select
                        value={billingCycle}
                        onChange={(e) => setBillingCycle(e.target.value as any)}
                        style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, background: '#FFFFFF' }}
                      >
                        <option value="MONTHLY">Monthly</option>
                        <option value="ANNUAL">Yearly</option>
                        <option value="CUSTOM">Custom</option>
                      </select>
                    </div>
                  )}

                  {planCode === 'CUSTOM' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 14, borderRadius: 12, background: '#F8FAFC', border: '1px solid #E2E8F0' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                        <div>
                          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>
                            Custom Employee Limit
                          </label>
                          <input
                            type="number"
                            min={1}
                            value={customMaxEmployees}
                            onChange={(e) => setCustomMaxEmployees(e.target.value)}
                            placeholder="e.g. 350"
                            style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13 }}
                          />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>
                            Custom Price ({currency})
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={customPrice}
                            onChange={(e) => setCustomPrice(e.target.value)}
                            placeholder="e.g. 25000"
                            style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13 }}
                          />
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 8 }}>
                          Select Custom Modules ({customModules.length} selected)
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 6, maxHeight: 160, overflowY: 'auto' }}>
                          {moduleCatalog.map((m) => (
                            <label
                              key={m.moduleKey}
                              style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#334155', cursor: m.isCore ? 'not-allowed' : 'pointer' }}
                            >
                              <input
                                type="checkbox"
                                checked={m.isCore || customModules.includes(m.moduleKey)}
                                disabled={Boolean(m.isCore)}
                                onChange={() => toggleModule(m.moduleKey)}
                                style={{ accentColor: '#0E7490' }}
                              />
                              <span>{m.displayName}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}

              {step === 3 && (
                <>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 10,
                      padding: 14,
                      borderRadius: 12,
                      background: '#ECFEFF',
                      border: '1px solid #A5F3FC',
                      color: '#0E7490',
                      fontSize: 13,
                    }}
                  >
                    <ShieldCheck size={18} style={{ flexShrink: 0, marginTop: 1 }} />
                    <div>
                      <strong>Secure Invite Link:</strong> BUSINZ never generates or displays plain passwords. We will create a 48-hour one-time invite link so the first admin sets their own private password.
                    </div>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                      First Admin Full Name *
                    </label>
                    <input
                      value={adminName}
                      onChange={(e) => setAdminName(e.target.value)}
                      placeholder="e.g. Rajesh Kumar"
                      style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                      First Admin Work Email *
                    </label>
                    <input
                      type="email"
                      value={adminEmail}
                      onChange={(e) => setAdminEmail(e.target.value)}
                      placeholder="e.g. ceo@acmemanufacturing.com"
                      style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }}
                    />
                  </div>
                </>
              )}

              {step === 4 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 16, borderRadius: 14, background: '#F8FAFC', border: '1px solid #E2E8F0', fontSize: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#64748B' }}>Company</span>
                    <strong style={{ color: '#1E293B' }}>{name} ({companyCode})</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#64748B' }}>Plan</span>
                    <strong style={{ color: '#1E293B' }}>{selectedPlan?.name || planCode}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#64748B' }}>Mode</span>
                    <strong style={{ color: '#1E293B' }}>
                      {startWithTrial ? `${trialDays}-day Free Trial` : `Paid (${billingCycle})`}
                    </strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#64748B' }}>First Admin</span>
                    <strong style={{ color: '#1E293B' }}>{adminName} ({adminEmail})</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#64748B' }}>Onboarding Security</span>
                    <strong style={{ color: '#0E7490' }}>One-time invite link (48h)</strong>
                  </div>
                </div>
              )}
            </div>

            {/* Footer Buttons */}
            <div
              style={{
                padding: '14px 24px',
                borderTop: '1px solid #E7ECF3',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <button
                type="button"
                onClick={() => (step === 1 ? onClose() : setStep((step - 1) as any))}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  background: '#FFFFFF',
                  border: '1px solid #CBD5E1',
                  borderRadius: 12,
                  padding: '9px 16px',
                  fontSize: 14,
                  fontWeight: 600,
                  color: '#334155',
                  cursor: 'pointer',
                }}
              >
                {step > 1 && <ArrowLeft size={15} />}
                {step === 1 ? 'Cancel' : 'Back'}
              </button>

              {step < 4 ? (
                <button
                  type="button"
                  onClick={() => {
                    if (canAdvance()) setStep((step + 1) as any);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    background: '#0E7490',
                    border: 'none',
                    borderRadius: 12,
                    padding: '9px 18px',
                    fontSize: 14,
                    fontWeight: 600,
                    color: '#FFFFFF',
                    cursor: 'pointer',
                  }}
                >
                  Next <ArrowRight size={15} />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleSubmit}
                  style={{
                    background: '#0E7490',
                    border: 'none',
                    borderRadius: 12,
                    padding: '10px 20px',
                    fontSize: 14,
                    fontWeight: 600,
                    color: '#FFFFFF',
                    cursor: submitting ? 'wait' : 'pointer',
                    opacity: submitting ? 0.7 : 1,
                  }}
                >
                  {submitting ? 'Creating…' : 'Create Company & Generate Invite'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
