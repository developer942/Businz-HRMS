import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  Copy,
  Link2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import { saasService, type SaasPlanRecord } from '../../services/saasService';
import { calculateCalendarBillingEnd } from '../../utils/billingDates';
import { formatCurrencyINR, formatDateDDMMYYYY, isLocalTestEnvironment } from './portalHelpers';
import { PortalStateCard } from './PortalStateCard';

interface AddCompanyWizardProps {
  plans: SaasPlanRecord[];
  plansLoading?: boolean;
  plansError?: string | null;
  onRetryPlans?: () => void;
  moduleCatalog: Array<{ moduleKey: string; displayName: string; category: string; isCore?: boolean; dependsOn?: string[] }>;
  onClose: () => void;
  onCreated: (companyId: string) => void;
}

export const AddCompanyWizard: React.FC<AddCompanyWizardProps> = ({
  plans,
  plansLoading = false,
  plansError = null,
  onRetryPlans,
  moduleCatalog,
  onClose,
  onCreated,
}) => {
  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5 | 6>(1);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdResult, setCreatedResult] = useState<{
    companyId: string;
    companyName: string;
    inviteUrl?: string;
    inviteEmail?: string;
    expiresAt?: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const idempotencyKeyRef = useRef<string>(
    `onboard-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  );

  const localTest = isLocalTestEnvironment();

  // Step 1: Company Details
  const [name, setName] = useState('');
  const [companyCode, setCompanyCode] = useState('');
  const [gstin, setGstin] = useState('');
  const [address, setAddress] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [currency, setCurrency] = useState('INR');

  // Step 2: Plan & Mode
  const selectablePlans = useMemo(() => {
    const order = ['BASIC', 'STANDARD', 'ADVANCED', 'CUSTOM'];
    return plans
      .filter((p) => p.code !== 'GRANDFATHERED_VRM' && p.isActive)
      .sort((a, b) => {
        const ia = order.indexOf(a.code.toUpperCase());
        const ib = order.indexOf(b.code.toUpperCase());
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });
  }, [plans]);

  const [planCode, setPlanCode] = useState<string>(() => selectablePlans[0]?.code || 'BASIC');
  const [startWithTrial, setStartWithTrial] = useState(true);
  const [trialDays, setTrialDays] = useState<number>(7);
  const [billingCycle, setBillingCycle] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const [customPrice, setCustomPrice] = useState<string>('');

  // Step 3: Modules & Employee Limit (pre-filled from selected plan, customizable per company)
  const coreKeys = useMemo(() => moduleCatalog.filter((m) => m.isCore).map((m) => m.moduleKey), [moduleCatalog]);
  const allModuleKeys = useMemo(() => moduleCatalog.map((m) => m.moduleKey), [moduleCatalog]);
  const [employeeLimitInput, setEmployeeLimitInput] = useState<string>('50');
  const [selectedModules, setSelectedModules] = useState<string[]>(coreKeys);

  // Step 4: Company CEO Login
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPhone, setAdminPhone] = useState('');

  // Step 5: Payment
  const [paymentStatus, setPaymentStatus] = useState<'PAID' | 'NOT_PAID'>('NOT_PAID');
  const [paymentAmount, setPaymentAmount] = useState<string>('');
  const [paymentDate, setPaymentDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [paymentMethod, setPaymentMethod] = useState<string>('BANK_TRANSFER');
  const [paymentReference, setPaymentReference] = useState<string>('');
  const [proofFilename, setProofFilename] = useState<string>('');
  const [proofUrl, setProofUrl] = useState<string>('');

  const selectedPlan = useMemo(
    () => selectablePlans.find((p) => p.code === planCode) || selectablePlans[0],
    [selectablePlans, planCode]
  );

  // Sync plan defaults when user picks a plan or when plans load
  useEffect(() => {
    if (!selectedPlan) return;
    if (!selectablePlans.some((p) => p.code === planCode)) {
      setPlanCode(selectedPlan.code);
    }
    setEmployeeLimitInput(selectedPlan.maxEmployees ? String(selectedPlan.maxEmployees) : '25');
    const prefilled = Array.from(new Set([...(selectedPlan.modules || []), ...coreKeys]));
    setSelectedModules(prefilled.length > 0 ? prefilled : coreKeys);
    if (selectedPlan.defaultTrialDays > 0) {
      setTrialDays(selectedPlan.defaultTrialDays);
    }
  }, [selectedPlan?.code, selectablePlans.length]);

  const resolvedPrice = useMemo(() => {
    if (!selectedPlan) return 0;
    if (selectedPlan.isCustom) return Number(customPrice || 0);
    return billingCycle === 'ANNUAL' ? Number(selectedPlan.annualPrice || 0) : Number(selectedPlan.monthlyPrice || 0);
  }, [selectedPlan, billingCycle, customPrice]);

  // Pre-fill payment amount when switching to Paid
  useEffect(() => {
    if (!startWithTrial && resolvedPrice > 0) {
      setPaymentAmount(String(resolvedPrice));
    }
  }, [startWithTrial, resolvedPrice]);

  const isSelectedPlanBlockedForPaid = Boolean(
    !startWithTrial &&
      selectedPlan &&
      !selectedPlan.isCustom &&
      (selectedPlan.priceNotSet || resolvedPrice <= 0)
  );

  const periodPreview = useMemo(() => {
    const start = new Date();
    if (startWithTrial) {
      const days = Math.max(1, Number(trialDays || 3));
      const end = new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
      return { startIso: start.toISOString(), endIso: end.toISOString(), days };
    }
    const { endUtc, durationDays } = calculateCalendarBillingEnd(start, billingCycle);
    return {
      startIso: start.toISOString(),
      endIso: endUtc.toISOString(),
      days: durationDays,
    };
  }, [startWithTrial, trialDays, billingCycle]);

  const groupedCatalog = useMemo(() => {
    const map = new Map<string, Array<{ moduleKey: string; displayName: string; category: string; isCore?: boolean }>>();
    for (const m of moduleCatalog) {
      const cat = m.category || 'General';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(m);
    }
    return Array.from(map.entries());
  }, [moduleCatalog]);

  const isAllModulesSelected =
    allModuleKeys.length > 0 && allModuleKeys.every((k) => selectedModules.includes(k) || coreKeys.includes(k));

  const toggleModule = (key: string) => {
    const meta = moduleCatalog.find((m) => m.moduleKey === key);
    if (meta?.isCore) return;
    setSelectedModules((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const handleProofFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setProofFilename(file.name);
    if (file.size <= 1.5 * 1024 * 1024) {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') setProofUrl(reader.result);
      };
      reader.readAsDataURL(file);
    } else {
      setProofUrl('');
    }
  };

  const plansFailed = Boolean(plansError) || (!plansLoading && selectablePlans.length === 0);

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
      if (contactEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail.trim())) {
        setError('Please enter a valid contact email address.');
        return false;
      }
      return true;
    }
    if (step === 2) {
      if (plansFailed || !selectedPlan) {
        setError(plansError || 'Cannot connect to the database. Please try again.');
        return false;
      }
      if (isSelectedPlanBlockedForPaid) {
        setError(`"${selectedPlan.name}" shows "Price not set" for this billing period. Choose Free Trial or set the price in Plans first.`);
        return false;
      }
      if (selectedPlan.isCustom && !startWithTrial && (!Number.isFinite(Number(customPrice)) || Number(customPrice) <= 0)) {
        setError('Please enter a positive custom price for a paid Custom plan, or choose Free Trial.');
        return false;
      }
      if (startWithTrial && (!Number.isInteger(trialDays) || trialDays < 1 || trialDays > 365)) {
        setError('Trial duration must be between 1 and 365 days.');
        return false;
      }
      return true;
    }
    if (step === 3) {
      const lim = Number(employeeLimitInput);
      if (!employeeLimitInput.trim() || !Number.isInteger(lim) || lim < 1 || lim > 100000) {
        setError('Please enter a valid employee limit (whole number of at least 1).');
        return false;
      }
      return true;
    }
    if (step === 4) {
      if (!adminName.trim()) {
        setError('Please enter the Company CEO full name.');
        return false;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail.trim())) {
        setError('Please enter a valid Company CEO email address.');
        return false;
      }
      return true;
    }
    if (step === 5) {
      if (paymentStatus === 'PAID') {
        if (!Number.isFinite(Number(paymentAmount)) || Number(paymentAmount) <= 0) {
          setError('Please enter a positive payment amount.');
          return false;
        }
        if (!paymentReference.trim()) {
          setError('Please enter the payment reference / UTR number.');
          return false;
        }
      }
      return true;
    }
    return true;
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const lim = Number(employeeLimitInput);
      const payload: any = {
        companyCode: companyCode.trim().toUpperCase(),
        name: name.trim(),
        legalName: name.trim(),
        displayName: name.trim(),
        gstin: gstin.trim() || undefined,
        address: address.trim() || undefined,
        contactPerson: contactPerson.trim() || undefined,
        contactEmail: contactEmail.trim().toLowerCase() || undefined,
        contactPhone: contactPhone.trim() || undefined,
        timezone,
        currency,
        planCode: selectedPlan?.code || planCode,
        startWithTrial,
        trialDays: startWithTrial ? trialDays : 0,
        billingCycle: startWithTrial ? 'CUSTOM' : billingCycle,
        maxEmployeesOverride: Number.isInteger(lim) && lim > 0 ? lim : null,
        customPrice: selectedPlan?.isCustom && customPrice.trim() ? Number(customPrice) : undefined,
        moduleKeys: Array.from(new Set([...selectedModules, ...coreKeys])),
        adminName: adminName.trim(),
        adminEmail: adminEmail.trim().toLowerCase(),
        adminPhone: adminPhone.trim() || undefined,
        sendInviteLink: true,
        idempotencyKey: idempotencyKeyRef.current,
        payment:
          paymentStatus === 'PAID'
            ? {
                status: 'PAID',
                amount: Number(paymentAmount),
                paymentDate,
                paymentMethod,
                paymentReference: paymentReference.trim(),
                proofFilename: proofFilename.trim() || undefined,
                proofUrl: proofUrl || undefined,
              }
            : { status: 'NOT_PAID' },
      };

      const res = await saasService.registerCompany(payload);
      const createdCompanyId = res?.company?.companyId || res?.company?.id;
      const invitePath = res?.adminInvite?.invitePath;
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setCreatedResult({
        companyId: createdCompanyId,
        companyName: name.trim(),
        inviteUrl: invitePath ? `${origin}${invitePath}` : undefined,
        inviteEmail: res?.adminInvite?.email || adminEmail.trim().toLowerCase(),
        expiresAt: res?.adminInvite?.expiresAt,
      });
    } catch (err: any) {
      setError(err?.message || 'Could not create company.');
      // Reset idempotency key only on validation/conflict error so user can fix input and resubmit cleanly
      if (err?.status && err.status >= 400 && err.status < 500) {
        idempotencyKeyRef.current = `onboard-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendInvite = async () => {
    if (!createdResult?.companyId || resending) return;
    setResending(true);
    setError(null);
    try {
      const fresh = await saasService.resendCompanyInvite(createdResult.companyId);
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setCreatedResult((prev) =>
        prev
          ? {
              ...prev,
              inviteUrl: `${origin}${fresh.invitePath}`,
              inviteEmail: fresh.email,
              expiresAt: fresh.expiresAt,
            }
          : prev
      );
      setCopied(false);
    } catch (err: any) {
      setError(err?.message || 'Could not resend invite link.');
    } finally {
      setResending(false);
    }
  };

  const stepLabels = ['Company', 'Plan', 'Modules & Limit', 'CEO Login', 'Payment', 'Review'];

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
          maxWidth: 780,
          maxHeight: '90vh',
          overflow: 'hidden',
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
            padding: '16px 24px',
            borderBottom: '1px solid #E7ECF3',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexShrink: 0,
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: 19, fontWeight: 700, color: '#1E293B' }}>
              {createdResult ? 'Company Created Successfully' : 'Add New Company'}
            </h3>
            <p style={{ margin: '2px 0 0', fontSize: 13, color: '#64748B' }}>
              {createdResult
                ? 'Copy and open the one-time CEO invite link below to set the CEO password.'
                : `Step ${step} of 6 — ${stepLabels[step - 1]}`}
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
              {createdResult.companyName} has been created in a single transaction with its own isolated workspace.
            </div>

            {error && (
              <div style={{ padding: '10px 14px', borderRadius: 10, background: '#FEE2E2', color: '#B91C1C', fontSize: 13 }}>
                {error}
              </div>
            )}

            {createdResult.inviteUrl && (
              <div
                style={{
                  padding: 16,
                  borderRadius: 14,
                  background: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 700, color: '#1E293B' }}>
                    <Link2 size={16} color="#0E7490" />
                    Company CEO One-Time Invite Link
                  </div>
                  <button
                    type="button"
                    disabled={resending}
                    onClick={handleResendInvite}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '6px 12px',
                      borderRadius: 9,
                      border: '1px solid #CBD5E1',
                      background: '#FFFFFF',
                      color: '#334155',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: resending ? 'wait' : 'pointer',
                    }}
                  >
                    <RefreshCw size={13} />
                    {resending ? 'Regenerating…' : 'Resend Invite'}
                  </button>
                </div>
                <p style={{ margin: '6px 0 12px', fontSize: 13, color: '#64748B' }}>
                  Share this link with <strong>{createdResult.inviteEmail}</strong>. Outbound email is disabled locally, so open or copy this link directly to set their password (valid for 48 hours, single-use).
                </p>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    data-testid="ceo-invite-url-input"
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
                      setTimeout(() => setCopied(false), 2500);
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

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 6 }}>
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
            {/* 6-Step Stepper */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 6, padding: '12px 20px', background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', flexShrink: 0 }}>
              {stepLabels.map((lbl, idx) => {
                const num = idx + 1;
                const active = step === num;
                const done = step > num;
                return (
                  <div key={lbl} style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <span
                      style={{
                        width: 22,
                        height: 22,
                        borderRadius: 9999,
                        fontSize: 11,
                        fontWeight: 700,
                        display: 'grid',
                        placeItems: 'center',
                        background: done || active ? '#0E7490' : '#E2E8F0',
                        color: done || active ? '#FFFFFF' : '#64748B',
                        flexShrink: 0,
                      }}
                    >
                      {done ? <Check size={12} /> : num}
                    </span>
                    <span style={{ fontSize: 11, fontWeight: active ? 700 : 500, color: active ? '#1E293B' : '#64748B', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {lbl}
                    </span>
                  </div>
                );
              })}
            </div>

            <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16, flex: 1, minHeight: 0, overflowY: 'auto' }}>
              {error && (
                <div role="alert" style={{ padding: '10px 14px', borderRadius: 10, background: '#FEE2E2', color: '#B91C1C', fontSize: 13, fontWeight: 500 }}>
                  {error}
                </div>
              )}

              {/* STEP 1: COMPANY DETAILS */}
              {step === 1 && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 180px', gap: 14 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                        Company Name *
                      </label>
                      <input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. Acme Manufacturing Pvt Ltd"
                        style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                        Company Code *
                      </label>
                      <input
                        value={companyCode}
                        onChange={(e) => setCompanyCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))}
                        placeholder="e.g. ACME"
                        style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                        GSTIN (optional)
                      </label>
                      <input
                        value={gstin}
                        onChange={(e) => setGstin(e.target.value.toUpperCase())}
                        placeholder="e.g. 33AABCU9603R1ZM"
                        style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                        Contact Person
                      </label>
                      <input
                        value={contactPerson}
                        onChange={(e) => setContactPerson(e.target.value)}
                        placeholder="e.g. Priya Sundaram"
                        style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                        Company Email
                      </label>
                      <input
                        type="email"
                        value={contactEmail}
                        onChange={(e) => setContactEmail(e.target.value)}
                        placeholder="e.g. billing@acme.test"
                        style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                        Company Phone
                      </label>
                      <input
                        value={contactPhone}
                        onChange={(e) => setContactPhone(e.target.value)}
                        placeholder="e.g. 9876500001"
                        style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                      Address
                    </label>
                    <textarea
                      rows={2}
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder="Registered office address, city, state"
                      style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box', resize: 'vertical' }}
                    />
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>Time Zone</label>
                      <select value={timezone} onChange={(e) => setTimezone(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, background: '#FFFFFF' }}>
                        <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                        <option value="Asia/Dubai">Asia/Dubai (GST)</option>
                        <option value="Asia/Singapore">Asia/Singapore (SGT)</option>
                        <option value="UTC">UTC</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>Currency</label>
                      <select value={currency} onChange={(e) => setCurrency(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, background: '#FFFFFF' }}>
                        <option value="INR">INR (₹)</option>
                        <option value="USD">USD ($)</option>
                        <option value="AED">AED</option>
                      </select>
                    </div>
                  </div>
                </>
              )}

              {/* STEP 2: PLAN */}
              {step === 2 && (
                <>
                  {plansLoading ? (
                    <PortalStateCard variant="loading" compact message="Loading subscription plans…" />
                  ) : plansFailed ? (
                    <PortalStateCard
                      variant="error"
                      compact
                      title="Plans Could Not Be Loaded"
                      message={plansError || 'Cannot connect to the database. Please try again.'}
                      onRetry={onRetryPlans}
                    />
                  ) : (
                    <>
                      {/* 4 Plan Cards */}
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: 10 }}>
                        {selectablePlans.map((p) => {
                          const isSel = planCode === p.code;
                          const priceLabel = p.isCustom
                            ? 'Custom pricing'
                            : p.priceNotSet
                              ? 'Price not set'
                              : `${formatCurrencyINR(billingCycle === 'ANNUAL' ? p.annualPrice : p.monthlyPrice, p.currency)}/${billingCycle === 'ANNUAL' ? 'yr' : 'mo'}`;
                          return (
                            <button
                              key={p.code}
                              type="button"
                              data-testid={`wizard-plan-${p.code}`}
                              onClick={() => setPlanCode(p.code)}
                              style={{
                                textAlign: 'left',
                                padding: 14,
                                borderRadius: 12,
                                border: isSel ? '2px solid #0E7490' : '1px solid #E2E8F0',
                                background: isSel ? '#ECFEFF' : '#FFFFFF',
                                cursor: 'pointer',
                              }}
                            >
                              <div style={{ fontSize: 14, fontWeight: 700, color: '#1E293B' }}>{p.name}</div>
                              <div style={{ fontSize: 12, color: '#64748B', marginTop: 4 }}>
                                {p.maxEmployees ? `Up to ${p.maxEmployees} employees` : 'Custom employee limit'}
                              </div>
                              <div style={{ marginTop: 8, fontSize: 12, fontWeight: 700 }}>
                                {p.isCustom ? (
                                  <span style={{ color: '#0E7490' }}>{priceLabel}</span>
                                ) : p.priceNotSet ? (
                                  <span style={{ color: '#B45309' }}>{priceLabel}</span>
                                ) : (
                                  <span style={{ color: '#15803D' }}>{priceLabel}</span>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {/* Free Trial vs Paid */}
                      <div style={{ display: 'flex', gap: 10 }}>
                        <button
                          type="button"
                          onClick={() => {
                            setStartWithTrial(true);
                            setPaymentStatus('NOT_PAID');
                          }}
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
                          Free Trial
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
                          Paid Plan
                        </button>
                      </div>

                      {startWithTrial ? (
                        <div>
                          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                            Free Trial Days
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
                        <div style={{ display: 'grid', gridTemplateColumns: selectedPlan?.isCustom ? '1fr 1fr' : '1fr', gap: 12 }}>
                          <div>
                            <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                              Billing Cycle
                            </label>
                            <div style={{ display: 'flex', gap: 8 }}>
                              {(['MONTHLY', 'ANNUAL'] as const).map((cycle) => (
                                <button
                                  key={cycle}
                                  type="button"
                                  onClick={() => setBillingCycle(cycle)}
                                  style={{
                                    flex: 1,
                                    padding: '9px 12px',
                                    borderRadius: 10,
                                    border: billingCycle === cycle ? '2px solid #0E7490' : '1px solid #CBD5E1',
                                    background: billingCycle === cycle ? '#ECFEFF' : '#FFFFFF',
                                    color: '#1E293B',
                                    fontSize: 13,
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                  }}
                                >
                                  {cycle === 'MONTHLY' ? 'Monthly (30 days)' : 'Yearly (365 days)'}
                                </button>
                              ))}
                            </div>
                          </div>
                          {selectedPlan?.isCustom && (
                            <div>
                              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                                Custom Price ({currency}){localTest ? ' · Test Price' : ''} *
                              </label>
                              <input
                                type="number"
                                min={1}
                                value={customPrice}
                                onChange={(e) => setCustomPrice(e.target.value)}
                                placeholder="e.g. 9999"
                                style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                              />
                            </div>
                          )}
                        </div>
                      )}

                      {isSelectedPlanBlockedForPaid && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderRadius: 10, background: '#FEF3C7', border: '1px solid #FDE68A', color: '#92400E', fontSize: 13 }}>
                          <AlertTriangle size={16} />
                          <span>
                            <strong>Price not set:</strong> Free Trial is allowed, or set {selectedPlan?.name} prices in Plans before assigning Paid.
                          </span>
                        </div>
                      )}

                      {/* Live Price, Start Date & Renewal Date Summary */}
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, padding: 14, borderRadius: 12, background: '#F8FAFC', border: '1px solid #E2E8F0' }}>
                        <div>
                          <div style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>PRICE</div>
                          <div style={{ fontSize: 15, fontWeight: 700, color: '#1E293B', marginTop: 4 }}>
                            {startWithTrial
                              ? '₹0 (Free Trial)'
                              : resolvedPrice > 0
                                ? `${formatCurrencyINR(resolvedPrice, currency)}${localTest ? ' (Test)' : ''}`
                                : 'Price not set'}
                          </div>
                        </div>
                        <div>
                          <div style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>START DATE</div>
                          <div style={{ fontSize: 15, fontWeight: 700, color: '#1E293B', marginTop: 4, display: 'flex', alignItems: 'center', gap: 5 }}>
                            <Calendar size={14} color="#0E7490" />
                            {formatDateDDMMYYYY(periodPreview.startIso)}
                          </div>
                        </div>
                        <div>
                          <div style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>
                            {startWithTrial ? 'TRIAL ENDS' : 'RENEWAL DATE'}
                          </div>
                          <div style={{ fontSize: 15, fontWeight: 700, color: '#0E7490', marginTop: 4 }}>
                            {formatDateDDMMYYYY(periodPreview.endIso)}
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}

              {/* STEP 3: MODULES & EMPLOYEE LIMIT (Pre-filled from plan, editable for THIS company only) */}
              {step === 3 && (
                <>
                  <div style={{ padding: '12px 14px', borderRadius: 12, background: '#ECFEFF', border: '1px solid #A5F3FC', color: '#0E7490', fontSize: 13 }}>
                    Pre-filled from <strong>{selectedPlan?.name}</strong>. Any changes here apply <strong>only to {name || 'this company'}</strong>.
                  </div>

                  <div style={{ maxWidth: 280 }}>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                      Active Employee Limit *
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      value={employeeLimitInput}
                      onChange={(e) => setEmployeeLimitInput(e.target.value)}
                      style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                    />
                  </div>

                  <div style={{ border: '1px solid #E2E8F0', borderRadius: 14, overflow: 'hidden' }}>
                    <div style={{ padding: '10px 14px', background: '#F8FAFC', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 13, fontWeight: 700, color: '#1E293B' }}>
                        Modules ({selectedModules.length} enabled)
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedModules(isAllModulesSelected ? [...coreKeys] : [...allModuleKeys])}
                        style={{ padding: '5px 11px', borderRadius: 8, border: '1px solid #0E7490', background: isAllModulesSelected ? '#0E7490' : '#ECFEFF', color: isAllModulesSelected ? '#FFFFFF' : '#0E7490', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                      >
                        {isAllModulesSelected ? 'Deselect Optional' : 'Select All'}
                      </button>
                    </div>
                    <div style={{ maxHeight: 260, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
                      {groupedCatalog.map(([category, items]) => (
                        <div key={category}>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#0E7490', textTransform: 'uppercase', marginBottom: 6 }}>
                            {category}
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 6 }}>
                            {items.map((m) => {
                              const checked = Boolean(m.isCore) || selectedModules.includes(m.moduleKey);
                              return (
                                <label
                                  key={m.moduleKey}
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 6,
                                    padding: '7px 10px',
                                    borderRadius: 9,
                                    border: checked ? '1px solid #A5F3FC' : '1px solid #E2E8F0',
                                    background: checked ? '#F8FEFF' : '#FAFBFD',
                                    fontSize: 12,
                                    cursor: m.isCore ? 'not-allowed' : 'pointer',
                                  }}
                                >
                                  <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: '#1E293B', fontWeight: 500 }}>
                                    {m.displayName}
                                    {m.isCore && <Lock size={11} color="#64748B" />}
                                  </span>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={Boolean(m.isCore)}
                                    onChange={() => toggleModule(m.moduleKey)}
                                    style={{ accentColor: '#0E7490' }}
                                  />
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* STEP 4: COMPANY CEO LOGIN */}
              {step === 4 && (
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
                      <strong>Secure One-Time Invite Link:</strong> BUSINZ never generates plain passwords. After creating the company, you will get a one-time link to copy and open so the CEO sets their own password.
                    </div>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                      CEO Full Name *
                    </label>
                    <input
                      value={adminName}
                      onChange={(e) => setAdminName(e.target.value)}
                      placeholder="e.g. Rajesh Kumar"
                      style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                    />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                        CEO Work Email *
                      </label>
                      <input
                        type="email"
                        value={adminEmail}
                        onChange={(e) => setAdminEmail(e.target.value)}
                        placeholder="e.g. ceo@acme.test"
                        style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
                        CEO Phone
                      </label>
                      <input
                        value={adminPhone}
                        onChange={(e) => setAdminPhone(e.target.value)}
                        placeholder="e.g. 9876500002"
                        style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                      />
                    </div>
                  </div>
                </>
              )}

              {/* STEP 5: PAYMENT */}
              {step === 5 && (
                <>
                  <div style={{ display: 'flex', gap: 10 }}>
                    <button
                      type="button"
                      onClick={() => setPaymentStatus('NOT_PAID')}
                      style={{
                        flex: 1,
                        padding: '10px 14px',
                        borderRadius: 12,
                        border: paymentStatus === 'NOT_PAID' ? '2px solid #0E7490' : '1px solid #E2E8F0',
                        background: paymentStatus === 'NOT_PAID' ? '#ECFEFF' : '#FFFFFF',
                        color: '#1E293B',
                        fontWeight: 600,
                        fontSize: 13,
                        cursor: 'pointer',
                      }}
                    >
                      Not Paid {startWithTrial ? '(Free Trial)' : '(Pay Later)'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaymentStatus('PAID')}
                      style={{
                        flex: 1,
                        padding: '10px 14px',
                        borderRadius: 12,
                        border: paymentStatus === 'PAID' ? '2px solid #0E7490' : '1px solid #E2E8F0',
                        background: paymentStatus === 'PAID' ? '#ECFEFF' : '#FFFFFF',
                        color: '#1E293B',
                        fontWeight: 600,
                        fontSize: 13,
                        cursor: 'pointer',
                      }}
                    >
                      Paid Now (Record Payment)
                    </button>
                  </div>

                  {paymentStatus === 'NOT_PAID' ? (
                    <div style={{ padding: 14, borderRadius: 12, background: '#F8FAFC', border: '1px solid #E2E8F0', fontSize: 13, color: '#475569' }}>
                      {startWithTrial
                        ? `This company will start on a ${trialDays}-day Free Trial. You can record payment later from Company Details or Payments.`
                        : 'Company will be created with payment status "Not Paid". You can record payment anytime from Company Details or Payments.'}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 16, borderRadius: 14, background: '#FAFBFD', border: '1px solid #E2E8F0' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                        <div>
                          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>
                            Amount ({currency}) *
                          </label>
                          <input
                            type="number"
                            min={1}
                            value={paymentAmount}
                            onChange={(e) => setPaymentAmount(e.target.value)}
                            placeholder="e.g. 2999"
                            style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                          />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>
                            Payment Date *
                          </label>
                          <input
                            type="date"
                            value={paymentDate}
                            onChange={(e) => setPaymentDate(e.target.value)}
                            style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                          />
                        </div>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                        <div>
                          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>
                            Payment Method *
                          </label>
                          <select
                            value={paymentMethod}
                            onChange={(e) => setPaymentMethod(e.target.value)}
                            style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, background: '#FFFFFF' }}
                          >
                            <option value="BANK_TRANSFER">Bank Transfer / NEFT / IMPS</option>
                            <option value="UPI">UPI</option>
                            <option value="CHEQUE">Cheque</option>
                            <option value="CARD">Card</option>
                            <option value="CASH">Cash</option>
                          </select>
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>
                            Reference / UTR Number *
                          </label>
                          <input
                            value={paymentReference}
                            onChange={(e) => setPaymentReference(e.target.value)}
                            placeholder="e.g. UTR-2026-0001"
                            style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }}
                          />
                        </div>
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>
                          Payment Proof (optional)
                        </label>
                        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                          <label
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '8px 14px',
                              borderRadius: 10,
                              border: '1px solid #CBD5E1',
                              background: '#FFFFFF',
                              fontSize: 13,
                              fontWeight: 600,
                              color: '#334155',
                              cursor: 'pointer',
                            }}
                          >
                            <Upload size={14} /> Upload Receipt
                            <input type="file" accept="image/*,.pdf" onChange={handleProofFileChange} style={{ display: 'none' }} />
                          </label>
                          <input
                            value={proofFilename}
                            onChange={(e) => setProofFilename(e.target.value)}
                            placeholder="or enter receipt filename"
                            style={{ flex: 1, minWidth: 180, padding: '8px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13 }}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* STEP 6: REVIEW & CREATE */}
              {step === 6 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 16, borderRadius: 14, background: '#F8FAFC', border: '1px solid #E2E8F0', fontSize: 13 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#64748B' }}>Company</span>
                    <strong style={{ color: '#1E293B' }}>{name} ({companyCode})</strong>
                  </div>
                  {gstin && (
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: '#64748B' }}>GSTIN</span>
                      <strong style={{ color: '#1E293B' }}>{gstin}</strong>
                    </div>
                  )}
                  {(contactPerson || contactEmail || contactPhone) && (
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: '#64748B' }}>Contact</span>
                      <strong style={{ color: '#1E293B' }}>
                        {[contactPerson, contactEmail, contactPhone].filter(Boolean).join(' · ')}
                      </strong>
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#64748B' }}>Plan & Billing</span>
                    <strong style={{ color: '#1E293B' }}>
                      {selectedPlan?.name} · {startWithTrial ? `${trialDays}-day Free Trial` : `${billingCycle === 'ANNUAL' ? 'Yearly' : 'Monthly'} (${formatCurrencyINR(resolvedPrice, currency)})`}
                    </strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#64748B' }}>Period</span>
                    <strong style={{ color: '#1E293B' }}>
                      {formatDateDDMMYYYY(periodPreview.startIso)} → {formatDateDDMMYYYY(periodPreview.endIso)}
                    </strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#64748B' }}>Employee Limit & Modules</span>
                    <strong style={{ color: '#1E293B' }}>
                      {employeeLimitInput} active employees · {selectedModules.length} modules
                    </strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#64748B' }}>Company CEO</span>
                    <strong style={{ color: '#1E293B' }}>
                      {adminName} ({adminEmail}){adminPhone ? ` · ${adminPhone}` : ''}
                    </strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#64748B' }}>Initial Payment</span>
                    <strong style={{ color: paymentStatus === 'PAID' ? '#15803D' : '#475569' }}>
                      {paymentStatus === 'PAID'
                        ? `Paid · ${formatCurrencyINR(Number(paymentAmount), currency)} · Ref ${paymentReference}`
                        : startWithTrial
                          ? 'Free Trial (No payment required yet)'
                          : 'Not Paid'}
                    </strong>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div
              style={{
                padding: '14px 24px',
                borderTop: '1px solid #E7ECF3',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexShrink: 0,
                background: '#FFFFFF',
              }}
            >
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setError(null);
                  if (step === 1) onClose();
                  else setStep((step - 1) as any);
                }}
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

              {step < 6 ? (
                <button
                  type="button"
                  disabled={step === 2 && (plansFailed || plansLoading || isSelectedPlanBlockedForPaid)}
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
                    cursor: step === 2 && (plansFailed || plansLoading || isSelectedPlanBlockedForPaid) ? 'not-allowed' : 'pointer',
                    opacity: step === 2 && (plansFailed || plansLoading || isSelectedPlanBlockedForPaid) ? 0.5 : 1,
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
                  {submitting ? 'Creating Company…' : 'Create Company & Generate Invite'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
