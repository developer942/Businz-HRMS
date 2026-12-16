import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Building2,
  CreditCard,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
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
import { SettingsView } from './SettingsView';

interface SuperAdminPortalProps {
  onLogout: () => void;
}

type NavKey = 'overview' | 'companies' | 'plans' | 'payments' | 'activity' | 'settings';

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
    { key: 'activity', label: 'Activity Log', icon: <Activity size={18} /> },
    { key: 'settings', label: 'Settings', icon: <Settings size={18} /> },
  ];

  const nonLegacyCompanies = companies.filter((c) => !c.isGrandfathered);

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#F7F9FC',
        fontFamily: "'DM Sans', 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
        color: '#1E293B',
      }}
    >
      <style>{`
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
          display: flex;
          flex-direction: column;
        }
        .businz-sa-mobile-btn {
          display: none;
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
        {/* Brand Header */}
        <div
          style={{
            padding: '20px 20px 18px',
            borderBottom: '1px solid #E7ECF3',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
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
        <nav style={{ padding: '14px 12px', display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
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
                  padding: '10px 14px',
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

        {/* Footer Admin Identity & Sign Out */}
        <div style={{ padding: 14, borderTop: '1px solid #E7ECF3', background: '#FAFBFD' }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: '#1E293B', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {cachedUser?.email || 'platform.admin@businz.local'}
          </div>
          <div style={{ fontSize: 11, color: '#0E7490', fontWeight: 600, marginTop: 2 }}>
            Platform Super Admin · Timeout {timeoutMinutes}m
          </div>
          <button
            type="button"
            onClick={onLogout}
            style={{
              marginTop: 10,
              width: '100%',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              padding: '8px 12px',
              borderRadius: 10,
              border: '1px solid #E2E8F0',
              background: '#FFFFFF',
              color: '#334155',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <LogOut size={14} /> Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="businz-sa-main">
        {/* Compact Top Bar */}
        <header
          style={{
            height: 64,
            background: '#FFFFFF',
            borderBottom: '1px solid #E7ECF3',
            padding: '0 24px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            position: 'sticky',
            top: 'var(--local-banner-height, 0px)',
            zIndex: 20,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button
              type="button"
              className="businz-sa-mobile-btn"
              onClick={() => setMobileMenuOpen(true)}
              style={{
                alignItems: 'center',
                justifyContent: 'center',
                width: 36,
                height: 36,
                borderRadius: 10,
                border: '1px solid #E2E8F0',
                background: '#FFFFFF',
                color: '#1E293B',
                cursor: 'pointer',
              }}
              aria-label="Open navigation menu"
            >
              <Menu size={18} />
            </button>
            <span style={{ fontSize: 15, fontWeight: 700, color: '#1E293B' }}>
              {selectedCompanyId
                ? `Companies / ${companyDetail?.company?.companyName || 'Company Details'}`
                : navItems.find((i) => i.key === nav)?.label}
            </span>
          </div>

          <button
            type="button"
            onClick={onLogout}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '7px 14px',
              borderRadius: 10,
              border: 'none',
              background: '#0E7490',
              color: '#FFFFFF',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <LogOut size={14} /> Sign Out
          </button>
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
        <main style={{ padding: 24, maxWidth: 1360, width: '100%', margin: '0 auto', boxSizing: 'border-box' }}>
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
          ) : nav === 'activity' ? (
            <ActivityLogView
              companies={companies.map((c) => ({ id: c.id, name: c.name }))}
              onNotify={notify}
            />
          ) : (
            <SettingsView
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
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.45)', display: 'grid', placeItems: 'center', padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 460, background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)' }}>
            <div style={{ padding: '16px 22px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>Start Free Trial</h3>
              <button type="button" onClick={() => setShowStartTrialModal(false)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Company</label>
                <select value={trialCompanyId} onChange={(e) => setTrialCompanyId(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF' }}>
                  {nonLegacyCompanies.map((c) => (
                    <option key={c.id} value={c.id}>{c.name} ({c.companyCode})</option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Trial Plan</label>
                  <select value={trialPlanCode} onChange={(e) => setTrialPlanCode(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF' }}>
                    {plans.filter((p) => p.code !== 'GRANDFATHERED_VRM' && p.isActive).map((p) => (
                      <option key={p.code} value={p.code}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Days</label>
                  <input type="number" min={1} max={365} value={trialDaysInput} onChange={(e) => setTrialDaysInput(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1' }} />
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Reason</label>
                <input value={trialReason} onChange={(e) => setTrialReason(e.target.value)} placeholder="e.g. Evaluation trial approved" style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1' }} />
              </div>
            </div>
            <div style={{ padding: '14px 22px', borderTop: '1px solid #E7ECF3', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => setShowStartTrialModal(false)} style={{ padding: '8px 16px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
              <button type="button" disabled={modalBusy} onClick={handleStartTrialSubmit} style={{ padding: '8px 16px', borderRadius: 10, border: 'none', background: '#0E7490', color: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}>
                {modalBusy ? 'Starting…' : 'Start Trial'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Action Modal: Record Payment */}
      {showRecordPayModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.45)', display: 'grid', placeItems: 'center', padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 500, background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)' }}>
            <div style={{ padding: '16px 22px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>Record Subscription Payment</h3>
              <button type="button" onClick={() => setShowRecordPayModal(false)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Company *</label>
                <select value={payCompanyId} onChange={(e) => setPayCompanyId(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF' }}>
                  {nonLegacyCompanies.map((c) => (
                    <option key={c.id} value={c.id}>{c.name} ({c.companyCode})</option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Plan</label>
                  <select value={payPlanCode} onChange={(e) => setPayPlanCode(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF' }}>
                    {plans.filter((p) => p.code !== 'GRANDFATHERED_VRM' && p.isActive).map((p) => (
                      <option key={p.code} value={p.code}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Period</label>
                  <select value={payPeriod} onChange={(e) => setPayPeriod(e.target.value as any)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF' }}>
                    <option value="MONTHLY">Monthly</option>
                    <option value="ANNUAL">Yearly</option>
                    <option value="CUSTOM">Custom</option>
                  </select>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Amount (₹) *</label>
                  <input type="number" min={1} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} placeholder="e.g. 14999" style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Payment Date</label>
                  <input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} style={{ width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #CBD5E1', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Method</label>
                  <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)} style={{ width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF' }}>
                    <option value="BANK_TRANSFER">Bank Transfer / NEFT</option>
                    <option value="UPI">UPI</option>
                    <option value="CHEQUE">Cheque</option>
                    <option value="CARD">Card</option>
                  </select>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>UTR / Reference *</label>
                  <input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="e.g. UTR20261215001" style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Proof Note / Receipt Name</label>
                  <input value={payProofName} onChange={(e) => setPayProofName(e.target.value)} placeholder="e.g. bank-slip.pdf" style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1' }} />
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#334155', cursor: 'pointer' }}>
                <input type="checkbox" checked={payVerifyNow} onChange={(e) => setPayVerifyNow(e.target.checked)} style={{ accentColor: '#0E7490' }} />
                <span>Approve immediately and activate/renew company</span>
              </label>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Notes</label>
                <input value={payReason} onChange={(e) => setPayReason(e.target.value)} placeholder="Optional audit note" style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1' }} />
              </div>
            </div>
            <div style={{ padding: '14px 22px', borderTop: '1px solid #E7ECF3', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => setShowRecordPayModal(false)} style={{ padding: '8px 16px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
              <button type="button" disabled={modalBusy} onClick={handleRecordPaymentSubmit} style={{ padding: '8px 16px', borderRadius: 10, border: 'none', background: '#0E7490', color: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}>
                {modalBusy ? 'Saving…' : 'Save Payment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Suspend / Reactivate Confirmation Modal (from Companies list) */}
      {suspendTarget && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.45)', display: 'grid', placeItems: 'center', padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 460, background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)' }}>
            <div style={{ padding: '16px 22px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                {suspendTarget.action === 'SUSPEND' ? `Suspend ${suspendTarget.company.name}` : `Reactivate ${suspendTarget.company.name}`}
              </h3>
              <button type="button" onClick={() => setSuspendTarget(null)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, fontSize: 13, color: '#475569' }}>
                {suspendTarget.action === 'SUSPEND'
                  ? 'Access for this company will be paused immediately. No employee, attendance, or payroll data will be deleted, and other companies will not be affected.'
                  : 'Workspace access will be restored immediately with all preserved company data.'}
              </p>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Reason (required) *</label>
                <textarea rows={3} value={suspendReason} onChange={(e) => setSuspendReason(e.target.value)} placeholder="Enter reason for Activity Log…" style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }} />
              </div>
            </div>
            <div style={{ padding: '14px 22px', borderTop: '1px solid #E7ECF3', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => setSuspendTarget(null)} style={{ padding: '8px 16px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
              <button
                type="button"
                disabled={modalBusy}
                onClick={handleSuspendConfirm}
                style={{
                  padding: '8px 16px',
                  borderRadius: 10,
                  border: 'none',
                  background: suspendTarget.action === 'SUSPEND' ? '#DC2626' : '#15803D',
                  color: '#FFFFFF',
                  fontWeight: 600,
                  cursor: 'pointer',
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
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.45)', display: 'grid', placeItems: 'center', padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 460, background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)' }}>
            <div style={{ padding: '16px 22px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                {archiveTarget.action === 'ARCHIVE' ? `Archive ${archiveTarget.company.name}` : `Restore ${archiveTarget.company.name}`}
              </h3>
              <button type="button" onClick={() => setArchiveTarget(null)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, fontSize: 13, color: '#475569' }}>
                {archiveTarget.action === 'ARCHIVE'
                  ? 'Archiving hides this company from active lists and blocks logins while keeping 100% of its employees, payroll, attendance, and documents safely preserved. You can restore it anytime.'
                  : 'Restoring returns this company to active lists with all preserved records intact.'}
              </p>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Reason (required) *</label>
                <textarea rows={3} value={archiveReason} onChange={(e) => setArchiveReason(e.target.value)} placeholder="Enter reason for Activity Log…" style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, boxSizing: 'border-box' }} />
              </div>
            </div>
            <div style={{ padding: '14px 22px', borderTop: '1px solid #E7ECF3', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => setArchiveTarget(null)} style={{ padding: '8px 16px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
              <button
                type="button"
                disabled={modalBusy}
                onClick={handleArchiveConfirm}
                style={{
                  padding: '8px 16px',
                  borderRadius: 10,
                  border: 'none',
                  background: '#0E7490',
                  color: '#FFFFFF',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {modalBusy ? 'Updating…' : archiveTarget.action === 'ARCHIVE' ? 'Confirm Archive' : 'Confirm Restore'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
