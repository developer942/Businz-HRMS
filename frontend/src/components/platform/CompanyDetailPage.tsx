import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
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
  Sliders,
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
  PORTAL_UI,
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
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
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

  // Call Tracking usage counts ONLY (privacy-protected — zero phone numbers or call details)
  const [callTrackingUsage, setCallTrackingUsage] = useState<{
    moduleEnabled: boolean;
    activeDevicesCount: number;
    consentedEmployeesCount: number;
    totalSyncedCallsCount: number;
    callsLast30DaysCount: number;
    lastSyncAt: string | null;
    retentionDays: number;
    retentionPreview: {
      autoDeleteEnabled: boolean;
      mode: string;
      wouldDeleteCallLogs: number;
      wouldDeleteCallNotes: number;
    };
  } | null>(null);
  const [callTrackingUsageLoading, setCallTrackingUsageLoading] = useState(false);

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

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handleOutside = (ev: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(ev.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [moreMenuOpen]);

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

  const loadCallTrackingUsage = React.useCallback(async (cid: string) => {
    setCallTrackingUsageLoading(true);
    try {
      const data = await saasService.getCompanyCallTrackingUsage(cid);
      setCallTrackingUsage(data);
    } catch {
      setCallTrackingUsage(null);
    } finally {
      setCallTrackingUsageLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (company?.companyId) {
      void loadCallTrackingUsage(company.companyId);
    }
  }, [company?.companyId, loadCallTrackingUsage]);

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
  const isTrialCompany = ['TRIAL_PENDING', 'TRIAL_ACTIVE', 'TRIAL_EXPIRING', 'TRIAL_EXPIRED'].includes(
    String(company.subscriptionStatus || '').toUpperCase()
  );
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
    if (isLegacy && m.moduleKey !== 'call_tracking' && m.moduleKey !== 'biometric_adms') {
      return 'Legacy plan keeps all modules enabled.';
    }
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
      if (m.moduleKey === 'call_tracking') {
        void loadCallTrackingUsage(companyId);
      }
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: PORTAL_UI.gap }}>
      {/* Breadcrumb & Single-Row Header (Renew as primary button, others in More menu) */}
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

        <div className="sa-page-header">
          <div className="sa-page-header-left">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={PORTAL_UI.pageTitle}>{company.companyName}</h2>
              <span style={{ ...getStatusBadgeStyle(isArchived ? 'ARCHIVED' : (company.subscriptionStatus || company.companyStatus)), padding: '3px 10px', borderRadius: 9999, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
                {formatStatusLabel(isArchived ? 'ARCHIVED' : (company.subscriptionStatus || company.companyStatus))}
              </span>
              <span style={{ padding: '3px 10px', borderRadius: 9999, fontSize: 12, fontWeight: 600, background: isLegacy ? '#ECFEFF' : '#F1F5F9', color: isLegacy ? '#0E7490' : '#334155', whiteSpace: 'nowrap' }}>
                {formatPlanName(company.planCode, company.planName, isLegacy)}
              </span>
            </div>
            <p style={{ ...PORTAL_UI.pageSubtitle, fontSize: 13 }}>
              Code: <strong style={{ color: '#334155' }}>{company.companyCode}</strong> · CEO:{' '}
              <strong style={{ color: '#334155' }}>{company.ceoEmail || 'Not set'}</strong> · {company.timezone}
            </p>
          </div>

          {!isLegacy && (
            <div className="sa-page-actions">
              {isArchived ? (
                <button
                  type="button"
                  className="sa-btn-primary"
                  onClick={() => {
                    setModalReason('');
                    setModal({ type: 'RESTORE' });
                  }}
                  style={PORTAL_UI.btnPrimary}
                >
                  <ArchiveRestore size={15} /> Restore Company
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    data-testid="sa-detail-renew-btn"
                    className="sa-btn-primary"
                    onClick={openRenewDialog}
                    style={PORTAL_UI.btnPrimary}
                  >
                    <Calendar size={15} /> Renew
                  </button>

                  <div ref={moreMenuRef} style={{ position: 'relative' }}>
                    <button
                      type="button"
                      data-testid="sa-detail-more-btn"
                      aria-haspopup="menu"
                      aria-expanded={moreMenuOpen}
                      className="sa-btn-secondary"
                      onClick={() => setMoreMenuOpen((open) => !open)}
                      style={{
                        ...PORTAL_UI.btnSecondary,
                        border: moreMenuOpen ? '1px solid #0E7490' : '1px solid #E2E8F0',
                      }}
                    >
                      <span>More</span>
                      <ChevronDown
                        size={15}
                        color="#64748B"
                        style={{
                          transform: moreMenuOpen ? 'rotate(180deg)' : 'none',
                          transition: 'transform 0.15s ease',
                        }}
                      />
                    </button>

                    {moreMenuOpen && (
                      <div
                        data-testid="sa-detail-more-menu"
                        role="menu"
                        style={{
                          position: 'absolute',
                          top: 'calc(100% + 8px)',
                          right: 0,
                          width: 210,
                          background: '#FFFFFF',
                          border: '1px solid #E7ECF3',
                          borderRadius: 12,
                          padding: 6,
                          boxShadow: '0 16px 24px -4px rgba(15, 23, 42, 0.14), 0 6px 10px -4px rgba(15, 23, 42, 0.06)',
                          zIndex: 60,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 2,
                        }}
                      >
                        <button
                          type="button"
                          role="menuitem"
                          className="sa-menu-item"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setTargetPlanCode(company.planCode || 'STANDARD');
                            setModalReason('');
                            setModal({ type: 'CHANGE_PLAN' });
                          }}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 9,
                            width: '100%',
                            padding: '9px 10px',
                            borderRadius: 8,
                            border: 'none',
                            background: 'transparent',
                            color: '#1E293B',
                            fontSize: 13,
                            fontWeight: 600,
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <Sliders size={14} color="#0E7490" /> Change Plan
                        </button>

                        <button
                          type="button"
                          role="menuitem"
                          className="sa-menu-item"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            onOpenRecordPayment(companyId);
                          }}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 9,
                            width: '100%',
                            padding: '9px 10px',
                            borderRadius: 8,
                            border: 'none',
                            background: 'transparent',
                            color: '#1E293B',
                            fontSize: 13,
                            fontWeight: 600,
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <CreditCard size={14} color="#0E7490" /> Record Payment
                        </button>

                        {isTrialCompany && (
                          <button
                            type="button"
                            role="menuitem"
                            className="sa-menu-item"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              setExtraTrialDays('7');
                              setModalReason('');
                              setModal({ type: 'EXTEND_TRIAL' });
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 9,
                              width: '100%',
                              padding: '9px 10px',
                              borderRadius: 8,
                              border: 'none',
                              background: 'transparent',
                              color: '#1E293B',
                              fontSize: 13,
                              fontWeight: 600,
                              cursor: 'pointer',
                              textAlign: 'left',
                            }}
                          >
                            <Clock size={14} color="#0E7490" /> Extend Trial
                          </button>
                        )}

                        <div style={{ height: 1, background: '#F1F5F9', margin: '4px 6px' }} />

                        <button
                          type="button"
                          role="menuitem"
                          className={isSuspended ? 'sa-menu-item' : 'sa-menu-item-danger'}
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setModalReason('');
                            setModal({ type: isSuspended ? 'REACTIVATE' : 'SUSPEND' });
                          }}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 9,
                            width: '100%',
                            padding: '9px 10px',
                            borderRadius: 8,
                            border: 'none',
                            background: 'transparent',
                            color: isSuspended ? '#15803D' : '#B91C1C',
                            fontSize: 13,
                            fontWeight: 600,
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          {isSuspended ? <PlayCircle size={14} /> : <PauseCircle size={14} />}
                          {isSuspended ? 'Reactivate' : 'Suspend'}
                        </button>

                        <button
                          type="button"
                          role="menuitem"
                          className="sa-menu-item"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setModalReason('');
                            setModal({ type: 'ARCHIVE' });
                          }}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 9,
                            width: '100%',
                            padding: '9px 10px',
                            borderRadius: 8,
                            border: 'none',
                            background: 'transparent',
                            color: '#475569',
                            fontSize: 13,
                            fontWeight: 600,
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <Archive size={14} /> Archive Company
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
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
                height: 40,
                padding: '0 14px',
                border: 'none',
                borderBottom: active ? '2px solid #0E7490' : '2px solid transparent',
                background: 'none',
                color: active ? '#0E7490' : '#64748B',
                fontSize: 14,
                fontWeight: active ? 700 : 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: PORTAL_UI.gap }}>
          <div className="sa-three-col">
            <div style={{ ...PORTAL_UI.card, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Employees</div>
              <div style={{ fontSize: 26, fontWeight: 700, color: '#1E293B', marginTop: 8, fontVariantNumeric: 'tabular-nums' }}>
                {empCounts.active} <span style={{ fontSize: 13.5, fontWeight: 500, color: '#64748B' }}>active</span>
              </div>
              <div style={{ fontSize: 12, color: '#64748B', marginTop: 6 }}>
                Inactive: {empCounts.inactive} · Total records: {empCounts.total}
              </div>
              <div style={{ fontSize: 12, color: '#0E7490', marginTop: 4, fontWeight: 600 }}>
                Limit: {isLegacy ? 'Unlimited (Legacy plan)' : (detail.usage?.maxEmployees ?? 'Custom')}
              </div>
            </div>

            <div style={{ ...PORTAL_UI.card, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Login Users</div>
              <div style={{ fontSize: 26, fontWeight: 700, color: '#1E293B', marginTop: 8, fontVariantNumeric: 'tabular-nums' }}>
                {loginCounts.active} <span style={{ fontSize: 13.5, fontWeight: 500, color: '#64748B' }}>active logins</span>
              </div>
              <div style={{ fontSize: 12, color: '#64748B', marginTop: 6 }}>
                Inactive: {loginCounts.inactive} · Total: {loginCounts.total}
              </div>
              <div
                title={company.ceoEmail || 'Not set'}
                style={{
                  fontSize: 12,
                  color: '#475569',
                  marginTop: 4,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                CEO: {company.ceoEmail || 'Not set'}
              </div>
            </div>

            <div style={{ ...PORTAL_UI.card, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Workspace Records</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 10, fontSize: 13, color: '#334155' }}>
                <div>Departments: <strong>{entityCounts.departments}</strong></div>
                <div>Assets: <strong>{entityCounts.assets}</strong></div>
                <div>Attendance: <strong>{entityCounts.attendance}</strong></div>
                <div>Leave: <strong>{entityCounts.leave}</strong></div>
                <div>Payroll: <strong>{entityCounts.payroll}</strong></div>
              </div>
            </div>
          </div>

          {/* Call Tracking Usage (Counts Only — Privacy Protected, Zero Phone Numbers) */}
          <div style={PORTAL_UI.card} data-testid="sa-call-tracking-usage-card">
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              <div>
                <h3 style={{ ...PORTAL_UI.sectionTitle, margin: 0 }}>Call Tracking Usage (Counts Only)</h3>
                <p style={{ margin: '2px 0 0', fontSize: 12.5, color: '#64748B' }}>
                  Privacy protected: only aggregate counts are shown here. Phone numbers, contacts, and call notes are never visible to Super Admin.
                </p>
              </div>
              <span
                style={{
                  padding: '4px 10px',
                  borderRadius: 9999,
                  fontSize: 12,
                  fontWeight: 700,
                  background: callTrackingUsage?.moduleEnabled ? '#DCFCE7' : '#F1F5F9',
                  color: callTrackingUsage?.moduleEnabled ? '#15803D' : '#64748B',
                }}
              >
                {callTrackingUsageLoading
                  ? 'Checking…'
                  : callTrackingUsage?.moduleEnabled
                    ? 'Module ON'
                    : 'Module OFF'}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, fontSize: 13 }}>
              <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E7ECF3' }}>
                <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 600 }}>Consented Employees</div>
                <div style={{ fontSize: 18, fontWeight: 700, color: '#1E293B', marginTop: 2 }}>
                  {callTrackingUsage?.consentedEmployeesCount ?? 0}
                </div>
              </div>
              <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E7ECF3' }}>
                <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 600 }}>Active Devices</div>
                <div style={{ fontSize: 18, fontWeight: 700, color: '#1E293B', marginTop: 2 }}>
                  {callTrackingUsage?.activeDevicesCount ?? 0}
                </div>
              </div>
              <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E7ECF3' }}>
                <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 600 }}>Total Synced Calls</div>
                <div style={{ fontSize: 18, fontWeight: 700, color: '#0E7490', marginTop: 2 }}>
                  {callTrackingUsage?.totalSyncedCallsCount ?? 0}
                </div>
              </div>
              <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E7ECF3' }}>
                <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 600 }}>Calls (Last 30 Days)</div>
                <div style={{ fontSize: 18, fontWeight: 700, color: '#1E293B', marginTop: 2 }}>
                  {callTrackingUsage?.callsLast30DaysCount ?? 0}
                </div>
              </div>
              <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E7ECF3' }}>
                <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 600 }}>Last Sync</div>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: '#334155', marginTop: 6 }}>
                  {formatRelativeTime(callTrackingUsage?.lastSyncAt)}
                </div>
              </div>
              <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E7ECF3' }}>
                <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 600 }}>Retention Preview</div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: '#B45309', marginTop: 5 }}>
                  {callTrackingUsage?.retentionPreview?.wouldDeleteCallLogs ?? 0} older than {callTrackingUsage?.retentionDays ?? 180}d (auto-delete OFF)
                </div>
              </div>
            </div>
          </div>

          {/* CEO Invite Link Reissue Box */}
          {!isLegacy && (
            <div style={{ ...PORTAL_UI.card, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <Link2 size={17} color="#0E7490" style={{ flexShrink: 0 }} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: '#1E293B' }}>Company CEO Setup Invite Link</div>
                    <div style={{ fontSize: 12.5, color: '#64748B', marginTop: 2 }}>
                      Reissue a fresh 48-hour single-use password setup link for {company.ceoEmail || 'the Company CEO'}.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleResendInvite}
                  style={{
                    ...PORTAL_UI.btnSecondary,
                    border: '1px solid #0E7490',
                    background: '#ECFEFF',
                    color: '#0E7490',
                  }}
                >
                  <RefreshCw size={14} /> Resend CEO Invite
                </button>
              </div>
              {freshInviteUrl && (
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input readOnly value={freshInviteUrl} style={{ ...PORTAL_UI.input, flex: '1 1 260px', fontSize: 12.5, background: '#F8FAFC' }} />
                  <button
                    type="button"
                    className="sa-btn-primary"
                    onClick={() => {
                      navigator.clipboard?.writeText(freshInviteUrl);
                      setInviteCopied(true);
                      setTimeout(() => setInviteCopied(false), 2000);
                    }}
                    style={PORTAL_UI.btnPrimary}
                  >
                    <Copy size={14} /> {inviteCopied ? 'Copied' : 'Copy Link'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Privacy Guarantee */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 18px', borderRadius: 12, background: '#FFFFFF', border: '1px solid #E7ECF3', fontSize: 13, color: '#475569' }}>
            <Shield size={16} color="#0E7490" style={{ flexShrink: 0 }} />
            <span>
              <strong style={{ color: '#1E293B' }}>Privacy Protection:</strong> Employee salary, bank details, uploaded documents, and GPS locations are strictly hidden from the Super Admin Portal.
            </span>
          </div>

          {/* Company Profile Edit — Equal 2-Column Aligned Form Grid */}
          <div style={PORTAL_UI.card}>
            <h3 style={{ ...PORTAL_UI.sectionTitle, marginBottom: 16 }}>Company Information</h3>
            <div className="sa-form-grid-2">
              <div>
                <label style={PORTAL_UI.label}>Company Name</label>
                <input value={editName} onChange={(e) => setEditName(e.target.value)} style={PORTAL_UI.input} />
              </div>
              <div>
                <label style={PORTAL_UI.label}>Legal Name</label>
                <input value={editLegal} onChange={(e) => setEditLegal(e.target.value)} style={PORTAL_UI.input} />
              </div>
              <div>
                <label style={PORTAL_UI.label}>GSTIN</label>
                <input value={editGstin} onChange={(e) => setEditGstin(e.target.value)} placeholder="Optional" style={PORTAL_UI.input} />
              </div>
              <div>
                <label style={PORTAL_UI.label}>Contact Person</label>
                <input value={editContactPerson} onChange={(e) => setEditContactPerson(e.target.value)} style={PORTAL_UI.input} />
              </div>
              <div>
                <label style={PORTAL_UI.label}>Contact Email</label>
                <input value={editContactEmail} onChange={(e) => setEditContactEmail(e.target.value)} style={PORTAL_UI.input} />
              </div>
              <div>
                <label style={PORTAL_UI.label}>Contact Phone</label>
                <input value={editContactPhone} onChange={(e) => setEditContactPhone(e.target.value)} style={PORTAL_UI.input} />
              </div>
              <div>
                <label style={PORTAL_UI.label}>Address</label>
                <input value={editAddress} onChange={(e) => setEditAddress(e.target.value)} style={PORTAL_UI.input} />
              </div>
              <div>
                <label style={PORTAL_UI.label}>Time Zone</label>
                <input value={editTz} onChange={(e) => setEditTz(e.target.value)} style={PORTAL_UI.input} />
              </div>
            </div>
            <div style={{ marginTop: 18 }}>
              <button
                type="button"
                className="sa-btn-primary"
                disabled={busy}
                onClick={handleSaveMetadata}
                style={PORTAL_UI.btnPrimary}
              >
                {busy ? 'Saving…' : 'Save Details'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: USERS */}
      {tab === 'users' && (
        <div style={PORTAL_UI.tableCard}>
          <div style={{ padding: '16px 20px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h3 style={PORTAL_UI.sectionTitle}>Login Users</h3>
              <p style={{ margin: '2px 0 0', fontSize: 12.5, color: '#64748B' }}>
                Showing login identities only (no salary, bank details, documents, or GPS location).
              </p>
            </div>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: '#0E7490' }}>
              {loginCounts.active} active / {loginCounts.total} total
            </span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3' }}>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 16px' }}>Name</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Email</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Employee Code</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Role</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Status</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 16px' }}>Last Login</th>
                </tr>
              </thead>
              <tbody>
                {(detail.members || []).length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ padding: 28, textAlign: 'center', color: '#64748B' }}>No login users found.</td>
                  </tr>
                ) : (
                  (detail.members || []).map((m: any) => (
                    <tr key={m.membershipId} style={{ height: 54, borderBottom: '1px solid #F1F5F9' }}>
                      <td style={{ padding: '12px 16px', fontWeight: 600, color: '#1E293B', whiteSpace: 'nowrap' }}>{m.fullName}</td>
                      <td style={{ padding: '12px 14px', color: '#475569', maxWidth: 240 }}>
                        <div title={m.email} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {m.email}
                        </div>
                      </td>
                      <td style={{ padding: '12px 14px', color: '#475569', whiteSpace: 'nowrap' }}>{m.employeeCode || '—'}</td>
                      <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>{m.roleLabel}</td>
                      <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>
                        <span style={{ ...getStatusBadgeStyle(m.status), padding: '3px 9px', borderRadius: 9999, fontSize: 11.5, fontWeight: 600, display: 'inline-block' }}>
                          {formatStatusLabel(m.status)}
                        </span>
                      </td>
                      <td style={{ padding: '12px 16px', color: '#64748B', whiteSpace: 'nowrap' }}>{formatRelativeTime(m.lastLoginAt)}</td>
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: PORTAL_UI.gap }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div style={{ fontSize: 13.5, color: '#64748B' }}>
              Turn modules on or off without deleting any company data. Locked modules show why they cannot be changed.
            </div>
            {!isLegacy && (
              <button
                type="button"
                className="sa-btn-secondary"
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
                style={PORTAL_UI.btnSecondary}
              >
                <RefreshCw size={14} /> Restore Plan Defaults
              </button>
            )}
          </div>

          {groupedModules.map(([category, items]) => (
            <div key={category} style={PORTAL_UI.card}>
              <h4 style={{ margin: '0 0 14px', fontSize: 12.5, fontWeight: 700, color: '#0E7490', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: PORTAL_UI.gap }}>
          {/* Subscription & Billing Summary Card */}
          <div style={PORTAL_UI.card}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16 }}>
              <div>
                <h3 style={PORTAL_UI.sectionTitle}>
                  {formatPlanName(company.planCode, company.planName, isLegacy)}
                </h3>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748B' }}>
                  {isLegacy
                    ? 'Protected founding customer on Legacy plan — unlimited employees, no expiry, no suspension.'
                    : 'All renewal and payment actions preserve employee, attendance, and payroll data.'}
                </p>
              </div>
              {!isLegacy && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                  <button
                    type="button"
                    className="sa-btn-secondary"
                    onClick={() => onOpenRecordPayment(companyId)}
                    style={PORTAL_UI.btnSecondary}
                  >
                    + Record Payment
                  </button>
                  <button
                    type="button"
                    className="sa-btn-secondary"
                    onClick={() => {
                      setOverrideLimit(detail.usage?.maxEmployees ? String(detail.usage.maxEmployees) : '');
                      setModalReason('');
                      setModal({ type: 'LIMIT_OVERRIDE' });
                    }}
                    style={PORTAL_UI.btnSecondary}
                  >
                    Edit Seat Limit
                  </button>
                  <button
                    type="button"
                    className="sa-btn-primary"
                    onClick={openRenewDialog}
                    style={PORTAL_UI.btnPrimary}
                  >
                    Renew Subscription
                  </button>
                </div>
              )}
            </div>

            {/* Key Billing Grid: Balanced 3x2 Equal Columns */}
            <div className="sa-three-col">
              <div style={{ padding: 14, borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Billing Cycle</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#1E293B', marginTop: 4 }}>
                  {formatBillingCycleLabel(company.billingCycle, company.subscriptionStatus, isLegacy)}
                </div>
              </div>
              <div style={{ padding: 14, borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Amount</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#1E293B', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
                  {isLegacy ? 'Legacy (Exempt)' : formatCurrencyINR(company.amount || 0, company.currency)}
                </div>
              </div>
              <div style={{ padding: 14, borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Last Paid Date</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#1E293B', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
                  {formatDateDDMMYYYY(company.lastPaidDate)}
                </div>
              </div>
              <div style={{ padding: 14, borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Current Period</div>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: '#1E293B', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
                  {isLegacy
                    ? 'Unlimited'
                    : `${formatDateDDMMYYYY(company.currentPeriodStart || company.trialStartAt)} → ${formatDateDDMMYYYY(company.renewalDate)}`}
                </div>
              </div>
              <div style={{ padding: 14, borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Next Renewal Date</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#0E7490', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
                  {isLegacy ? 'No expiry' : formatDateDDMMYYYY(company.renewalDate)}
                </div>
              </div>
              <div style={{ padding: 14, borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9' }}>
                <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Payment Status</div>
                <div style={{ marginTop: 4 }}>
                  <span style={{ ...getStatusBadgeStyle(company.paymentStatus || (isLegacy ? 'LEGACY' : 'NOT_PAID')), padding: '3px 9px', borderRadius: 9999, fontSize: 11.5, fontWeight: 600, display: 'inline-block' }}>
                    {formatStatusLabel(company.paymentStatus || (isLegacy ? 'LEGACY' : 'NOT_PAID'))}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Company Payments Table with Inline Verify / Reject */}
          <div style={PORTAL_UI.tableCard}>
            <div style={{ padding: '16px 20px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={PORTAL_UI.sectionTitle}>Payment History</h3>
              <span style={{ fontSize: 12.5, color: '#64748B' }}>{(detail.payments || []).length} records</span>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3' }}>
                    <th style={{ ...PORTAL_UI.th, padding: '12px 16px' }}>Reference</th>
                    <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Plan & Period</th>
                    <th style={{ ...PORTAL_UI.thRight, padding: '12px 14px' }}>Amount</th>
                    <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Paid Date</th>
                    <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Proof</th>
                    <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Status</th>
                    <th style={{ ...PORTAL_UI.thRight, padding: '12px 16px' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(detail.payments || []).length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ padding: 28, textAlign: 'center', color: '#64748B' }}>No payments recorded for this company yet.</td>
                    </tr>
                  ) : (
                    (detail.payments || []).map((p: any) => (
                      <tr key={p.id} style={{ height: 58, borderBottom: '1px solid #F1F5F9' }}>
                        <td style={{ padding: '12px 16px', whiteSpace: 'nowrap' }}>
                          <div style={{ fontWeight: 600, color: '#1E293B' }}>{p.payment_reference}</div>
                          <div style={{ fontSize: 11.5, color: '#64748B' }}>{p.payment_method || 'Bank Transfer'}</div>
                        </td>
                        <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>
                          <div>{p.plan_code} · {p.billing_period}</div>
                          {p.period_start && p.period_end && (
                            <div style={{ fontSize: 11.5, color: '#64748B' }}>
                              {formatDateDDMMYYYY(p.period_start)} → {formatDateDDMMYYYY(p.period_end)}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '12px 14px', textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                          {formatCurrencyINR(p.amount, p.currency)}
                        </td>
                        <td style={{ padding: '12px 14px', color: '#475569', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                          {formatDateDDMMYYYY(p.payment_date || p.created_at)}
                        </td>
                        <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>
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
                        <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>
                          <span style={{ ...getStatusBadgeStyle(p.status), padding: '3px 9px', borderRadius: 9999, fontSize: 11.5, fontWeight: 600, display: 'inline-block' }}>
                            {formatStatusLabel(p.status)}
                          </span>
                          {p.rejection_reason && (
                            <div style={{ fontSize: 11.5, color: '#B91C1C', marginTop: 3 }}>{p.rejection_reason}</div>
                          )}
                        </td>
                        <td style={{ padding: '12px 16px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {p.status === 'PAYMENT_PENDING' ? (
                            <div style={{ display: 'inline-flex', gap: 6 }}>
                              <button
                                type="button"
                                onClick={() => {
                                  setModalReason('');
                                  setModal({ type: 'VERIFY_PAYMENT', payment: p, action: 'VERIFY' });
                                }}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 32, padding: '0 10px', borderRadius: 8, border: 'none', background: '#15803D', color: '#FFFFFF', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                              >
                                <CheckCircle2 size={12} /> Verify
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setModalReason('');
                                  setModal({ type: 'VERIFY_PAYMENT', payment: p, action: 'REJECT' });
                                }}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 32, padding: '0 10px', borderRadius: 8, border: '1px solid #FECACA', background: '#FEF2F2', color: '#B91C1C', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                              >
                                <XCircle size={12} /> Reject
                              </button>
                            </div>
                          ) : (
                            <span style={{ fontSize: 12, color: '#64748B' }}>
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
          <div style={PORTAL_UI.card}>
            <h3 style={{ ...PORTAL_UI.sectionTitle, marginBottom: 12 }}>Plan & Renewal History</h3>
            {(detail.history || []).length === 0 ? (
              <div style={{ color: '#64748B', fontSize: 13 }}>No subscription history yet.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(detail.history || []).map((h: any) => (
                  <div key={h.id} style={{ padding: '12px 14px', borderRadius: 12, background: '#FAFBFD', border: '1px solid #F1F5F9', fontSize: 13 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <strong style={{ color: '#1E293B' }}>{formatActionLabel(h.event_type)}</strong>
                      <span style={{ fontSize: 12, color: '#64748B', whiteSpace: 'nowrap' }}>{formatDateTimeDDMMYYYY(h.created_at)}</span>
                    </div>
                    <div style={{ color: '#475569', marginTop: 3 }}>{h.reason || '—'}</div>
                    <div style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>By {h.actor_email || 'System'}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: ACTIVITY */}
      {tab === 'activity' && (
        <div style={PORTAL_UI.tableCard}>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3' }}>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 16px' }}>Time</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Who</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Action</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>Change</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 14px' }}>IP</th>
                  <th style={{ ...PORTAL_UI.th, padding: '12px 16px' }}>Reason</th>
                </tr>
              </thead>
              <tbody>
                {(detail.auditLogs || []).length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ padding: 28, textAlign: 'center', color: '#64748B' }}>No activity recorded for this company yet.</td>
                  </tr>
                ) : (
                  (detail.auditLogs || []).map((log: any) => (
                    <tr key={log.id} style={{ borderBottom: '1px solid #F1F5F9', verticalAlign: 'top' }}>
                      <td style={{ padding: '12px 16px', whiteSpace: 'nowrap', color: '#64748B', fontVariantNumeric: 'tabular-nums' }}>{formatDateTimeDDMMYYYY(log.created_at)}</td>
                      <td style={{ padding: '12px 14px', fontWeight: 600, color: '#1E293B', whiteSpace: 'nowrap' }}>{log.actor_email}</td>
                      <td style={{ padding: '12px 14px', fontWeight: 600, color: '#0E7490', whiteSpace: 'nowrap' }}>{formatActionLabel(log.action)}</td>
                      <td style={{ padding: '12px 14px', color: '#475569', maxWidth: 260 }}>
                        {log.old_values ? `${summarizeJsonDiff(log.old_values)} → ` : ''}
                        {summarizeJsonDiff(log.new_values)}
                      </td>
                      <td style={{ padding: '12px 14px', color: '#64748B', whiteSpace: 'nowrap', fontFamily: 'monospace', fontSize: 12 }}>{log.ip_address || '—'}</td>
                      <td style={{ padding: '12px 16px', color: '#475569' }}>{log.reason || '—'}</td>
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
        <div style={PORTAL_UI.modalOverlay}>
          <div style={{ width: '100%', maxWidth: 540, maxHeight: '90vh', overflow: 'hidden', display: 'flex', flexDirection: 'column', background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)' }}>
            <div style={PORTAL_UI.modalHeader}>
              <div>
                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1E293B' }}>Renew {company.companyName}</h3>
                <p style={{ margin: '2px 0 0', fontSize: 12.5, color: '#64748B' }}>
                  Review the calculated new renewal date before confirming. Same payment reference cannot extend twice.
                </p>
              </div>
              <button type="button" onClick={() => setShowRenewModal(false)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', padding: 4 }} aria-label="Close">
                <X size={18} />
              </button>
            </div>

            <div style={{ ...PORTAL_UI.modalBody, overflowY: 'auto' }}>
              {/* Live Renewal Date Preview Box */}
              <div style={{ padding: 14, borderRadius: 12, background: '#ECFEFF', border: '1px solid #A5F3FC' }}>
                {renewPreviewLoading ? (
                  <div style={{ fontSize: 13, color: '#0E7490' }}>Calculating renewal dates…</div>
                ) : renewPreview ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ color: '#475569' }}>Current End Date</span>
                      <strong style={{ color: '#1E293B' }}>{formatDateDDMMYYYY(renewPreview.currentPeriodEnd)}</strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ color: '#475569' }}>New Period Starts</span>
                      <strong style={{ color: '#1E293B' }}>
                        {formatDateDDMMYYYY(renewPreview.newPeriodStart)}
                        {renewPreview.isExtendingFromCurrentEnd ? ' (extends from current end)' : ' (starts today)'}
                      </strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, paddingTop: 6, borderTop: '1px solid #A5F3FC' }}>
                      <span style={{ color: '#0E7490', fontWeight: 700 }}>New Renewal Date</span>
                      <strong data-testid="renew-preview-end-date" style={{ color: '#0E7490', fontSize: 14.5 }}>
                        {formatDateDDMMYYYY(renewPreview.newPeriodEnd)} (+{renewPreview.durationDays} days)
                      </strong>
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="sa-form-grid-2">
                <div>
                  <label style={PORTAL_UI.label}>Plan</label>
                  <select
                    value={renewPlanCode}
                    onChange={(e) => {
                      setRenewPlanCode(e.target.value);
                      void loadRenewPreview(companyId, renewCycle, e.target.value, renewCustomDays);
                    }}
                    style={PORTAL_UI.select}
                  >
                    {plans.filter((p) => p.code !== 'GRANDFATHERED_VRM' && p.isActive).map((p) => (
                      <option key={p.code} value={p.code}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={PORTAL_UI.label}>Billing Period</label>
                  <select
                    value={renewCycle}
                    onChange={(e) => {
                      const nextCycle = e.target.value as 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
                      setRenewCycle(nextCycle);
                      void loadRenewPreview(companyId, nextCycle, renewPlanCode, renewCustomDays);
                    }}
                    style={PORTAL_UI.select}
                  >
                    <option value="MONTHLY">Monthly (calendar month)</option>
                    <option value="ANNUAL">Yearly (calendar year)</option>
                    <option value="CUSTOM">Custom days</option>
                  </select>
                </div>
              </div>

              {renewCycle === 'CUSTOM' && (
                <div>
                  <label style={PORTAL_UI.label}>Custom Duration (days)</label>
                  <input
                    type="number"
                    min={1}
                    max={1095}
                    value={renewCustomDays}
                    onChange={(e) => {
                      setRenewCustomDays(e.target.value);
                      void loadRenewPreview(companyId, 'CUSTOM', renewPlanCode, e.target.value);
                    }}
                    style={PORTAL_UI.input}
                  />
                </div>
              )}

              <div className="sa-form-grid-2">
                <div>
                  <label style={PORTAL_UI.label}>Amount (₹) *</label>
                  <input type="number" min={1} value={renewAmount} onChange={(e) => setRenewAmount(e.target.value)} style={PORTAL_UI.input} />
                </div>
                <div>
                  <label style={PORTAL_UI.label}>Payment Date *</label>
                  <input type="date" value={renewDate} onChange={(e) => setRenewDate(e.target.value)} style={PORTAL_UI.input} />
                </div>
              </div>

              <div className="sa-form-grid-2">
                <div>
                  <label style={PORTAL_UI.label}>Payment Method</label>
                  <select value={renewMethod} onChange={(e) => setRenewMethod(e.target.value)} style={PORTAL_UI.select}>
                    <option value="BANK_TRANSFER">Bank Transfer / NEFT</option>
                    <option value="UPI">UPI</option>
                    <option value="CHEQUE">Cheque</option>
                    <option value="CARD">Card</option>
                  </select>
                </div>
                <div>
                  <label style={PORTAL_UI.label}>Payment Reference / UTR *</label>
                  <input value={renewRef} onChange={(e) => setRenewRef(e.target.value)} placeholder="e.g. UTR-RENEW-001" style={PORTAL_UI.input} />
                </div>
              </div>

              <div className="sa-form-grid-2">
                <div>
                  <label style={PORTAL_UI.label}>Proof Filename (optional)</label>
                  <input value={renewProofName} onChange={(e) => setRenewProofName(e.target.value)} placeholder="e.g. receipt.pdf" style={PORTAL_UI.input} />
                </div>
                <div>
                  <label style={PORTAL_UI.label}>Renewal Note (optional)</label>
                  <input value={renewReason} onChange={(e) => setRenewReason(e.target.value)} placeholder="Optional note" style={PORTAL_UI.input} />
                </div>
              </div>
            </div>

            <div style={PORTAL_UI.modalFooter}>
              <button type="button" className="sa-btn-secondary" onClick={() => setShowRenewModal(false)} style={PORTAL_UI.btnSecondary}>
                Cancel
              </button>
              <button
                type="button"
                className="sa-btn-primary"
                disabled={busy || renewPreviewLoading}
                onClick={handleRenewSubmit}
                style={PORTAL_UI.btnPrimary}
              >
                <Check size={15} /> {busy ? 'Renewing…' : 'Confirm Renewal'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation + Reason Modal for Suspend / Reactivate / Archive / Restore / Extend Trial / Change Plan / Limit / Verify Payment */}
      {modal && (
        <div style={PORTAL_UI.modalOverlay}>
          <div style={{ width: '100%', maxWidth: 480, background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)', overflow: 'hidden' }}>
            <div style={PORTAL_UI.modalHeader}>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1E293B' }}>
                {modal.type === 'SUSPEND' && `Suspend ${company.companyName}`}
                {modal.type === 'REACTIVATE' && `Reactivate ${company.companyName}`}
                {modal.type === 'ARCHIVE' && `Archive ${company.companyName}`}
                {modal.type === 'RESTORE' && `Restore ${company.companyName}`}
                {modal.type === 'EXTEND_TRIAL' && `Extend Trial for ${company.companyName}`}
                {modal.type === 'CHANGE_PLAN' && `Change Plan for ${company.companyName}`}
                {modal.type === 'LIMIT_OVERRIDE' && `Update Employee Limit`}
                {modal.type === 'VERIFY_PAYMENT' && (modal.action === 'VERIFY' ? 'Verify & Approve Payment' : 'Reject Payment')}
              </h3>
              <button type="button" onClick={() => setModal(null)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', padding: 4 }} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div style={PORTAL_UI.modalBody}>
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
                  <label style={PORTAL_UI.label}>Extra Trial Days</label>
                  <input type="number" min={1} max={180} value={extraTrialDays} onChange={(e) => setExtraTrialDays(e.target.value)} style={PORTAL_UI.input} />
                </div>
              )}
              {modal.type === 'CHANGE_PLAN' && (
                <div className="sa-form-grid-2">
                  <div>
                    <label style={PORTAL_UI.label}>New Plan</label>
                    <select value={targetPlanCode} onChange={(e) => setTargetPlanCode(e.target.value)} style={PORTAL_UI.select}>
                      {plans.filter((p) => p.code !== 'GRANDFATHERED_VRM' && p.isActive).map((p) => (
                        <option key={p.code} value={p.code}>{p.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label style={PORTAL_UI.label}>Billing Period</label>
                    <select value={targetBillingCycle} onChange={(e) => setTargetBillingCycle(e.target.value as any)} style={PORTAL_UI.select}>
                      <option value="MONTHLY">Monthly</option>
                      <option value="ANNUAL">Yearly</option>
                      <option value="CUSTOM">Custom</option>
                    </select>
                  </div>
                </div>
              )}
              {modal.type === 'LIMIT_OVERRIDE' && (
                <div>
                  <label style={PORTAL_UI.label}>Max Active Employees (blank to use plan default)</label>
                  <input type="number" min={1} value={overrideLimit} onChange={(e) => setOverrideLimit(e.target.value)} style={PORTAL_UI.input} />
                </div>
              )}
              {modal.type === 'VERIFY_PAYMENT' && (
                <div style={{ padding: 12, borderRadius: 10, background: '#F8FAFC', fontSize: 13 }}>
                  <strong>{modal.payment.payment_reference}</strong> · {formatCurrencyINR(modal.payment.amount, modal.payment.currency)}
                </div>
              )}

              <div>
                <label style={PORTAL_UI.label}>
                  {modal.type === 'VERIFY_PAYMENT' && modal.action === 'VERIFY' ? 'Note (optional)' : 'Reason (required for Activity Log) *'}
                </label>
                <textarea
                  rows={3}
                  value={modalReason}
                  onChange={(e) => setModalReason(e.target.value)}
                  placeholder="Explain why this change is being made…"
                  style={PORTAL_UI.textarea}
                />
              </div>
            </div>
            <div style={PORTAL_UI.modalFooter}>
              <button type="button" className="sa-btn-secondary" onClick={() => setModal(null)} style={PORTAL_UI.btnSecondary}>
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirmAction}
                style={{
                  ...PORTAL_UI.btnPrimary,
                  background:
                    modal.type === 'SUSPEND' || (modal.type === 'VERIFY_PAYMENT' && modal.action === 'REJECT')
                      ? '#DC2626'
                      : '#0E7490',
                }}
              >
                <Check size={15} /> {busy ? 'Applying…' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
