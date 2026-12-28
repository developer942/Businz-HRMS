import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Building2,
  ChevronDown,
  Cpu,
  CreditCard,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Scale,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  saasService,
  type PlatformOverviewData,
  type SaasCompanySummary,
  type SaasPlanRecord,
} from '../../services/saasService';
import { authService } from '../../services/authService';
import { OverviewView } from './OverviewView';
import { CompaniesView } from './CompaniesView';
import { AddCompanyWizard } from './AddCompanyWizard';
import { CompanyDetailPage } from './CompanyDetailPage';
import { PlansView } from './PlansView';
import { PaymentsView, type PaymentTabKey } from './PaymentsView';
import { ActivityLogView } from './ActivityLogView';
import { SettingsView, type SettingsTab } from './SettingsView';
import { StatutorySettingsView } from './StatutorySettingsView';
import { BiometricMachinesView } from './BiometricMachinesView';
import { PORTAL_UI } from './portalHelpers';

interface SuperAdminPortalProps {
  onLogout: () => void;
}

type NavKey = 'overview' | 'companies' | 'plans' | 'payments' | 'biometric_machines' | 'statutory' | 'activity' | 'settings';

export const SuperAdminPortal: React.FC<SuperAdminPortalProps> = ({ onLogout }) => {
  const cachedUser = authService.getCachedSessionUser(true);
  const [nav, setNav] = useState<NavKey>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [coreError, setCoreError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Core data
  const [overview, setOverview] = useState<PlatformOverviewData | null>(null);
  const [companies, setCompanies] = useState<SaasCompanySummary[]>([]);
  const [plans, setPlans] = useState<SaasPlanRecord[]>([]);
  const [moduleCatalog, setModuleCatalog] = useState<any[]>([]);
  const [companyStatusPreset, setCompanyStatusPreset] = useState<string>('ALL');
  const [paymentsTabPreset, setPaymentsTabPreset] = useState<PaymentTabKey>('TO_VERIFY');
  const [settingsTabPreset, setSettingsTabPreset] = useState<SettingsTab>('jobs');
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);

  // Separate full page: Company Details
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null);
  const [companyDetail, setCompanyDetail] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Quick Action Modals
  const [showAddWizard, setShowAddWizard] = useState(false);
  const [showStartTrialModal, setShowStartTrialModal] = useState(false);
  const [trialCompanyId, setTrialCompanyId] = useState('');
  const [trialPlanCode, setTrialPlanCode] = useState('STANDARD');
  const [trialDaysInput, setTrialDaysInput] = useState('7');
  const [trialReason, setTrialReason] = useState('');

  const [showRecordPayModal, setShowRecordPayModal] = useState(false);
  const [payCompanyId, setPayCompanyId] = useState('');
  const [payPlanCode, setPayPlanCode] = useState('STANDARD');
  const [payPeriod, setPayPeriod] = useState<'MONTHLY' | 'ANNUAL' | 'CUSTOM'>('MONTHLY');
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [payMethod, setPayMethod] = useState('BANK_TRANSFER');
  const [payRef, setPayRef] = useState('');
  const [payProofName, setPayProofName] = useState('');
  const [payVerifyNow, setPayVerifyNow] = useState(false);
  const [payReason, setPayReason] = useState('');

  const [suspendTarget, setSuspendTarget] = useState<{ company: SaasCompanySummary; action: 'SUSPEND' | 'REACTIVATE' } | null>(null);
  const [suspendReason, setSuspendReason] = useState('');
  const [archiveTarget, setArchiveTarget] = useState<{ company: SaasCompanySummary; action: 'ARCHIVE' | 'RESTORE' } | null>(null);
  const [archiveReason, setArchiveReason] = useState('');
  const [modalBusy, setModalBusy] = useState(false);

  // Super Admin Inactivity Session Timeout (Phase 4)
  const [timeoutMinutes, setTimeoutMinutes] = useState<number>(cachedUser?.sessionTimeoutMinutes || 30);
  const lastActivityRef = useRef<number>(Date.now());

  const notify = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    setTimeout(() => {
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 5000);
  }, []);

  const loadCoreData = useCallback(async () => {
    setLoading(true);
    setCoreError(null);
    try {
      const [ov, comps, pl, mods, sec] = await Promise.all([
        saasService.getOverview(),
        saasService.listCompanies(),
        saasService.listPlans(true),
        saasService.getModuleCatalog(),
        saasService.getSecuritySettings().catch(() => null),
      ]);
      setOverview(ov);
      setCompanies(comps || []);
      setPlans(pl || []);
      setModuleCatalog(mods || []);
      if (sec?.sessionTimeoutMinutes) {
        setTimeoutMinutes(sec.sessionTimeoutMinutes);
      }
    } catch (err: any) {
      const msg = err?.message || 'Cannot connect to the database. Please try again.';
      setCoreError(msg);
      notify('error', msg);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  const loadCompanyDetail = useCallback(
    async (companyId: string) => {
      setDetailLoading(true);
      setDetailError(null);
      try {
        const d = await saasService.getCompanyDetail(companyId);
        setCompanyDetail(d);
      } catch (err: any) {
        const msg = err?.message || 'Cannot connect to the database. Please try again.';
        setDetailError(msg);
        notify('error', msg);
      } finally {
        setDetailLoading(false);
      }
    },
    [notify]
  );

  useEffect(() => {
    void loadCoreData();
  }, [loadCoreData]);

  // Close top-right profile menu on outside click or Escape
  useEffect(() => {
    if (!profileMenuOpen) return;
    const handleClickOutside = (ev: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(ev.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setProfileMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [profileMenuOpen]);

  // Enforce Super Admin idle session timeout automatically
  useEffect(() => {
    const touch = () => {
      lastActivityRef.current = Date.now();
    };
    const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart'];
    events.forEach((ev) => window.addEventListener(ev, touch, { passive: true }));
    const timer = window.setInterval(() => {
      const idleMs = Date.now() - lastActivityRef.current;
      if (idleMs >= Math.max(5, timeoutMinutes) * 60 * 1000) {
        onLogout();
      }
    }, 30_000);
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, touch));
      window.clearInterval(timer);
    };
  }, [timeoutMinutes, onLogout]);

  const openCompanyPage = (companyId: string) => {
    setNav('companies');
    setSelectedCompanyId(companyId);
    setCompanyDetail(null);
    setMobileMenuOpen(false);
    void loadCompanyDetail(companyId);
  };

  const navigateTo = (nextNav: NavKey) => {
    setNav(nextNav);
    setSelectedCompanyId(null);
    setMobileMenuOpen(false);
  };

  const openRecordPaymentModal = (preselectedCompanyId?: string) => {
    const eligible = companies.filter((c) => !c.isGrandfathered);
    setPayCompanyId(preselectedCompanyId || eligible[0]?.id || '');
    setPayPlanCode('STANDARD');
    setPayPeriod('MONTHLY');
    setPayAmount('');
    setPayMethod('BANK_TRANSFER');
    setPayRef('');
    setPayProofName('');
    setPayVerifyNow(false);
    setPayReason('');
    setShowRecordPayModal(true);
  };

  const openStartTrialModal = () => {
    const eligible = companies.filter((c) => !c.isGrandfathered);
    setTrialCompanyId(eligible[0]?.id || '');
    setTrialPlanCode('STANDARD');
    setTrialDaysInput('7');
    setTrialReason('');
    setShowStartTrialModal(true);
  };

  const handleStartTrialSubmit = async () => {
    if (!trialCompanyId) {
      notify('error', 'Select a company first.');
      return;
    }
    setModalBusy(true);
    try {
      await saasService.startTrial(trialCompanyId, {
        planCode: trialPlanCode,
        trialDays: Number(trialDaysInput || 7),
        allowRepeatTrialOverride: true,
        reason: trialReason.trim() || 'Started trial from Super Admin Portal',
      });
      setShowStartTrialModal(false);
      notify('success', `Started ${trialDaysInput}-day free trial.`);
      await loadCoreData();
    } catch (err: any) {
      notify('error', err?.message || 'Could not start trial.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleRecordPaymentSubmit = async () => {
    if (!payCompanyId || !payRef.trim() || Number(payAmount) <= 0) {
      notify('error', 'Please fill company, positive amount, and payment reference.');
      return;
    }
    setModalBusy(true);
    try {
      await saasService.recordPayment({
        companyId: payCompanyId,
        planCode: payPlanCode,
        billingPeriod: payPeriod,
        amount: Number(payAmount),
        paymentDate: payDate,
        paymentMethod: payMethod,
        paymentReference: payRef.trim(),
        proofFilename: payProofName.trim() || undefined,
        verifyImmediately: payVerifyNow,
        reason: payReason.trim() || undefined,
      });
      setShowRecordPayModal(false);
      notify('success', payVerifyNow ? 'Payment recorded and approved.' : 'Payment recorded for verification.');
      await loadCoreData();
      if (selectedCompanyId === payCompanyId) {
        await loadCompanyDetail(payCompanyId);
      }
    } catch (err: any) {
      notify('error', err?.message || 'Could not record payment.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleSuspendConfirm = async () => {
    if (!suspendTarget) return;
    if (suspendReason.trim().length < 3) {
      notify('error', 'Please provide a reason (at least 3 characters).');
      return;
    }
    setModalBusy(true);
    try {
      if (suspendTarget.action === 'SUSPEND') {
        await saasService.suspendCompany(suspendTarget.company.id, suspendReason.trim());
        notify('success', `${suspendTarget.company.name} suspended. Login is blocked and all data is preserved.`);
      } else {
        await saasService.reactivateCompany(suspendTarget.company.id, suspendReason.trim());
        notify('success', `${suspendTarget.company.name} reactivated.`);
      }
      setSuspendTarget(null);
      setSuspendReason('');
      await loadCoreData();
    } catch (err: any) {
      notify('error', err?.message || 'Could not update company status.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleArchiveConfirm = async () => {
    if (!archiveTarget) return;
    if (archiveReason.trim().length < 3) {
      notify('error', 'Please provide a reason (at least 3 characters).');
      return;
    }
    setModalBusy(true);
    try {
      if (archiveTarget.action === 'ARCHIVE') {
        await saasService.archiveCompany(archiveTarget.company.id, archiveReason.trim());
        notify('success', `${archiveTarget.company.name} archived. All data is safely preserved and can be restored anytime.`);
      } else {
        await saasService.restoreCompany(archiveTarget.company.id, archiveReason.trim());
        notify('success', `${archiveTarget.company.name} restored from archive.`);
      }
      setArchiveTarget(null);
      setArchiveReason('');
      await loadCoreData();
    } catch (err: any) {
      notify('error', err?.message || 'Could not update archive status.');
    } finally {
      setModalBusy(false);
    }
  };

  const navItems: Array<{ key: NavKey; label: string; icon: React.ReactNode; badge?: number }> = [
    { key: 'overview', label: 'Overview', icon: <LayoutDashboard size={18} /> },
    { key: 'companies', label: 'Companies', icon: <Building2 size={18} />, badge: companies.length || undefined },
    { key: 'plans', label: 'Plans', icon: <Layers size={18} /> },
    {
      key: 'payments',
      label: 'Payments',
      icon: <CreditCard size={18} />,
      badge: overview?.kpis?.paymentsToVerify || undefined,
    },
    { key: 'biometric_machines', label: 'Biometric Machines', icon: <Cpu size={18} /> },
    { key: 'statutory', label: 'Statutory Settings', icon: <Scale size={18} /> },
    { key: 'activity', label: 'Activity Log', icon: <Activity size={18} /> },
    { key: 'settings', label: 'Settings', icon: <Settings size={18} /> },
  ];

  const nonLegacyCompanies = companies.filter((c) => !c.isGrandfathered);
  const adminEmail = cachedUser?.email || 'platform.admin@businz.local';
  const adminInitials = adminEmail.slice(0, 2).toUpperCase();

  return (
    <div
      className="businz-sa-root"
      style={{
        minHeight: '100vh',
        background: '#F7F9FC',
        fontFamily: "'DM Sans', 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
        color: '#1E293B',
      }}
    >
      <style>{`
        .businz-sa-root {
          overflow-x: clip;
          max-width: 100%;
        }
        .businz-sa-sidebar {
          position: fixed;
          top: var(--local-banner-height, 0px);
          left: 0;
          bottom: 0;
          width: 264px;
          background: #FFFFFF;
          border-right: 1px solid #E7ECF3;
          display: flex;
          flex-direction: column;
          z-index: 40;
          height: calc(100vh - var(--local-banner-height, 0px));
          overflow-y: auto;
        }
        .businz-sa-main {
          margin-left: 264px;
          min-height: 100vh;
          min-width: 0;
          display: flex;
          flex-direction: column;
        }
        .businz-sa-main-inner {
          padding: 24px;
          max-width: 1440px;
          width: 100%;
          margin: 0 auto;
          box-sizing: border-box;
        }
        .businz-sa-mobile-btn {
          display: none;
        }
        .sa-topbar-mobile-brand {
          display: none;
          align-items: center;
          gap: 8px;
        }
        .sa-page-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          flex-wrap: nowrap;
        }
        .sa-page-header-left {
          min-width: 0;
          flex: 1 1 auto;
        }
        .sa-page-actions {
          display: flex;
          align-items: center;
          gap: 10px;
          flex-shrink: 0;
          flex-wrap: nowrap;
          max-width: 100%;
          min-width: 0;
        }
        .sa-filter-select {
          width: auto;
        }
        .sa-kpi-grid {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 16px;
          align-items: stretch;
        }
        .sa-two-col {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 24px;
          align-items: stretch;
        }
        .sa-three-col {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 16px;
          align-items: stretch;
        }
        .sa-plans-grid {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 16px;
          align-items: stretch;
        }
        .sa-form-grid-2 {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 16px;
        }
        .sa-form-grid-3 {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 16px;
        }
        .sa-btn-primary:hover:not(:disabled) {
          background: #0891B2 !important;
        }
        .sa-btn-secondary:hover:not(:disabled) {
          background: #F8FAFC !important;
          border-color: #CBD5E1 !important;
        }
        .sa-menu-item:hover:not(:disabled) {
          background: #F1F5F9 !important;
        }
        .sa-menu-item-danger:hover:not(:disabled) {
          background: #FEF2F2 !important;
        }
        @media (max-width: 1220px) {
          .sa-plans-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
        }
        @media (max-width: 1120px) {
          .sa-kpi-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
          .sa-page-header {
            flex-wrap: wrap;
          }
          .sa-page-actions {
            flex-wrap: wrap;
            flex-shrink: 1;
            width: 100%;
          }
        }
        @media (max-width: 1023px) {
          .businz-sa-sidebar {
            transform: translateX(-100%);
            transition: transform 0.2s ease;
            box-shadow: 0 20px 40px rgba(15, 23, 42, 0.18);
          }
          .businz-sa-sidebar.open {
            transform: translateX(0);
          }
          .businz-sa-main {
            margin-left: 0;
          }
          .businz-sa-mobile-btn {
            display: inline-flex;
          }
          .sa-topbar-mobile-brand {
            display: inline-flex;
          }
          .sa-two-col {
            grid-template-columns: 1fr;
          }
          .sa-three-col {
            grid-template-columns: 1fr;
          }
        }
        @media (max-width: 640px) {
          .businz-sa-main-inner {
            padding: 16px;
          }
          .sa-kpi-grid,
          .sa-plans-grid,
          .sa-form-grid-2,
          .sa-form-grid-3 {
            grid-template-columns: 1fr;
          }
          .sa-filter-select {
            width: 100% !important;
            min-width: 0 !important;
          }
          .sa-profile-email-trigger {
            display: none !important;
          }
        }
      `}</style>

      {/* Mobile Drawer Backdrop */}
      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.35)',
            zIndex: 35,
          }}
        />
      )}

      {/* Fixed Full-Height Sidebar */}
      <aside className={`businz-sa-sidebar ${mobileMenuOpen ? 'open' : ''}`} aria-label="Super Admin navigation">
        {/* Brand Header — exact 72px height aligned with Top Bar */}
        <div
          data-testid="sa-sidebar-brand"
          style={{
            height: PORTAL_UI.headerHeight,
            minHeight: PORTAL_UI.headerHeight,
            padding: '0 20px',
            borderBottom: '1px solid #E7ECF3',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            boxSizing: 'border-box',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <img
              src="/logo.png"
              alt="BUSINZ Logo"
              style={{ width: 34, height: 34, borderRadius: 9, objectFit: 'contain' }}
            />
            <div>
              <div style={{ fontSize: 16, fontWeight: 800, letterSpacing: -0.2, color: '#1E293B', lineHeight: 1.15 }}>
                BUSINZ <span style={{ color: '#0E7490' }}>HRMS</span>
              </div>
              <div style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>Super Admin</div>
            </div>
          </div>
          <button
            type="button"
            className="businz-sa-mobile-btn"
            onClick={() => setMobileMenuOpen(false)}
            style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', padding: 4 }}
            aria-label="Close menu"
          >
            <X size={20} />
          </button>
        </div>

        {/* Menu Items (Exact 6 items) */}
        <nav style={{ padding: '16px 12px', display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
          {navItems.map((item) => {
            const active = nav === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => navigateTo(item.key)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  width: '100%',
                  height: 42,
                  padding: '0 14px',
                  borderRadius: 12,
                  border: 'none',
                  background: active ? '#0E7490' : 'transparent',
                  color: active ? '#FFFFFF' : '#334155',
                  fontSize: 14,
                  fontWeight: active ? 700 : 600,
                  cursor: 'pointer',
                  textAlign: 'left',
                  transition: 'background 0.15s ease',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                  {item.icon}
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span
                    style={{
                      padding: '1px 8px',
                      borderRadius: 9999,
                      fontSize: 11,
                      fontWeight: 700,
                      background: active ? 'rgba(255,255,255,0.22)' : item.key === 'payments' ? '#FEF3C7' : '#F1F5F9',
                      color: active ? '#FFFFFF' : item.key === 'payments' ? '#B45309' : '#475569',
                    }}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Main Content Area */}
      <div className="businz-sa-main">
        {/* Clean Top Bar — exact 72px height aligned with Sidebar Logo Area */}
        <header
          data-testid="sa-topbar"
          style={{
            height: PORTAL_UI.headerHeight,
            minHeight: PORTAL_UI.headerHeight,
            background: '#FFFFFF',
            borderBottom: '1px solid #E7ECF3',
            padding: '0 24px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            position: 'sticky',
            top: 'var(--local-banner-height, 0px)',
            zIndex: 20,
            boxSizing: 'border-box',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <button
              type="button"
              className="businz-sa-mobile-btn"
              onClick={() => setMobileMenuOpen(true)}
              style={{
                alignItems: 'center',
                justifyContent: 'center',
                width: 40,
                height: 40,
                borderRadius: 10,
                border: '1px solid #E2E8F0',
                background: '#FFFFFF',
                color: '#1E293B',
                cursor: 'pointer',
                flexShrink: 0,
              }}
              aria-label="Open navigation menu"
            >
              <Menu size={18} />
            </button>
            <div className="sa-topbar-mobile-brand">
              <img src="/logo.png" alt="BUSINZ" style={{ width: 28, height: 28, borderRadius: 7, objectFit: 'contain' }} />
              <span style={{ fontSize: 15, fontWeight: 800, color: '#1E293B' }}>
                BUSINZ <span style={{ color: '#0E7490' }}>HRMS</span>
              </span>
            </div>
          </div>

          {/* Single Top-Right Profile Menu (email, role, Security & 2FA, Sign Out) */}
          <div ref={profileMenuRef} style={{ position: 'relative', flexShrink: 0 }}>
            <button
              type="button"
              data-testid="sa-profile-menu-btn"
              aria-haspopup="menu"
              aria-expanded={profileMenuOpen}
              onClick={() => setProfileMenuOpen((open) => !open)}
              className="sa-btn-secondary"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 10,
                height: 40,
                padding: '0 12px 0 6px',
                borderRadius: 12,
                border: profileMenuOpen ? '1px solid #0E7490' : '1px solid #E2E8F0',
                background: '#FFFFFF',
                color: '#1E293B',
                cursor: 'pointer',
                maxWidth: '100%',
              }}
            >
              <span
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 9999,
                  background: '#0E7490',
                  color: '#FFFFFF',
                  fontSize: 11.5,
                  fontWeight: 700,
                  display: 'grid',
                  placeItems: 'center',
                  flexShrink: 0,
                }}
              >
                {adminInitials}
              </span>
              <span
                className="sa-profile-email-trigger"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  lineHeight: 1.2,
                  maxWidth: 190,
                  overflow: 'hidden',
                }}
              >
                <span
                  title={adminEmail}
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    color: '#1E293B',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    maxWidth: '100%',
                  }}
                >
                  {adminEmail}
                </span>
                <span style={{ fontSize: 11, fontWeight: 600, color: '#0E7490' }}>Platform Super Admin</span>
              </span>
              <ChevronDown
                size={15}
                color="#64748B"
                style={{
                  flexShrink: 0,
                  transform: profileMenuOpen ? 'rotate(180deg)' : 'none',
                  transition: 'transform 0.15s ease',
                }}
              />
            </button>

            {profileMenuOpen && (
              <div
                data-testid="sa-profile-menu"
                role="menu"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 8px)',
                  right: 0,
                  width: 268,
                  background: '#FFFFFF',
                  border: '1px solid #E7ECF3',
                  borderRadius: 14,
                  boxShadow: '0 20px 25px -5px rgba(15, 23, 42, 0.10), 0 8px 10px -6px rgba(15, 23, 42, 0.04)',
                  overflow: 'hidden',
                  zIndex: 60,
                }}
              >
                <div style={{ padding: '14px 16px', background: '#FAFBFD', borderBottom: '1px solid #E7ECF3' }}>
                  <div
                    title={adminEmail}
                    style={{
                      fontSize: 13.5,
                      fontWeight: 700,
                      color: '#1E293B',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {adminEmail}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 6 }}>
                    <span
                      style={{
                        display: 'inline-block',
                        padding: '2px 8px',
                        borderRadius: 9999,
                        background: '#ECFEFF',
                        color: '#0E7490',
                        fontSize: 11,
                        fontWeight: 700,
                      }}
                    >
                      Platform Super Admin
                    </span>
                    <span style={{ fontSize: 11, color: '#64748B' }}>Timeout {timeoutMinutes}m</span>
                  </div>
                </div>

                <div style={{ padding: 6, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="sa-profile-security-btn"
                    className="sa-menu-item"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      setSettingsTabPreset('security');
                      setSelectedCompanyId(null);
                      setNav('settings');
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: 10,
                      border: 'none',
                      background: 'transparent',
                      color: '#1E293B',
                      fontSize: 13.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <ShieldCheck size={16} color="#0E7490" />
                    Security & 2FA
                  </button>

                  <div style={{ height: 1, background: '#F1F5F9', margin: '4px 6px' }} />

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="sa-profile-signout-btn"
                    className="sa-menu-item-danger"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      onLogout();
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: 10,
                      border: 'none',
                      background: 'transparent',
                      color: '#B91C1C',
                      fontSize: 13.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <LogOut size={16} />
                    Sign Out
                  </button>
                </div>
              </div>
            )}
          </div>
        </header>

        {/* Notice Toast (avoid duplicating the active DB error banner/card) */}
        {notice && !(coreError && notice.type === 'error' && notice.text === coreError) && (
          <div style={{ padding: '12px 24px 0' }}>
            <div
              style={{
                padding: '11px 16px',
                borderRadius: 12,
                fontSize: 13,
                fontWeight: 600,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                background: notice.type === 'success' ? '#DCFCE7' : '#FEE2E2',
                color: notice.type === 'success' ? '#15803D' : '#B91C1C',
                border: notice.type === 'success' ? '1px solid #BBF7D0' : '1px solid #FECACA',
              }}
            >
              <span>{notice.text}</span>
              <button type="button" onClick={() => setNotice(null)} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer' }}>
                <X size={15} />
              </button>
            </div>
          </div>
        )}

        {/* Connection / Database Error Banner with Retry only when cached data is on screen (unloaded views show PortalStateCard error directly) */}
        {coreError && ((nav === 'overview' && Boolean(overview)) || (nav === 'companies' && companies.length > 0) || (nav === 'plans' && plans.length > 0)) && (
          <div style={{ padding: '12px 24px 0' }}>
            <div
              role="alert"
              style={{
                padding: '12px 16px',
                borderRadius: 12,
                fontSize: 13,
                fontWeight: 600,
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                background: '#FEF2F2',
                color: '#B91C1C',
                border: '1px solid #FECACA',
              }}
            >
              <span>{coreError}</span>
              <button
                type="button"
                onClick={() => void loadCoreData()}
                style={{
                  padding: '6px 14px',
                  borderRadius: 9,
                  border: 'none',
                  background: '#0E7490',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Retry
              </button>
            </div>
          </div>
        )}

        {/* Active Page Body */}
        <main className="businz-sa-main-inner">
          {selectedCompanyId ? (
            <CompanyDetailPage
              detail={companyDetail}
              plans={plans}
              loading={detailLoading}
              error={detailError}
              onRetry={() => void loadCompanyDetail(selectedCompanyId)}
              onBack={() => {
                setSelectedCompanyId(null);
                void loadCoreData();
              }}
              onRefresh={async () => {
                await Promise.all([loadCompanyDetail(selectedCompanyId), loadCoreData()]);
              }}
              onNotify={notify}
              onOpenRecordPayment={(cid) => openRecordPaymentModal(cid)}
            />
          ) : nav === 'overview' ? (
            <OverviewView
              data={overview}
              loading={loading}
              error={coreError}
              onRetry={() => void loadCoreData()}
              onFilterCompanies={(status) => {
                setCompanyStatusPreset(status);
                setNav('companies');
              }}
              onOpenPaymentsTab={(tabKey) => {
                setPaymentsTabPreset(tabKey);
                setNav('payments');
              }}
              onOpenCompany={openCompanyPage}
              onOpenAddCompany={() => setShowAddWizard(true)}
              onOpenStartTrial={openStartTrialModal}
              onOpenRecordPayment={() => openRecordPaymentModal()}
              onOpenActivityLog={() => setNav('activity')}
            />
          ) : nav === 'companies' ? (
            <CompaniesView
              companies={companies}
              loading={loading}
              error={coreError}
              onRetry={() => void loadCoreData()}
              initialStatusFilter={companyStatusPreset}
              onOpenCompany={openCompanyPage}
              onOpenAddCompany={() => setShowAddWizard(true)}
              onRequestSuspendOrReactivate={(company, action) => {
                setSuspendTarget({ company, action });
                setSuspendReason('');
              }}
              onRequestArchiveOrRestore={(company, action) => {
                setArchiveTarget({ company, action });
                setArchiveReason('');
              }}
            />
          ) : nav === 'plans' ? (
            <PlansView
              plans={plans}
              moduleCatalog={moduleCatalog}
              loading={loading}
              error={coreError}
              onRetry={() => void loadCoreData()}
              onUpdated={() => void loadCoreData()}
              onNotify={notify}
            />
          ) : nav === 'payments' ? (
            <PaymentsView
              initialTab={paymentsTabPreset}
              onOpenRecordPayment={(cid) => openRecordPaymentModal(cid)}
              onChanged={() => void loadCoreData()}
              onNotify={notify}
            />
          ) : nav === 'biometric_machines' ? (
            <BiometricMachinesView
              onNotify={notify}
              onOpenCompany={openCompanyPage}
            />
          ) : nav === 'statutory' ? (
            <StatutorySettingsView onNotify={notify} />
          ) : nav === 'activity' ? (
            <ActivityLogView
              companies={companies.map((c) => ({ id: c.id, name: c.name }))}
              onNotify={notify}
            />
          ) : (
            <SettingsView
              initialSubTab={settingsTabPreset}
              onNotify={notify}
              onSessionTimeoutUpdated={(mins) => setTimeoutMinutes(mins)}
            />
          )}
        </main>
      </div>

      {/* Add Company 6-Step Wizard */}
      {showAddWizard && (
        <AddCompanyWizard
          plans={plans}
          plansLoading={loading}
          plansError={coreError}
          onRetryPlans={() => void loadCoreData()}
          moduleCatalog={moduleCatalog}
          onClose={() => setShowAddWizard(false)}
          onCreated={(newCompanyId) => {
            setShowAddWizard(false);
            void loadCoreData();
            if (newCompanyId) openCompanyPage(newCompanyId);
          }}
        />
      )}

      {/* Quick Action Modal: Start Trial */}
      {showStartTrialModal && (
        <div style={PORTAL_UI.modalOverlay}>
          <div style={{ width: '100%', maxWidth: 500, background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)', overflow: 'hidden' }}>
            <div style={PORTAL_UI.modalHeader}>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1E293B' }}>Start Free Trial</h3>
              <button type="button" onClick={() => setShowStartTrialModal(false)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', padding: 4 }} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div style={PORTAL_UI.modalBody}>
              <div>
                <label style={PORTAL_UI.label}>Company</label>
                <select value={trialCompanyId} onChange={(e) => setTrialCompanyId(e.target.value)} style={PORTAL_UI.select}>
                  {nonLegacyCompanies.map((c) => (
                    <option key={c.id} value={c.id}>{c.name} ({c.companyCode})</option>
                  ))}
                </select>
              </div>
              <div className="sa-form-grid-2">
                <div>
                  <label style={PORTAL_UI.label}>Trial Plan</label>
                  <select value={trialPlanCode} onChange={(e) => setTrialPlanCode(e.target.value)} style={PORTAL_UI.select}>
                    {plans.filter((p) => p.code !== 'GRANDFATHERED_VRM' && p.isActive).map((p) => (
                      <option key={p.code} value={p.code}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={PORTAL_UI.label}>Trial Days</label>
                  <input type="number" min={1} max={365} value={trialDaysInput} onChange={(e) => setTrialDaysInput(e.target.value)} style={PORTAL_UI.input} />
                </div>
              </div>
              <div>
                <label style={PORTAL_UI.label}>Reason</label>
                <input value={trialReason} onChange={(e) => setTrialReason(e.target.value)} placeholder="e.g. Evaluation trial approved" style={PORTAL_UI.input} />
              </div>
            </div>
            <div style={PORTAL_UI.modalFooter}>
              <button type="button" className="sa-btn-secondary" onClick={() => setShowStartTrialModal(false)} style={PORTAL_UI.btnSecondary}>Cancel</button>
              <button type="button" className="sa-btn-primary" disabled={modalBusy} onClick={handleStartTrialSubmit} style={PORTAL_UI.btnPrimary}>
                {modalBusy ? 'Starting…' : 'Start Trial'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Action Modal: Record Payment */}
      {showRecordPayModal && (
        <div style={PORTAL_UI.modalOverlay}>
          <div style={{ width: '100%', maxWidth: 560, maxHeight: '90vh', overflow: 'hidden', display: 'flex', flexDirection: 'column', background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)' }}>
            <div style={PORTAL_UI.modalHeader}>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1E293B' }}>Record Subscription Payment</h3>
              <button type="button" onClick={() => setShowRecordPayModal(false)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', padding: 4 }} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div style={{ ...PORTAL_UI.modalBody, overflowY: 'auto' }}>
              <div>
                <label style={PORTAL_UI.label}>Company *</label>
                <select value={payCompanyId} onChange={(e) => setPayCompanyId(e.target.value)} style={PORTAL_UI.select}>
                  {nonLegacyCompanies.map((c) => (
                    <option key={c.id} value={c.id}>{c.name} ({c.companyCode})</option>
                  ))}
                </select>
              </div>
              <div className="sa-form-grid-2">
                <div>
                  <label style={PORTAL_UI.label}>Plan</label>
                  <select value={payPlanCode} onChange={(e) => setPayPlanCode(e.target.value)} style={PORTAL_UI.select}>
                    {plans.filter((p) => p.code !== 'GRANDFATHERED_VRM' && p.isActive).map((p) => (
                      <option key={p.code} value={p.code}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={PORTAL_UI.label}>Billing Period</label>
                  <select value={payPeriod} onChange={(e) => setPayPeriod(e.target.value as any)} style={PORTAL_UI.select}>
                    <option value="MONTHLY">Monthly</option>
                    <option value="ANNUAL">Yearly</option>
                    <option value="CUSTOM">Custom</option>
                  </select>
                </div>
              </div>
              <div className="sa-form-grid-2">
                <div>
                  <label style={PORTAL_UI.label}>Amount (₹) *</label>
                  <input type="number" min={1} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} placeholder="e.g. 14999" style={PORTAL_UI.input} />
                </div>
                <div>
                  <label style={PORTAL_UI.label}>Payment Date</label>
                  <input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} style={PORTAL_UI.input} />
                </div>
              </div>
              <div className="sa-form-grid-2">
                <div>
                  <label style={PORTAL_UI.label}>Payment Method</label>
                  <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)} style={PORTAL_UI.select}>
                    <option value="BANK_TRANSFER">Bank Transfer / NEFT</option>
                    <option value="UPI">UPI</option>
                    <option value="CHEQUE">Cheque</option>
                    <option value="CARD">Card</option>
                  </select>
                </div>
                <div>
                  <label style={PORTAL_UI.label}>UTR / Reference *</label>
                  <input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="e.g. UTR20261215001" style={PORTAL_UI.input} />
                </div>
              </div>
              <div className="sa-form-grid-2">
                <div>
                  <label style={PORTAL_UI.label}>Proof Note / Receipt Name</label>
                  <input value={payProofName} onChange={(e) => setPayProofName(e.target.value)} placeholder="e.g. bank-slip.pdf" style={PORTAL_UI.input} />
                </div>
                <div>
                  <label style={PORTAL_UI.label}>Notes</label>
                  <input value={payReason} onChange={(e) => setPayReason(e.target.value)} placeholder="Optional audit note" style={PORTAL_UI.input} />
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5, color: '#334155', cursor: 'pointer' }}>
                <input type="checkbox" checked={payVerifyNow} onChange={(e) => setPayVerifyNow(e.target.checked)} style={{ accentColor: '#0E7490' }} />
                <span>Approve immediately and activate/renew company</span>
              </label>
            </div>
            <div style={PORTAL_UI.modalFooter}>
              <button type="button" className="sa-btn-secondary" onClick={() => setShowRecordPayModal(false)} style={PORTAL_UI.btnSecondary}>Cancel</button>
              <button type="button" className="sa-btn-primary" disabled={modalBusy} onClick={handleRecordPaymentSubmit} style={PORTAL_UI.btnPrimary}>
                {modalBusy ? 'Saving…' : 'Save Payment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Suspend / Reactivate Confirmation Modal (from Companies list) */}
      {suspendTarget && (
        <div style={PORTAL_UI.modalOverlay}>
          <div style={{ width: '100%', maxWidth: 480, background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)', overflow: 'hidden' }}>
            <div style={PORTAL_UI.modalHeader}>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1E293B' }}>
                {suspendTarget.action === 'SUSPEND' ? `Suspend ${suspendTarget.company.name}` : `Reactivate ${suspendTarget.company.name}`}
              </h3>
              <button type="button" onClick={() => setSuspendTarget(null)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', padding: 4 }} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div style={PORTAL_UI.modalBody}>
              <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.5, color: '#475569' }}>
                {suspendTarget.action === 'SUSPEND'
                  ? 'Access for this company will be paused immediately. No employee, attendance, or payroll data will be deleted, and other companies will not be affected.'
                  : 'Workspace access will be restored immediately with all preserved company data.'}
              </p>
              <div>
                <label style={PORTAL_UI.label}>Reason (required) *</label>
                <textarea rows={3} value={suspendReason} onChange={(e) => setSuspendReason(e.target.value)} placeholder="Enter reason for Activity Log…" style={PORTAL_UI.textarea} />
              </div>
            </div>
            <div style={PORTAL_UI.modalFooter}>
              <button type="button" className="sa-btn-secondary" onClick={() => setSuspendTarget(null)} style={PORTAL_UI.btnSecondary}>Cancel</button>
              <button
                type="button"
                disabled={modalBusy}
                onClick={handleSuspendConfirm}
                style={{
                  ...PORTAL_UI.btnPrimary,
                  background: suspendTarget.action === 'SUSPEND' ? '#DC2626' : '#15803D',
                }}
              >
                {modalBusy ? 'Updating…' : suspendTarget.action === 'SUSPEND' ? 'Confirm Suspend' : 'Confirm Reactivate'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Archive / Restore Confirmation Modal (NO permanent delete!) */}
      {archiveTarget && (
        <div style={PORTAL_UI.modalOverlay}>
          <div style={{ width: '100%', maxWidth: 480, background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)', overflow: 'hidden' }}>
            <div style={PORTAL_UI.modalHeader}>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1E293B' }}>
                {archiveTarget.action === 'ARCHIVE' ? `Archive ${archiveTarget.company.name}` : `Restore ${archiveTarget.company.name}`}
              </h3>
              <button type="button" onClick={() => setArchiveTarget(null)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', padding: 4 }} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div style={PORTAL_UI.modalBody}>
              <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.5, color: '#475569' }}>
                {archiveTarget.action === 'ARCHIVE'
                  ? 'Archiving hides this company from active lists and blocks logins while keeping 100% of its employees, payroll, attendance, and documents safely preserved. You can restore it anytime.'
                  : 'Restoring returns this company to active lists with all preserved records intact.'}
              </p>
              <div>
                <label style={PORTAL_UI.label}>Reason (required) *</label>
                <textarea rows={3} value={archiveReason} onChange={(e) => setArchiveReason(e.target.value)} placeholder="Enter reason for Activity Log…" style={PORTAL_UI.textarea} />
              </div>
            </div>
            <div style={PORTAL_UI.modalFooter}>
              <button type="button" className="sa-btn-secondary" onClick={() => setArchiveTarget(null)} style={PORTAL_UI.btnSecondary}>Cancel</button>
              <button type="button" className="sa-btn-primary" disabled={modalBusy} onClick={handleArchiveConfirm} style={PORTAL_UI.btnPrimary}>
                {modalBusy ? 'Updating…' : archiveTarget.action === 'ARCHIVE' ? 'Confirm Archive' : 'Confirm Restore'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
