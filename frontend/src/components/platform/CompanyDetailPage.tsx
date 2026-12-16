import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  FileText,
  History,
  Layers,
  Link2,
  Lock,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Shield,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  saasService,
  type CompanyModuleState,
  type RenewalPreviewData,
  type SaasPlanRecord,
} from '../../services/saasService';
import {
  formatActionLabel,
  formatBillingCycleLabel,
  formatCurrencyINR,
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY,
  formatPlanName,
  formatRelativeTime,
  formatStatusLabel,
  getStatusBadgeStyle,
  summarizeJsonDiff,
} from './portalHelpers';
import { PortalStateCard } from './PortalStateCard';

interface CompanyDetailPageProps {
  detail: any;
  plans: SaasPlanRecord[];
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  onBack: () => void;
  onRefresh: () => Promise<void>;
  onNotify: (type: 'success' | 'error', text: string) => void;
  onOpenRecordPayment: (companyId: string) => void;
}

// Exact 5 tabs per Step 6: Overview, Users, Modules, Plan and Payments, Activity
type DetailTab = 'overview' | 'users' | 'modules' | 'plan_payments' | 'activity';

type ConfirmActionModal =
  | null
  | { type: 'SUSPEND' }
  | { type: 'REACTIVATE' }
  | { type: 'ARCHIVE' }
  | { type: 'RESTORE' }
  | { type: 'EXTEND_TRIAL' }
  | { type: 'CHANGE_PLAN' }
  | { type: 'LIMIT_OVERRIDE' }
  | { type: 'VERIFY_PAYMENT'; payment: any; action: 'VERIFY' | 'REJECT' };

export const CompanyDetailPage: React.FC<CompanyDetailPageProps> = ({
  detail,
  plans,
  loading,
  error = null,
  onRetry,
  onBack,
  onRefresh,
  onNotify,
  onOpenRecordPayment,
}) => {
  const [tab, setTab] = useState<DetailTab>('overview');
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<ConfirmActionModal>(null);
  const [modalReason, setModalReason] = useState('');
  const [extraTrialDays, setExtraTrialDays] = useState('7');
  const [targetPlanCode, setTargetPlanCode] = useState('STANDARD');
  const [targetBillingCycle, setTargetBillingCycle] = useState<'MONTHLY' | 'ANNUAL' | 'CUSTOM'>('MONTHLY');
  const [overrideLimit, setOverrideLimit] = useState('');

  // Renew Modal with live calculated new renewal date preview BEFORE confirming
  const [showRenewModal, setShowRenewModal] = useState(false);
  const [renewPlanCode, setRenewPlanCode] = useState('STANDARD');
  const [renewCycle, setRenewCycle] = useState<'MONTHLY' | 'ANNUAL' | 'CUSTOM'>('MONTHLY');
  const [renewCustomDays, setRenewCustomDays] = useState('30');
  const [renewAmount, setRenewAmount] = useState('');
  const [renewDate, setRenewDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [renewMethod, setRenewMethod] = useState('BANK_TRANSFER');
  const [renewRef, setRenewRef] = useState('');
  const [renewProofName, setRenewProofName] = useState('');
  const [renewReason, setRenewReason] = useState('');
  const [renewPreview, setRenewPreview] = useState<RenewalPreviewData | null>(null);
  const [renewPreviewLoading, setRenewPreviewLoading] = useState(false);

  // Resent CEO Invite Link state
  const [freshInviteUrl, setFreshInviteUrl] = useState<string | null>(null);
  const [inviteCopied, setInviteCopied] = useState(false);

  // Editable company profile fields
  const company = detail?.company;
  const [editName, setEditName] = useState(company?.companyName || '');
  const [editLegal, setEditLegal] = useState(company?.legalName || '');
  const [editGstin, setEditGstin] = useState(company?.gstin || '');
  const [editAddress, setEditAddress] = useState(company?.address || '');
  const [editContactPerson, setEditContactPerson] = useState(company?.contactPerson || '');
  const [editContactEmail, setEditContactEmail] = useState(company?.contactEmail || '');
  const [editContactPhone, setEditContactPhone] = useState(company?.contactPhone || '');
  const [editTz, setEditTz] = useState(company?.timezone || 'Asia/Kolkata');

  React.useEffect(() => {
    if (company) {
      setEditName(company.companyName || '');
      setEditLegal(company.legalName || '');
      setEditGstin(company.gstin || '');
      setEditAddress(company.address || '');
      setEditContactPerson(company.contactPerson || '');
      setEditContactEmail(company.contactEmail || '');
      setEditContactPhone(company.contactPhone || '');
      setEditTz(company.timezone || 'Asia/Kolkata');
    }
  }, [company?.companyId]);

  const modules: CompanyModuleState[] = detail?.modules || [];
  const groupedModules = useMemo(() => {
    const map = new Map<string, CompanyModuleState[]>();
    for (const m of modules) {
      const cat = m.category || 'General';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(m);
    }
    return Array.from(map.entries());
  }, [modules]);

  const loadRenewPreview = async (
    cid: string,
    cycle: 'MONTHLY' | 'ANNUAL' | 'CUSTOM',
    pCode: string,
    daysStr?: string
  ) => {
    setRenewPreviewLoading(true);
    try {
      const p = await saasService.previewRenewal(cid, {
        billingPeriod: cycle,
        planCode: pCode,
        durationDays: cycle === 'CUSTOM' ? Number(daysStr || 30) : undefined,
      });
      setRenewPreview(p);
      if (p.expectedAmount > 0) {
        setRenewAmount(String(p.expectedAmount));
      }
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not calculate renewal date preview.');
    } finally {
      setRenewPreviewLoading(false);
    }
  };

  if (loading && !company) {
    return <PortalStateCard variant="loading" message="Loading company details…" />;
  }
  if (error && !company) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <button type="button" onClick={onBack} style={{ alignSelf: 'flex-start', background: 'none', border: 'none', color: '#0E7490', fontWeight: 600, cursor: 'pointer' }}>
          ← Back to Companies
        </button>
        <PortalStateCard variant="error" title="Unable to Load Company Details" message={error} onRetry={onRetry} />
      </div>
    );
  }
  if (!company) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <button type="button" onClick={onBack} style={{ alignSelf: 'flex-start', background: 'none', border: 'none', color: '#0E7490', fontWeight: 600, cursor: 'pointer' }}>
          ← Back to Companies
        </button>
        <PortalStateCard variant="empty" title="Company Not Found" message="This company workspace could not be found." />
      </div>
    );
  }

  const companyId = company.companyId;
  const isLegacy = Boolean(company.isGrandfathered || company.isLegacyPlan);
  const isArchived = Boolean(company.isArchived || String(company.companyStatus || '').toUpperCase() === 'ARCHIVED');
  const isSuspended = company.companyStatus === 'SUSPENDED' || company.subscriptionStatus === 'SUSPENDED';
  const empCounts = detail.employeeCounts || { active: detail.usage?.activeCount ?? 0, inactive: 0, total: detail.usage?.activeCount ?? 0 };
  const loginCounts = detail.loginUserCounts || { active: (detail.members || []).filter((m: any) => m.status === 'ACTIVE').length, inactive: 0, total: (detail.members || []).length };
  const entityCounts = detail.entityCounts || { departments: 0, attendance: 0, leave: 0, payroll: 0, assets: 0 };

  const openRenewDialog = () => {
    const pCode = company.planCode && company.planCode !== 'GRANDFATHERED_VRM' ? company.planCode : 'STANDARD';
    const cycle: 'MONTHLY' | 'ANNUAL' | 'CUSTOM' =
      company.billingCycle === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';
    setRenewPlanCode(pCode);
    setRenewCycle(cycle);
    setRenewCustomDays('30');
    setRenewAmount(company.amount && company.amount > 0 ? String(company.amount) : '');
    setRenewDate(new Date().toISOString().slice(0, 10));
    setRenewMethod('BANK_TRANSFER');
    setRenewRef('');
    setRenewProofName('');
    setRenewReason('');
    setShowRenewModal(true);
    void loadRenewPreview(companyId, cycle, pCode);
  };

  const handleRenewSubmit = async () => {
    if (!renewRef.trim() || Number(renewAmount) <= 0) {
      onNotify('error', 'Please enter a positive renewal amount and a unique payment reference.');
      return;
    }
    setBusy(true);
    try {
      const res = await saasService.renewCompany(companyId, {
        planCode: renewPlanCode,
        billingPeriod: renewCycle,
        durationDays: renewCycle === 'CUSTOM' ? Number(renewCustomDays || 30) : undefined,
        amount: Number(renewAmount),
        paymentDate: renewDate,
        paymentMethod: renewMethod,
        paymentReference: renewRef.trim(),
        proofFilename: renewProofName.trim() || undefined,
        reason: renewReason.trim() || `Renewed ${company.companyName} until ${formatDateDDMMYYYY(renewPreview?.newPeriodEnd)}`,
      });
      setShowRenewModal(false);
      onNotify('success', `Subscription renewed until ${formatDateDDMMYYYY(res?.preview?.newPeriodEnd)}.`);
      await onRefresh();
    } catch (err: any) {
      onNotify('error', err?.message || 'Renewal failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleResendInvite = async () => {
    setBusy(true);
    try {
      const res = await saasService.resendCompanyInvite(companyId);
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setFreshInviteUrl(`${origin}${res.invitePath}`);
      setInviteCopied(false);
      onNotify('success', `Generated a fresh 48-hour one-time CEO invite link for ${res.email}.`);
      await onRefresh();
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not generate invite link.');
    } finally {
      setBusy(false);
    }
  };

  const getModuleLockReason = (m: CompanyModuleState): string | null => {
    if (isLegacy) return 'Legacy plan keeps all modules enabled.';
    if (m.isCore) return 'Core module required for login and employee access.';
    if (m.isEnabled) {
      const enabledDependents = modules.filter(
        (other) => other.isEnabled && other.moduleKey !== m.moduleKey && (other.dependsOn || []).includes(m.moduleKey)
      );
      if (enabledDependents.length > 0) {
        return `Required by: ${enabledDependents.map((d) => d.displayName).join(', ')}. Turn those off first.`;
      }
    }
    return null;
  };

  const handleToggleModule = async (m: CompanyModuleState) => {
    const lockReason = getModuleLockReason(m);
    if (lockReason) {
      onNotify('error', lockReason);
      return;
    }
    setBusy(true);
    try {
      await saasService.setCompanyModule(companyId, {
        moduleKey: m.moduleKey,
        isEnabled: !m.isEnabled,
        autoEnableDependencies: !m.isEnabled,
        reason: `${!m.isEnabled ? 'Enabled' : 'Disabled'} ${m.displayName} in Company Details`,
      });
      await onRefresh();
      onNotify('success', `${m.displayName} ${!m.isEnabled ? 'enabled' : 'disabled'}. Existing records are preserved.`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not update module.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMetadata = async () => {
    setBusy(true);
    try {
      await saasService.updateCompanyDetails(companyId, {
        name: editName.trim(),
        legalName: editLegal.trim(),
        gstin: editGstin.trim(),
        address: editAddress.trim(),
        contactPerson: editContactPerson.trim(),
        contactEmail: editContactEmail.trim(),
        contactPhone: editContactPhone.trim(),
        timezone: editTz,
        reason: 'Updated company details from Super Admin Portal',
      });
      await onRefresh();
      onNotify('success', 'Company details updated.');
    } catch (err: any) {
      onNotify('error', err?.message || 'Could not save company details.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!modal) return;
    if (modal.type !== 'VERIFY_PAYMENT' && modalReason.trim().length < 3) {
      onNotify('error', 'Please enter a short reason (at least 3 characters) for the Activity Log.');
      return;
    }
    if (modal.type === 'VERIFY_PAYMENT' && modal.action === 'REJECT' && modalReason.trim().length < 3) {
      onNotify('error', 'Please enter a rejection reason (at least 3 characters).');
      return;
    }
    setBusy(true);
    try {
      if (modal.type === 'SUSPEND') {
        await saasService.suspendCompany(companyId, modalReason.trim());
        onNotify('success', `${company.companyName} has been suspended. Login is blocked and all data is preserved.`);
      } else if (modal.type === 'REACTIVATE') {
        await saasService.reactivateCompany(companyId, modalReason.trim());
        onNotify('success', `${company.companyName} has been reactivated. All prior data is restored.`);
      } else if (modal.type === 'ARCHIVE') {
        await saasService.archiveCompany(companyId, modalReason.trim());
        onNotify('success', `${company.companyName} has been archived. All data is safely preserved and can be restored anytime.`);
      } else if (modal.type === 'RESTORE') {
        await saasService.restoreCompany(companyId, modalReason.trim());
        onNotify('success', `${company.companyName} has been restored from archive.`);
      } else if (modal.type === 'EXTEND_TRIAL') {
        await saasService.extendTrial(companyId, { extraDays: Number(extraTrialDays), reason: modalReason.trim() });
        onNotify('success', `Extended trial by ${extraTrialDays} days.`);
      } else if (modal.type === 'CHANGE_PLAN') {
        await saasService.changeCompanyPlan(companyId, {
          planCode: targetPlanCode,
          billingCycle: targetBillingCycle,
          reason: modalReason.trim(),
        });
        onNotify('success', `Plan updated to ${targetPlanCode}. Existing employee and module data is preserved.`);
      } else if (modal.type === 'LIMIT_OVERRIDE') {
        await saasService.setEmployeeLimitOverride(companyId, {
          maxEmployeesOverride: overrideLimit.trim() === '' ? null : Number(overrideLimit),
          reason: modalReason.trim(),
        });
        onNotify('success', 'Employee limit updated.');
      } else if (modal.type === 'VERIFY_PAYMENT') {
        await saasService.verifyPayment(
          modal.payment.id,
          modal.action,
          modalReason.trim() || (modal.action === 'VERIFY' ? 'Verified and approved payment' : '')
        );
        onNotify('success', modal.action === 'VERIFY' ? 'Payment verified and subscription renewed.' : 'Payment rejected.');
      }
      setModal(null);
      setModalReason('');
      await onRefresh();
    } catch (err: any) {
      onNotify('error', err?.message || 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  // Exact 5 tabs per Step 6: Overview, Users, Modules, Plan and Payments, Activity
  const tabs: Array<{ key: DetailTab; label: string; icon: React.ReactNode }> = [
    { key: 'overview', label: 'Overview', icon: <Building2 size={15} /> },
    { key: 'users', label: `Users (${loginCounts.total})`, icon: <Users size={15} /> },
    { key: 'modules', label: 'Modules', icon: <Layers size={15} /> },
    { key: 'plan_payments', label: 'Plan and Payments', icon: <CreditCard size={15} /> },
    { key: 'activity', label: 'Activity', icon: <History size={15} /> },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Breadcrumb & Header */}
      <div>
        <button
          type="button"
          onClick={onBack}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            background: 'none',
            border: 'none',
            color: '#0E7490',
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
            padding: 0,
            marginBottom: 10,
          }}
        >
          <ArrowLeft size={15} /> Back to Companies
        </button>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700, color: '#1E293B' }}>{company.companyName}</h2>
              <span style={{ ...getStatusBadgeStyle(isArchived ? 'ARCHIVED' : (company.subscriptionStatus || company.companyStatus)), padding: '4px 10px', borderRadius: 9999, fontSize: 12, fontWeight: 600 }}>
                {formatStatusLabel(isArchived ? 'ARCHIVED' : (company.subscriptionStatus || company.companyStatus))}
              </span>
              <span style={{ padding: '4px 10px', borderRadius: 9999, fontSize: 12, fontWeight: 600, background: isLegacy ? '#ECFEFF' : '#F1F5F9', color: isLegacy ? '#0E7490' : '#334155' }}>
                {formatPlanName(company.planCode, company.planName, isLegacy)}
              </span>
            </div>
            <div style={{ fontSize: 13, color: '#64748B', marginTop: 4 }}>
              Code: <strong>{company.companyCode}</strong> · CEO: <strong>{company.ceoEmail || 'Not set'}</strong> · Timezone: {company.timezone}
            </div>
          </div>

          {!isLegacy && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {!isArchived && (
                <>
                  <button
                    type="button"
                    onClick={openRenewDialog}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 11, border: 'none', background: '#0E7490', color: '#FFFFFF', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                  >
                    <Calendar size={14} /> Renew
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTargetPlanCode(company.planCode || 'STANDARD');
                      setModalReason('');
                      setModal({ type: 'CHANGE_PLAN' });
                    }}
                    style={{ padding: '8px 14px', borderRadius: 11, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#1E293B', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                  >
                    Change Plan
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExtraTrialDays('7');
                      setModalReason('');
                      setModal({ type: 'EXTEND_TRIAL' });
                    }}
                    style={{ padding: '8px 14px', borderRadius: 11, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#1E293B', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                  >
                    Extend Trial
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setModalReason('');
                      setModal({ type: isSuspended ? 'REACTIVATE' : 'SUSPEND' });
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '8px 14px',
                      borderRadius: 11,
                      border: isSuspended ? '1px solid #BBF7D0' : '1px solid #FECACA',
                      background: isSuspended ? '#DCFCE7' : '#FEF2F2',
                      color: isSuspended ? '#15803D' : '#B91C1C',
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {isSuspended ? <PlayCircle size={15} /> : <PauseCircle size={15} />}
                    {isSuspended ? 'Reactivate' : 'Suspend'}
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setModalReason('');
                  setModal({ type: isArchived ? 'RESTORE' : 'ARCHIVE' });
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '8px 14px',
                  borderRadius: 11,
                  border: '1px solid #CBD5E1',
                  background: isArchived ? '#ECFEFF' : '#F8FAFC',
                  color: isArchived ? '#0E7490' : '#475569',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {isArchived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                {isArchived ? 'Restore Company' : 'Archive Company'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Exact 5 Tabs Bar */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', borderBottom: '1px solid #E7ECF3', paddingBottom: 2 }}>
        {tabs.map((t) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '9px 14px',
                border: 'none',
                borderBottom: active ? '2px solid #0E7490' : '2px solid transparent',
                background: 'none',
                color: active ? '#0E7490' : '#64748B',
                fontSize: 14,
                fontWeight: active ? 700 : 500,
                cursor: 'pointer',
              }}
            >
              {t.icon}
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: OVERVIEW */}
      {tab === 'overview' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
            <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 18 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Employees</div>
              <div style={{ fontSize: 28, fontWeight: 700, color: '#1E293B', marginTop: 8 }}>
                {empCounts.active} <span style={{ fontSize: 14, fontWeight: 500, color: '#64748B' }}>active</span>
              </div>
              <div style={{ fontSize: 12, color: '#64748B', marginTop: 6 }}>
                Inactive: {empCounts.inactive} · Total records: {empCounts.total}
              </div>
              <div style={{ fontSize: 12, color: '#0E7490', marginTop: 4, fontWeight: 600 }}>
                Limit: {isLegacy ? 'Unlimited (Legacy plan)' : (detail.usage?.maxEmployees ?? 'Custom')}
              </div>
            </div>

            <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 18 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Login Users</div>
              <div style={{ fontSize: 28, fontWeight: 700, color: '#1E293B', marginTop: 8 }}>
                {loginCounts.active} <span style={{ fontSize: 14, fontWeight: 500, color: '#64748B' }}>active logins</span>
              </div>
              <div style={{ fontSize: 12, color: '#64748B', marginTop: 6 }}>
                Inactive: {loginCounts.inactive} · Total: {loginCounts.total}
              </div>
              <div style={{ fontSize: 12, color: '#475569', marginTop: 4 }}>
                CEO: {company.ceoEmail || 'Not set'}
              </div>
            </div>

            <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 18 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Workspace Records</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginTop: 10, fontSize: 13 }}>
                <div>Departments: <strong>{entityCounts.departments}</strong></div>
                <div>Assets: <strong>{entityCounts.assets}</strong></div>
                <div>Attendance: <strong>{entityCounts.attendance}</strong></div>
                <div>Leave: <strong>{entityCounts.leave}</strong></div>
                <div>Payroll: <strong>{entityCounts.payroll}</strong></div>
              </div>
            </div>
          </div>

          {/* CEO Invite Link Reissue Box */}
          {!isLegacy && (
            <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Link2 size={17} color="#0E7490" />
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 700, color: '#1E293B' }}>Company CEO Setup Invite Link</div>
                    <div style={{ fontSize: 12, color: '#64748B' }}>
                      Reissue a fresh 48-hour single-use password setup link for {company.ceoEmail || 'the Company CEO'}.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleResendInvite}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 10, border: '1px solid #0E7490', background: '#ECFEFF', color: '#0E7490', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                >
                  <RefreshCw size={13} /> Resend CEO Invite
                </button>
              </div>
              {freshInviteUrl && (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input readOnly value={freshInviteUrl} style={{ flex: 1, padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 12, background: '#F8FAFC' }} />
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(freshInviteUrl);
                      setInviteCopied(true);
                      setTimeout(() => setInviteCopied(false), 2000);
                    }}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '9px 14px', borderRadius: 10, border: 'none', background: '#0E7490', color: '#FFFFFF', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                  >
                    <Copy size={13} /> {inviteCopied ? 'Copied' : 'Copy Link'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Privacy Guarantee */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderRadius: 12, background: '#F8FAFC', border: '1px solid #E2E8F0', fontSize: 13, color: '#475569' }}>
            <Shield size={16} color="#0E7490" />
            <span>
              <strong>Privacy Protection:</strong> Employee salary, bank details, uploaded documents, and GPS locations are strictly hidden from the Super Admin Portal.
            </span>
          </div>

          {/* Company Profile Edit */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 20 }}>
            <h3 style={{ margin: '0 0 14px', fontSize: 16, fontWeight: 700, color: '#1E293B' }}>Company Information</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Company Name</label>
                <input value={editName} onChange={(e) => setEditName(e.target.value)} style={{ width: '100%', padding: '8px 11px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Legal Name</label>
                <input value={editLegal} onChange={(e) => setEditLegal(e.target.value)} style={{ width: '100%', padding: '8px 11px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>GSTIN</label>
                <input value={editGstin} onChange={(e) => setEditGstin(e.target.value)} placeholder="Optional" style={{ width: '100%', padding: '8px 11px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Contact Person</label>
                <input value={editContactPerson} onChange={(e) => setEditContactPerson(e.target.value)} style={{ width: '100%', padding: '8px 11px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Contact Email</label>
                <input value={editContactEmail} onChange={(e) => setEditContactEmail(e.target.value)} style={{ width: '100%', padding: '8px 11px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Contact Phone</label>
                <input value={editContactPhone} onChange={(e) => setEditContactPhone(e.target.value)} style={{ width: '100%', padding: '8px 11px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              <div style={{ gridColumn: 'span 2' }}>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Address</label>
                <input value={editAddress} onChange={(e) => setEditAddress(e.target.value)} style={{ width: '100%', padding: '8px 11px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Time Zone</label>
                <input value={editTz} onChange={(e) => setEditTz(e.target.value)} style={{ width: '100%', padding: '8px 11px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
              </div>
            </div>
            <div style={{ marginTop: 14 }}>
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveMetadata}
                style={{ padding: '9px 16px', borderRadius: 12, border: 'none', background: '#0E7490', color: '#FFFFFF', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
              >
                {busy ? 'Saving…' : 'Save Details'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: USERS */}
      {tab === 'users' && (
        <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, overflow: 'hidden' }}>
          <div style={{ padding: '14px 18px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#1E293B' }}>Login Users</h3>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748B' }}>
                Showing login identities only (no salary, bank details, documents, or GPS location).
              </p>
            </div>
            <span style={{ fontSize: 12, fontWeight: 600, color: '#0E7490' }}>
              {loginCounts.active} active / {loginCounts.total} total
            </span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B', fontSize: 12 }}>
                  <th style={{ padding: '11px 16px' }}>Name</th>
                  <th style={{ padding: '11px 14px' }}>Email</th>
                  <th style={{ padding: '11px 14px' }}>Employee Code</th>
                  <th style={{ padding: '11px 14px' }}>Role</th>
                  <th style={{ padding: '11px 14px' }}>Status</th>
                  <th style={{ padding: '11px 16px' }}>Last Login</th>
                </tr>
              </thead>
              <tbody>
                {(detail.members || []).length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ padding: 28, textAlign: 'center', color: '#64748B' }}>No login users found.</td>
                  </tr>
                ) : (
                  (detail.members || []).map((m: any) => (
                    <tr key={m.membershipId} style={{ borderBottom: '1px solid #F1F5F9' }}>
                      <td style={{ padding: '11px 16px', fontWeight: 600, color: '#1E293B' }}>{m.fullName}</td>
                      <td style={{ padding: '11px 14px', color: '#475569' }}>{m.email}</td>
                      <td style={{ padding: '11px 14px', color: '#475569' }}>{m.employeeCode || '—'}</td>
                      <td style={{ padding: '11px 14px' }}>{m.roleLabel}</td>
                      <td style={{ padding: '11px 14px' }}>
                        <span style={{ ...getStatusBadgeStyle(m.status), padding: '2px 9px', borderRadius: 9999, fontSize: 11, fontWeight: 600 }}>
                          {formatStatusLabel(m.status)}
                        </span>
                      </td>
                      <td style={{ padding: '11px 16px', color: '#64748B' }}>{formatRelativeTime(m.lastLoginAt)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: MODULES */}
      {tab === 'modules' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div style={{ fontSize: 13, color: '#64748B' }}>
              Turn modules on or off without deleting any company data. Locked modules show why they cannot be changed.
            </div>
            {!isLegacy && (
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await saasService.restoreModuleDefaults(companyId, 'Restored plan default modules');
                    await onRefresh();
                    onNotify('success', 'Restored default modules for this plan.');
                  } catch (err: any) {
                    onNotify('error', err?.message || 'Could not restore defaults.');
                  } finally {
                    setBusy(false);
                  }
                }}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#1E293B', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
              >
                <RefreshCw size={14} /> Restore Plan Defaults
              </button>
            )}
          </div>

          {groupedModules.map(([category, items]) => (
            <div key={category} style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 18 }}>
              <h4 style={{ margin: '0 0 12px', fontSize: 14, fontWeight: 700, color: '#0E7490', textTransform: 'uppercase', letterSpacing: 0.4 }}>
                {category}
              </h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))', gap: 10 }}>
                {items.map((m) => {
                  const lockReason = getModuleLockReason(m);
                  const locked = Boolean(lockReason);
                  return (
                    <div
                      key={m.moduleKey}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 12,
                        padding: '12px 14px',
                        borderRadius: 12,
                        border: m.isEnabled ? '1px solid #A5F3FC' : '1px solid #E2E8F0',
                        background: m.isEnabled ? '#F8FEFF' : '#FAFBFD',
                      }}
                    >
                      <div style={{ flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, fontWeight: 600, color: '#1E293B' }}>
                          <span>{m.displayName}</span>
                          {locked && <Lock size={13} color="#64748B" />}
                        </div>
                        {m.description && (
                          <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>{m.description}</div>
                        )}
                        {lockReason && (
                          <div style={{ fontSize: 11, color: '#B45309', marginTop: 4, fontWeight: 500 }}>
                            Locked: {lockReason}
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={m.isEnabled}
                        aria-label={`Toggle ${m.displayName}`}
                        disabled={locked || busy}
                        onClick={() => handleToggleModule(m)}
                        style={{
                          width: 44,
                          height: 24,
                          borderRadius: 9999,
                          border: 'none',
                          padding: 2,
                          background: m.isEnabled ? '#0E7490' : '#CBD5E1',
                          cursor: locked ? 'not-allowed' : 'pointer',
                          opacity: locked ? 0.6 : 1,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: m.isEnabled ? 'flex-end' : 'flex-start',
                          flexShrink: 0,
                        }}
                      >
                        <span style={{ width: 20, height: 20, borderRadius: 9999, background: '#FFFFFF' }} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* TAB 4: PLAN AND PAYMENTS (Unified Step 5 & Step 6 View) */}
      {tab === 'plan_payments' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Subscription & Billing Summary Card */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 20 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#1E293B' }}>
                  {formatPlanName(company.planCode, company.planName, isLegacy)}
                </h3>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748B' }}>
                  {isLegacy
                    ? 'Protected founding customer on Legacy plan — unlimited employees, no expiry, no suspension.'
                    : 'All renewal and payment actions preserve employee, attendance, and payroll data.'}
                </p>
              </div>
              {!isLegacy && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => onOpenRecordPayment(companyId)}
                    style={{ padding: '8px 13px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#1E293B', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                  >
                    + Record Payment
                  </button>
                  <button
                    type="button"
                    onClick={openRenewDialog}
                    style={{ padding: '8px 14px', borderRadius: 10, border: 'none', background: '#0E7490', color: '#FFFFFF', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                  >
                    Renew Subscription
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOverrideLimit(detail.usage?.maxEmployees ? String(detail.usage.maxEmployees) : '');
                      setModalReason('');
                      setModal({ type: 'LIMIT_OVERRIDE' });
                    }}
                    style={{ padding: '8px 13px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#1E293B', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                  >
                    Edit Seat Limit
                  </button>
                </div>
              )}
            </div>

            {/* Key Billing Grid: Plan, Monthly/Yearly, Amount, Paid Date, Period, Next Renewal Date, Status */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
              <div style={{ padding: 12, borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>BILLING CYCLE</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#1E293B', marginTop: 4 }}>
                  {formatBillingCycleLabel(company.billingCycle, company.subscriptionStatus, isLegacy)}
                </div>
              </div>
              <div style={{ padding: 12, borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>AMOUNT</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#1E293B', marginTop: 4 }}>
                  {isLegacy ? 'Legacy (Exempt)' : formatCurrencyINR(company.amount || 0, company.currency)}
                </div>
              </div>
              <div style={{ padding: 12, borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>LAST PAID DATE</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#1E293B', marginTop: 4 }}>
                  {formatDateDDMMYYYY(company.lastPaidDate)}
                </div>
              </div>
              <div style={{ padding: 12, borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>CURRENT PERIOD</div>
                <div style={{ fontSize: 13, fontWeight: 600, color: '#1E293B', marginTop: 4 }}>
                  {isLegacy
                    ? 'Unlimited'
                    : `${formatDateDDMMYYYY(company.currentPeriodStart || company.trialStartAt)} → ${formatDateDDMMYYYY(company.renewalDate)}`}
                </div>
              </div>
              <div style={{ padding: 12, borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>NEXT RENEWAL DATE</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#0E7490', marginTop: 4 }}>
                  {isLegacy ? 'No expiry' : formatDateDDMMYYYY(company.renewalDate)}
                </div>
              </div>
              <div style={{ padding: 12, borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>PAYMENT STATUS</div>
                <div style={{ marginTop: 4 }}>
                  <span style={{ ...getStatusBadgeStyle(company.paymentStatus || (isLegacy ? 'LEGACY' : 'NOT_PAID')), padding: '3px 9px', borderRadius: 9999, fontSize: 11, fontWeight: 600 }}>
                    {formatStatusLabel(company.paymentStatus || (isLegacy ? 'LEGACY' : 'NOT_PAID'))}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Company Payments Table with Inline Verify / Reject */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, overflow: 'hidden' }}>
            <div style={{ padding: '14px 18px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#1E293B' }}>Payment History</h3>
              <span style={{ fontSize: 12, color: '#64748B' }}>{(detail.payments || []).length} records</span>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B', fontSize: 12 }}>
                    <th style={{ padding: '11px 16px' }}>Reference</th>
                    <th style={{ padding: '11px 14px' }}>Plan & Period</th>
                    <th style={{ padding: '11px 14px' }}>Amount</th>
                    <th style={{ padding: '11px 14px' }}>Paid Date</th>
                    <th style={{ padding: '11px 14px' }}>Proof</th>
                    <th style={{ padding: '11px 14px' }}>Status</th>
                    <th style={{ padding: '11px 16px', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(detail.payments || []).length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ padding: 28, textAlign: 'center', color: '#64748B' }}>No payments recorded for this company yet.</td>
                    </tr>
                  ) : (
                    (detail.payments || []).map((p: any) => (
                      <tr key={p.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                        <td style={{ padding: '11px 16px' }}>
                          <div style={{ fontWeight: 600, color: '#1E293B' }}>{p.payment_reference}</div>
                          <div style={{ fontSize: 11, color: '#64748B' }}>{p.payment_method || 'Bank Transfer'}</div>
                        </td>
                        <td style={{ padding: '11px 14px' }}>
                          <div>{p.plan_code} · {p.billing_period}</div>
                          {p.period_start && p.period_end && (
                            <div style={{ fontSize: 11, color: '#64748B' }}>
                              {formatDateDDMMYYYY(p.period_start)} → {formatDateDDMMYYYY(p.period_end)}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '11px 14px', fontWeight: 700 }}>{formatCurrencyINR(p.amount, p.currency)}</td>
                        <td style={{ padding: '11px 14px', color: '#475569', whiteSpace: 'nowrap' }}>
                          {formatDateDDMMYYYY(p.payment_date || p.created_at)}
                        </td>
                        <td style={{ padding: '11px 14px' }}>
                          {p.proof_url ? (
                            <a href={p.proof_url} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#0E7490', fontWeight: 600 }}>
                              <FileText size={13} /> {p.proof_filename || 'View'}
                            </a>
                          ) : p.proof_filename ? (
                            <span style={{ color: '#475569' }}>{p.proof_filename}</span>
                          ) : (
                            <span style={{ color: '#94A3B8' }}>—</span>
                          )}
                        </td>
                        <td style={{ padding: '11px 14px', whiteSpace: 'nowrap' }}>
                          <span style={{ ...getStatusBadgeStyle(p.status), padding: '3px 9px', borderRadius: 9999, fontSize: 11, fontWeight: 600 }}>
                            {formatStatusLabel(p.status)}
                          </span>
                          {p.rejection_reason && (
                            <div style={{ fontSize: 11, color: '#B91C1C', marginTop: 3 }}>{p.rejection_reason}</div>
                          )}
                        </td>
                        <td style={{ padding: '11px 16px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {p.status === 'PAYMENT_PENDING' ? (
                            <div style={{ display: 'inline-flex', gap: 6 }}>
                              <button
                                type="button"
                                onClick={() => {
                                  setModalReason('');
                                  setModal({ type: 'VERIFY_PAYMENT', payment: p, action: 'VERIFY' });
                                }}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 10px', borderRadius: 8, border: 'none', background: '#15803D', color: '#FFFFFF', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
                              >
                                <CheckCircle2 size={12} /> Verify
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setModalReason('');
                                  setModal({ type: 'VERIFY_PAYMENT', payment: p, action: 'REJECT' });
                                }}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 10px', borderRadius: 8, border: '1px solid #FECACA', background: '#FEF2F2', color: '#B91C1C', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
                              >
                                <XCircle size={12} /> Reject
                              </button>
                            </div>
                          ) : (
                            <span style={{ fontSize: 11, color: '#64748B' }}>
                              {p.verified_by ? `By ${p.verified_by}` : '—'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Subscription History */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 20 }}>
            <h3 style={{ margin: '0 0 12px', fontSize: 15, fontWeight: 700, color: '#1E293B' }}>Plan & Renewal History</h3>
            {(detail.history || []).length === 0 ? (
              <div style={{ color: '#64748B', fontSize: 13 }}>No subscription history yet.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(detail.history || []).map((h: any) => (
                  <div key={h.id} style={{ padding: '10px 12px', borderRadius: 10, background: '#FAFBFD', border: '1px solid #F1F5F9', fontSize: 13 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <strong style={{ color: '#1E293B' }}>{formatActionLabel(h.event_type)}</strong>
                      <span style={{ fontSize: 12, color: '#64748B' }}>{formatDateTimeDDMMYYYY(h.created_at)}</span>
                    </div>
                    <div style={{ color: '#475569', marginTop: 3 }}>{h.reason || '—'}</div>
                    <div style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>By {h.actor_email || 'System'}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: ACTIVITY */}
      {tab === 'activity' && (
        <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, overflow: 'hidden' }}>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B', fontSize: 12 }}>
                  <th style={{ padding: '11px 16px' }}>Time</th>
                  <th style={{ padding: '11px 14px' }}>Who</th>
                  <th style={{ padding: '11px 14px' }}>Action</th>
                  <th style={{ padding: '11px 14px' }}>Change</th>
                  <th style={{ padding: '11px 14px' }}>IP</th>
                  <th style={{ padding: '11px 16px' }}>Reason</th>
                </tr>
              </thead>
              <tbody>
                {(detail.auditLogs || []).length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ padding: 28, textAlign: 'center', color: '#64748B' }}>No activity recorded for this company yet.</td>
                  </tr>
                ) : (
                  (detail.auditLogs || []).map((log: any) => (
                    <tr key={log.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                      <td style={{ padding: '11px 16px', whiteSpace: 'nowrap', color: '#64748B' }}>{formatDateTimeDDMMYYYY(log.created_at)}</td>
                      <td style={{ padding: '11px 14px', fontWeight: 500, color: '#1E293B' }}>{log.actor_email}</td>
                      <td style={{ padding: '11px 14px', fontWeight: 600, color: '#0E7490' }}>{formatActionLabel(log.action)}</td>
                      <td style={{ padding: '11px 14px', color: '#475569', maxWidth: 260 }}>
                        {log.old_values ? `${summarizeJsonDiff(log.old_values)} → ` : ''}
                        {summarizeJsonDiff(log.new_values)}
                      </td>
                      <td style={{ padding: '11px 14px', color: '#64748B' }}>{log.ip_address || '—'}</td>
                      <td style={{ padding: '11px 16px', color: '#475569' }}>{log.reason || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* RENEW SUBSCRIPTION MODAL (Shows exact new renewal date BEFORE confirming!) */}
      {showRenewModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.45)', display: 'grid', placeItems: 'center', padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 520, maxHeight: '90vh', overflowY: 'auto', background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)' }}>
            <div style={{ padding: '16px 22px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#1E293B' }}>Renew {company.companyName}</h3>
                <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748B' }}>
                  Review the calculated new renewal date before confirming. Same payment reference cannot extend twice.
                </p>
              </div>
              <button type="button" onClick={() => setShowRenewModal(false)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {/* Live Renewal Date Preview Box */}
              <div style={{ padding: 14, borderRadius: 12, background: '#ECFEFF', border: '1px solid #A5F3FC' }}>
                {renewPreviewLoading ? (
                  <div style={{ fontSize: 13, color: '#0E7490' }}>Calculating renewal dates…</div>
                ) : renewPreview ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: '#475569' }}>Current End Date</span>
                      <strong style={{ color: '#1E293B' }}>{formatDateDDMMYYYY(renewPreview.currentPeriodEnd)}</strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: '#475569' }}>New Period Starts</span>
                      <strong style={{ color: '#1E293B' }}>
                        {formatDateDDMMYYYY(renewPreview.newPeriodStart)}
                        {renewPreview.isExtendingFromCurrentEnd ? ' (extends from current end)' : ' (starts today)'}
                      </strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: 4, borderTop: '1px solid #A5F3FC' }}>
                      <span style={{ color: '#0E7490', fontWeight: 700 }}>New Renewal Date</span>
                      <strong data-testid="renew-preview-end-date" style={{ color: '#0E7490', fontSize: 15 }}>
                        {formatDateDDMMYYYY(renewPreview.newPeriodEnd)} (+{renewPreview.durationDays} days)
                      </strong>
                    </div>
                  </div>
                ) : null}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Plan</label>
                  <select
                    value={renewPlanCode}
                    onChange={(e) => {
                      setRenewPlanCode(e.target.value);
                      void loadRenewPreview(companyId, renewCycle, e.target.value, renewCustomDays);
                    }}
                    style={{ width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: 13 }}
                  >
                    {plans.filter((p) => p.code !== 'GRANDFATHERED_VRM' && p.isActive).map((p) => (
                      <option key={p.code} value={p.code}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Billing Period</label>
                  <select
                    value={renewCycle}
                    onChange={(e) => {
                      const nextCycle = e.target.value as 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
                      setRenewCycle(nextCycle);
                      void loadRenewPreview(companyId, nextCycle, renewPlanCode, renewCustomDays);
                    }}
                    style={{ width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: 13 }}
                  >
                    <option value="MONTHLY">Monthly (30 days)</option>
                    <option value="ANNUAL">Yearly (365 days)</option>
                    <option value="CUSTOM">Custom days</option>
                  </select>
                </div>
              </div>

              {renewCycle === 'CUSTOM' && (
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Custom Duration (days)</label>
                  <input
                    type="number"
                    min={1}
                    max={1095}
                    value={renewCustomDays}
                    onChange={(e) => {
                      setRenewCustomDays(e.target.value);
                      void loadRenewPreview(companyId, 'CUSTOM', renewPlanCode, e.target.value);
                    }}
                    style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }}
                  />
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Amount (₹) *</label>
                  <input type="number" min={1} value={renewAmount} onChange={(e) => setRenewAmount(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Payment Date *</label>
                  <input type="date" value={renewDate} onChange={(e) => setRenewDate(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Payment Method</label>
                  <select value={renewMethod} onChange={(e) => setRenewMethod(e.target.value)} style={{ width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: 13 }}>
                    <option value="BANK_TRANSFER">Bank Transfer / NEFT</option>
                    <option value="UPI">UPI</option>
                    <option value="CHEQUE">Cheque</option>
                    <option value="CARD">Card</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Payment Reference / UTR *</label>
                  <input value={renewRef} onChange={(e) => setRenewRef(e.target.value)} placeholder="e.g. UTR-RENEW-001" style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
                </div>
              </div>

              <input value={renewProofName} onChange={(e) => setRenewProofName(e.target.value)} placeholder="Proof filename (optional)" style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
              <input value={renewReason} onChange={(e) => setRenewReason(e.target.value)} placeholder="Renewal note (optional)" style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
            </div>

            <div style={{ padding: '14px 22px', borderTop: '1px solid #E7ECF3', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => setShowRenewModal(false)} style={{ padding: '8px 16px', borderRadius: 11, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#334155', fontWeight: 600, cursor: 'pointer' }}>
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || renewPreviewLoading}
                onClick={handleRenewSubmit}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 18px', borderRadius: 11, border: 'none', background: '#0E7490', color: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}
              >
                <Check size={14} /> {busy ? 'Renewing…' : 'Confirm Renewal'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation + Reason Modal for Suspend / Reactivate / Archive / Restore / Extend Trial / Change Plan / Limit / Verify Payment */}
      {modal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.45)', display: 'grid', placeItems: 'center', padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 480, background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)' }}>
            <div style={{ padding: '16px 22px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#1E293B' }}>
                {modal.type === 'SUSPEND' && `Suspend ${company.companyName}`}
                {modal.type === 'REACTIVATE' && `Reactivate ${company.companyName}`}
                {modal.type === 'ARCHIVE' && `Archive ${company.companyName}`}
                {modal.type === 'RESTORE' && `Restore ${company.companyName}`}
                {modal.type === 'EXTEND_TRIAL' && `Extend Trial for ${company.companyName}`}
                {modal.type === 'CHANGE_PLAN' && `Change Plan for ${company.companyName}`}
                {modal.type === 'LIMIT_OVERRIDE' && `Update Employee Limit`}
                {modal.type === 'VERIFY_PAYMENT' && (modal.action === 'VERIFY' ? 'Verify & Approve Payment' : 'Reject Payment')}
              </h3>
              <button type="button" onClick={() => setModal(null)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 14 }}>
              {modal.type === 'SUSPEND' && (
                <div style={{ padding: 12, borderRadius: 10, background: '#FEF2F2', color: '#B91C1C', fontSize: 13 }}>
                  Suspending blocks logins for <strong>{company.companyName}</strong> only. No employee, attendance, or payroll data will be deleted.
                </div>
              )}
              {modal.type === 'ARCHIVE' && (
                <div style={{ padding: 12, borderRadius: 10, background: '#F8FAFC', border: '1px solid #CBD5E1', color: '#334155', fontSize: 13 }}>
                  Archiving hides <strong>{company.companyName}</strong> from active lists and blocks logins while keeping 100% of its data intact. You can restore it anytime.
                </div>
              )}
              {modal.type === 'EXTEND_TRIAL' && (
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Extra Trial Days</label>
                  <input type="number" min={1} max={180} value={extraTrialDays} onChange={(e) => setExtraTrialDays(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }} />
                </div>
              )}
              {modal.type === 'CHANGE_PLAN' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>New Plan</label>
                    <select value={targetPlanCode} onChange={(e) => setTargetPlanCode(e.target.value)} style={{ width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: 14 }}>
                      {plans.filter((p) => p.code !== 'GRANDFATHERED_VRM' && p.isActive).map((p) => (
                        <option key={p.code} value={p.code}>{p.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Billing Period</label>
                    <select value={targetBillingCycle} onChange={(e) => setTargetBillingCycle(e.target.value as any)} style={{ width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: 14 }}>
                      <option value="MONTHLY">Monthly</option>
                      <option value="ANNUAL">Yearly</option>
                      <option value="CUSTOM">Custom</option>
                    </select>
                  </div>
                </div>
              )}
              {modal.type === 'LIMIT_OVERRIDE' && (
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Max Active Employees (blank to use plan default)</label>
                  <input type="number" min={1} value={overrideLimit} onChange={(e) => setOverrideLimit(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }} />
                </div>
              )}
              {modal.type === 'VERIFY_PAYMENT' && (
                <div style={{ padding: 12, borderRadius: 10, background: '#F8FAFC', fontSize: 13 }}>
                  <strong>{modal.payment.payment_reference}</strong> · {formatCurrencyINR(modal.payment.amount, modal.payment.currency)}
                </div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>
                  {modal.type === 'VERIFY_PAYMENT' && modal.action === 'VERIFY' ? 'Note (optional)' : 'Reason (required for Activity Log) *'}
                </label>
                <textarea
                  rows={3}
                  value={modalReason}
                  onChange={(e) => setModalReason(e.target.value)}
                  placeholder="Explain why this change is being made…"
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, resize: 'vertical', boxSizing: 'border-box' }}
                />
              </div>
            </div>
            <div style={{ padding: '14px 22px', borderTop: '1px solid #E7ECF3', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => setModal(null)} style={{ padding: '8px 16px', borderRadius: 11, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#334155', fontWeight: 600, cursor: 'pointer' }}>
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirmAction}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '8px 18px',
                  borderRadius: 11,
                  border: 'none',
                  background:
                    modal.type === 'SUSPEND' || (modal.type === 'VERIFY_PAYMENT' && modal.action === 'REJECT')
                      ? '#DC2626'
                      : '#0E7490',
                  color: '#FFFFFF',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <Check size={14} /> {busy ? 'Applying…' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
