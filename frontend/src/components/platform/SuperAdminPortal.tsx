import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Edit3,
  Eye,
  EyeOff,
  IndianRupee,
  KeyRound,
  Layers,
  LayoutDashboard,
  LogOut,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  UserCheck,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  saasService,
  type CompanyModuleState,
  type PlatformDashboardMetrics,
  type SaasCompanySummary,
  type SaasPlanRecord,
} from '../../services/saasService';
import { authService } from '../../services/authService';

interface SuperAdminPortalProps {
  onLogout: () => void;
}

type PortalTab = 'dashboard' | 'companies' | 'plans' | 'payments' | 'audit';

const formatStatusLabel = (raw?: string | null): string => {
  const s = String(raw || '').trim().toUpperCase();
  const map: Record<string, string> = {
    ACTIVE: 'Active',
    TRIAL_ACTIVE: 'Trial Active',
    TRIAL_EXPIRING: 'Trial Expiring',
    TRIAL_EXPIRED: 'Trial Expired',
    TRIAL_PENDING: 'Trial Pending',
    CONVERTED_TO_PAID: 'Paid Active',
    EXPIRING: 'Expiring Soon',
    GRACE_PERIOD: 'Grace Period',
    SUSPENDED: 'Suspended',
    REACTIVATION_PENDING: 'Reactivation Pending',
    CANCELLED: 'Cancelled',
    PAYMENT_PENDING: 'Pending Verification',
    PAYMENT_VERIFIED: 'Verified',
    RENEWAL_APPROVED: 'Approved',
    PAYMENT_REJECTED: 'Rejected',
  };
  return map[s] || s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) || '-';
};

const getStatusBadgeStyle = (raw?: string | null): React.CSSProperties => {
  const s = String(raw || '').trim().toUpperCase();
  if (['ACTIVE', 'CONVERTED_TO_PAID', 'RENEWAL_APPROVED', 'PAYMENT_VERIFIED'].includes(s)) {
    return { background: '#DCFCE7', color: '#15803D', border: '1px solid #BBF7D0' };
  }
  if (['TRIAL_ACTIVE', 'TRIAL_PENDING'].includes(s)) {
    return { background: '#E0F2FE', color: '#0369A1', border: '1px solid #BAE6FD' };
  }
  if (['TRIAL_EXPIRING', 'EXPIRING', 'GRACE_PERIOD', 'PAYMENT_PENDING', 'REACTIVATION_PENDING'].includes(s)) {
    return { background: '#FEF3C7', color: '#B45309', border: '1px solid #FDE68A' };
  }
  return { background: '#FEE2E2', color: '#B91C1C', border: '1px solid #FECACA' };
};

const formatPlanLabel = (code?: string | null, name?: string | null): string => {
  if (name) return name;
  const c = String(code || '').trim().toUpperCase();
  if (c === 'GRANDFATHERED_VRM') return 'Grandfathered VRM';
  if (c === 'BASIC') return 'Basic Plan';
  if (c === 'STANDARD') return 'Standard Plan';
  if (c === 'ADVANCED') return 'Advanced Plan';
  if (c === 'CUSTOM') return 'Custom Enterprise';
  return c || '-';
};

const formatActionLabel = (action?: string | null): string =>
  String(action || '-')
    .trim()
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

const formatDateTimeDDMMYYYY = (iso?: string | null): string => {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy}, ${hh}:${min}`;
};

export const SuperAdminPortal: React.FC<SuperAdminPortalProps> = ({ onLogout }) => {
  const user = authService.getCachedSessionUser(true);
  const [tab, setTab] = useState<PortalTab>('dashboard');
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [metrics, setMetrics] = useState<PlatformDashboardMetrics | null>(null);
  const [companies, setCompanies] = useState<SaasCompanySummary[]>([]);
  const [companySearch, setCompanySearch] = useState('');
  const [companyStatusFilter, setCompanyStatusFilter] = useState('ALL');
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null);
  const [companyDetail, setCompanyDetail] = useState<any | null>(null);

  const [plans, setPlans] = useState<SaasPlanRecord[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditSearch, setAuditSearch] = useState('');
  const [moduleCatalog, setModuleCatalog] = useState<any[]>([]);

  // Register Company Modal
  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [regForm, setRegForm] = useState({
    companyCode: '',
    name: '',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    planCode: 'STANDARD',
    accessMode: 'TRIAL' as 'TRIAL' | 'PAID',
    trialDays: '3',
    billingCycle: 'MONTHLY' as 'MONTHLY' | 'ANNUAL' | 'CUSTOM',
    durationDays: '30',
    customMaxEmployees: '',
    customPrice: '',
    customizeModules: false,
    selectedModules: [] as string[],
    adminName: '',
    adminEmail: '',
    adminPassword: '',
  });
  const [regModuleSearch, setRegModuleSearch] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);

  // Company Manage Drawer interactive controls
  const [editingCompanyMeta, setEditingCompanyMeta] = useState(false);
  const [companyMetaDraft, setCompanyMetaDraft] = useState({
    name: '',
    displayName: '',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  });
  const [seatLimitDraft, setSeatLimitDraft] = useState('');
  const [customTrialExtendDays, setCustomTrialExtendDays] = useState('3');

  const generateStrongCeoPassword = (): string => {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghijkmnopqrstuvwxyz';
    const digits = '23456789';
    const symbols = '@#$%&*!';
    const all = upper + lower + digits + symbols;
    const bytes = new Uint8Array(12);
    window.crypto.getRandomValues(bytes);
    const chars = [
      upper[bytes[0] % upper.length],
      lower[bytes[1] % lower.length],
      digits[bytes[2] % digits.length],
      symbols[bytes[3] % symbols.length],
    ];
    for (let i = 4; i < 12; i++) {
      chars.push(all[bytes[i] % all.length]);
    }
    return chars.join('');
  };

  const getDefaultModulesForPlan = (code: string): string[] => {
    const coreKeys = moduleCatalog.filter((m) => m.isCore).map((m) => String(m.moduleKey));
    const found = plans.find((p) => p.code === code);
    return Array.from(new Set([...(found?.modules || []), ...coreKeys]));
  };

  const openRegisterModal = (preset?: { accessMode?: 'TRIAL' | 'PAID'; planCode?: string; trialDays?: string }) => {
    const targetPlan = preset?.planCode || 'STANDARD';
    const targetMode = preset?.accessMode || 'TRIAL';
    const isCustomPlan = targetPlan === 'CUSTOM';
    const planObj = plans.find((p) => p.code === targetPlan);
    setRegModuleSearch('');
    setShowRegPassword(false);
    setRegForm({
      companyCode: '',
      name: '',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      planCode: targetPlan,
      accessMode: targetMode,
      trialDays: preset?.trialDays || String(planObj?.defaultTrialDays || 3),
      billingCycle: isCustomPlan ? 'CUSTOM' : 'MONTHLY',
      durationDays: '30',
      customMaxEmployees: isCustomPlan && planObj?.maxEmployees ? String(planObj.maxEmployees) : '',
      customPrice: isCustomPlan && planObj?.monthlyPrice ? String(planObj.monthlyPrice) : '',
      customizeModules: isCustomPlan,
      selectedModules: getDefaultModulesForPlan(targetPlan),
      adminName: '',
      adminEmail: '',
      adminPassword: '',
    });
    setShowRegisterModal(true);
  };

  const handleRegPlanChange = (nextPlanCode: string) => {
    const isCustomPlan = nextPlanCode === 'CUSTOM';
    const planObj = plans.find((p) => p.code === nextPlanCode);
    setRegForm((prev) => ({
      ...prev,
      planCode: nextPlanCode,
      billingCycle: isCustomPlan ? 'CUSTOM' : prev.billingCycle === 'CUSTOM' ? 'MONTHLY' : prev.billingCycle,
      customizeModules: isCustomPlan ? true : prev.customizeModules,
      customMaxEmployees: isCustomPlan
        ? (prev.customMaxEmployees || (planObj?.maxEmployees ? String(planObj.maxEmployees) : ''))
        : '',
      customPrice: isCustomPlan
        ? (prev.customPrice || (planObj?.monthlyPrice ? String(planObj.monthlyPrice) : ''))
        : '',
      selectedModules: getDefaultModulesForPlan(nextPlanCode),
    }));
  };

  const toggleRegModule = (moduleKey: string, isCore?: boolean) => {
    if (isCore) return;
    setRegForm((prev) => {
      const exists = prev.selectedModules.includes(moduleKey);
      return {
        ...prev,
        selectedModules: exists
          ? prev.selectedModules.filter((k) => k !== moduleKey)
          : [...prev.selectedModules, moduleKey],
      };
    });
  };

  // Plan Editor Modal
  const [editingPlan, setEditingPlan] = useState<Partial<SaasPlanRecord> | null>(null);
  const [planForm, setPlanForm] = useState({
    name: '',
    maxEmployees: '',
    monthlyPrice: '',
    annualPrice: '',
    defaultTrialDays: '3',
    defaultGraceDays: '7',
    modules: [] as string[],
  });
  const [planModuleSearch, setPlanModuleSearch] = useState('');

  const openPlanEditor = (plan: Partial<SaasPlanRecord>) => {
    const coreKeys = moduleCatalog.filter((m) => m.isCore).map((m) => String(m.moduleKey));
    const initialMods = Array.from(new Set([...(plan.modules || []), ...coreKeys]));
    setEditingPlan(plan);
    setPlanModuleSearch('');
    setPlanForm({
      name: plan.name || '',
      maxEmployees: plan.maxEmployees !== null && plan.maxEmployees !== undefined ? String(plan.maxEmployees) : '',
      monthlyPrice: plan.monthlyPrice !== undefined && plan.monthlyPrice !== null ? String(plan.monthlyPrice) : '0',
      annualPrice: plan.annualPrice !== undefined && plan.annualPrice !== null ? String(plan.annualPrice) : '0',
      defaultTrialDays: String(plan.defaultTrialDays ?? 3),
      defaultGraceDays: String(plan.defaultGraceDays ?? 7),
      modules: initialMods,
    });
  };

  const togglePlanDraftModule = (moduleKey: string, isCore?: boolean) => {
    if (isCore) return;
    setPlanForm((prev) => {
      const exists = prev.modules.includes(moduleKey);
      return {
        ...prev,
        modules: exists ? prev.modules.filter((k) => k !== moduleKey) : [...prev.modules, moduleKey],
      };
    });
  };

  const showMsg = (type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    setTimeout(() => setNotice(null), 5000);
  };

  const moduleNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of moduleCatalog) {
      if (m?.moduleKey && m?.displayName) {
        map.set(String(m.moduleKey), String(m.displayName));
      }
    }
    return map;
  }, [moduleCatalog]);

  const hrmsCatalogModules = useMemo(
    () => moduleCatalog.filter((m) => String(m.category || '') !== 'Integrations'),
    [moduleCatalog]
  );
  const integrationCatalogModules = useMemo(
    () => moduleCatalog.filter((m) => String(m.category || '') === 'Integrations'),
    [moduleCatalog]
  );
  const isIntegrationKey = (key: string) =>
    key.startsWith('integration_') || integrationCatalogModules.some((m) => String(m.moduleKey) === key);

  const humanizeModule = (key: string): string =>
    moduleNameMap.get(key) ||
    key
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());

  const loadAll = async () => {
    setLoading(true);
    try {
      const [dash, comps, planList, payList, logs, catalog] = await Promise.all([
        saasService.getDashboard(),
        saasService.listCompanies(companySearch, companyStatusFilter),
        saasService.listPlans(true),
        saasService.listPayments(),
        saasService.listAuditLogs(),
        saasService.getModuleCatalog(),
      ]);
      setMetrics(dash);
      setCompanies(comps);
      setPlans(planList);
      setPayments(payList);
      setAuditLogs(logs);
      setModuleCatalog(catalog);
    } catch (err: any) {
      showMsg('error', err?.message || 'Failed to load BUSINZ Platform data.');
    } finally {
      setLoading(false);
    }
  };

  const loadCompanyDetail = async (companyId: string) => {
    try {
      const detail = await saasService.getCompanyDetail(companyId);
      setSelectedCompanyId(companyId);
      setCompanyDetail(detail);
      setEditingCompanyMeta(false);
      setCompanyMetaDraft({
        name: detail.company?.companyName || '',
        displayName: detail.company?.displayName || detail.company?.companyName || '',
        timezone: detail.company?.timezone || 'Asia/Kolkata',
        currency: detail.company?.currency || 'INR',
      });
      setSeatLimitDraft(
        detail.usage?.maxEmployees !== null && detail.usage?.maxEmployees !== undefined
          ? String(detail.usage.maxEmployees)
          : ''
      );
    } catch (err: any) {
      showMsg('error', err?.message || 'Failed to load company details.');
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleSearchCompanies = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const list = await saasService.listCompanies(companySearch, companyStatusFilter);
      setCompanies(list);
    } catch (err: any) {
      showMsg('error', err?.message || 'Failed to filter companies.');
    }
  };

  const handleRegisterCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = regForm.companyCode.trim().toUpperCase();
    const cleanName = regForm.name.trim();
    const cleanCeoName = regForm.adminName.trim();
    const cleanCeoEmail = regForm.adminEmail.trim().toLowerCase();
    const cleanCeoPass = regForm.adminPassword.trim();

    if (!cleanCode || cleanCode.length < 2 || !cleanName) {
      showMsg('error', 'Company Code (min 2 characters) and Company Name are required.');
      return;
    }
    if (!cleanCeoName || !cleanCeoEmail || !cleanCeoPass) {
      showMsg('error', 'Initial Company CEO Full Name, Email, and Password (min 8 chars) are required.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanCeoEmail)) {
      showMsg('error', 'Please enter a valid Initial Company CEO email address.');
      return;
    }
    if (cleanCeoPass.length < 8) {
      showMsg('error', 'Initial Company CEO password must be at least 8 characters long.');
      return;
    }
    const superEmail = String(user?.email || '').trim().toLowerCase();
    if (cleanCeoEmail === superEmail || cleanCeoEmail === 'developer@businz.com' || cleanCeoEmail === 'platform.admin@businz.local') {
      showMsg('error', 'Cannot use the Platform Super Admin email as a Company CEO. Enter a dedicated email for this company.');
      return;
    }

    const isTrial = regForm.accessMode === 'TRIAL';
    const parsedTrialDays = Number(regForm.trialDays || '3');
    if (isTrial && (!Number.isInteger(parsedTrialDays) || parsedTrialDays < 1 || parsedTrialDays > 365)) {
      showMsg('error', 'Trial days must be a whole number between 1 and 365.');
      return;
    }

    const parsedMaxEmp =
      regForm.customMaxEmployees.trim() === '' ? null : Number(regForm.customMaxEmployees.trim());
    if (parsedMaxEmp !== null && (!Number.isInteger(parsedMaxEmp) || parsedMaxEmp < 1)) {
      showMsg('error', 'Custom Max Employees must be a whole number greater than 0.');
      return;
    }
    if (regForm.planCode === 'CUSTOM' && parsedMaxEmp === null) {
      showMsg('error', 'Please enter Max Active Employees for the Custom Enterprise Plan.');
      return;
    }

    const parsedCustomPrice =
      regForm.customPrice.trim() === '' ? null : Number(regForm.customPrice.trim());
    if (parsedCustomPrice !== null && (Number.isNaN(parsedCustomPrice) || parsedCustomPrice < 0)) {
      showMsg('error', 'Custom Price must be a valid non-negative amount.');
      return;
    }

    const shouldSendCustomModules = regForm.planCode === 'CUSTOM' || regForm.customizeModules;

    setLoading(true);
    try {
      const created = await saasService.registerCompany({
        companyCode: cleanCode,
        name: cleanName,
        timezone: regForm.timezone,
        currency: regForm.currency,
        planCode: regForm.planCode,
        startWithTrial: isTrial,
        trialDays: isTrial ? parsedTrialDays : undefined,
        billingCycle: isTrial ? 'CUSTOM' : regForm.billingCycle,
        durationDays:
          !isTrial && regForm.billingCycle === 'CUSTOM'
            ? Math.max(1, Number(regForm.durationDays) || 30)
            : undefined,
        maxEmployeesOverride: parsedMaxEmp,
        customPrice: parsedCustomPrice,
        moduleKeys: shouldSendCustomModules ? regForm.selectedModules : undefined,
        adminName: cleanCeoName,
        adminEmail: cleanCeoEmail,
        adminPassword: cleanCeoPass,
      });
      setShowRegisterModal(false);
      showMsg(
        'success',
        `Company "${created.company.companyName}" registered (${created.company.companyId}) with dedicated CEO login ${cleanCeoEmail}.`
      );
      await loadAll();
      await loadCompanyDetail(created.company.companyId);
    } catch (err: any) {
      showMsg('error', err?.message || 'Failed to register company.');
    } finally {
      setLoading(false);
    }
  };

  const handleToggleModule = async (companyId: string, mod: CompanyModuleState) => {
    try {
      const updated = await saasService.setCompanyModule(companyId, {
        moduleKey: mod.moduleKey,
        isEnabled: !mod.isEnabled,
        autoEnableDependencies: true,
        reason: `Platform Super Admin ${!mod.isEnabled ? 'enabled' : 'disabled'} ${mod.displayName}`,
      });
      setCompanyDetail((prev: any) => (prev ? { ...prev, modules: updated } : prev));
      showMsg('success', `${mod.displayName} ${!mod.isEnabled ? 'enabled' : 'disabled'}.`);
    } catch (err: any) {
      showMsg('error', err?.message || 'Module entitlement update blocked.');
    }
  };

  const handleVerifyPayment = async (paymentId: string, action: 'VERIFY' | 'REJECT') => {
    try {
      await saasService.verifyPayment(
        paymentId,
        action,
        action === 'VERIFY' ? 'Verified in Super Admin Portal' : 'Rejected in Super Admin Portal'
      );
      showMsg(
        'success',
        action === 'VERIFY' ? 'Payment verified and workspace reactivated.' : 'Payment rejected; workspace remains restricted.'
      );
      await loadAll();
    } catch (err: any) {
      showMsg('error', err?.message || 'Payment verification failed.');
    }
  };

  const commercialPlans = useMemo(
    () => plans.filter((p) => p.code !== 'GRANDFATHERED_VRM'),
    [plans]
  );
  const grandfatheredPlan = useMemo(
    () => plans.find((p) => p.code === 'GRANDFATHERED_VRM') || null,
    [plans]
  );

  const pendingPaymentsCount = useMemo(
    () => payments.filter((p) => p.status === 'PAYMENT_PENDING').length,
    [payments]
  );
  const approvedPaymentsCount = useMemo(
    () => payments.filter((p) => ['RENEWAL_APPROVED', 'PAYMENT_VERIFIED'].includes(p.status)).length,
    [payments]
  );

  const filteredAuditLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return auditLogs;
    return auditLogs.filter((log) =>
      `${log.actor_email || ''} ${log.action || ''} ${log.target_company_id || ''} ${log.reason || ''}`
        .toLowerCase()
        .includes(q)
    );
  }, [auditLogs, auditSearch]);

  const navItems: Array<{ id: PortalTab; label: string; icon: React.ComponentType<any>; badge?: number }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'companies', label: 'Companies', icon: Building2, badge: companies.length || undefined },
    { id: 'plans', label: 'Subscription Plans', icon: Layers },
    { id: 'payments', label: 'Payments & Renewals', icon: CreditCard, badge: pendingPaymentsCount || undefined },
    { id: 'audit', label: 'Security Audit', icon: Sliders },
  ];

  const tabMeta: Record<PortalTab, { title: string; subtitle: string }> = {
    dashboard: {
      title: 'Platform Overview',
      subtitle: 'Live tenant registrations, active workforce, free trials, and verified subscription revenue.',
    },
    companies: {
      title: 'Companies Management',
      subtitle: 'Onboard tenants, manage plans, extend trials, control module entitlements, and govern access.',
    },
    plans: {
      title: 'Subscription Plans',
      subtitle: 'Configure commercial seat limits, billing prices, trial durations, and included modules.',
    },
    payments: {
      title: 'Payments & Renewals',
      subtitle: 'Verify manual UTR/bank transfer renewal submissions and reactivate suspended workspaces.',
    },
    audit: {
      title: 'Security Audit Trail',
      subtitle: 'Immutable governance log of platform administrator actions across all tenant workspaces.',
    },
  };

  return (
    <div
      className="saas-portal-shell"
      style={{
        minHeight: '100vh',
        display: 'flex',
        background: '#F7F9FC',
        color: '#1E293B',
        fontFamily: "'DM Sans', 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
      }}
    >
      <style>{`
        .saas-portal-sidebar {
          width: 268px;
          flex-shrink: 0;
          background: #FFFFFF;
          border-right: 1px solid #E7ECF3;
          display: flex;
          flex-direction: column;
          position: sticky;
          top: 0;
          height: 100vh;
          z-index: 30;
        }
        .saas-portal-main {
          flex: 1;
          min-width: 0;
          display: flex;
          flex-direction: column;
        }
        .saas-kpi-grid-4 {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 16px;
        }
        .saas-two-col {
          display: grid;
          grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
          gap: 20px;
        }
        .saas-plans-grid {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 16px;
        }
        .saas-mobile-nav {
          display: none;
        }
        @media (max-width: 1200px) {
          .saas-kpi-grid-4,
          .saas-plans-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
          .saas-two-col {
            grid-template-columns: 1fr;
          }
        }
        @media (max-width: 860px) {
          .saas-portal-sidebar {
            display: none;
          }
          .saas-mobile-nav {
            display: flex;
            overflow-x: auto;
            gap: 6px;
            padding: 8px 16px;
            background: #FFFFFF;
            border-bottom: 1px solid #E7ECF3;
          }
          .saas-kpi-grid-4,
          .saas-plans-grid {
            grid-template-columns: 1fr;
          }
        }
      `}</style>

      {/* Left Fixed Enterprise Sidebar */}
      <aside className="saas-portal-sidebar">
        <div
          style={{
            height: 72,
            padding: '0 18px',
            borderBottom: '1px solid #E7ECF3',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <img
            src="/logo.png"
            alt="BUSINZ Logo"
            style={{
              width: 40,
              height: 40,
              objectFit: 'contain',
              borderRadius: 10,
              flexShrink: 0,
            }}
          />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: '1.02rem', color: '#1E293B', lineHeight: 1.2 }}>
              BUSINZ <span style={{ color: '#0E7490' }}>HRMS</span>
            </div>
          </div>
        </div>

        <nav style={{ padding: '16px 12px', display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
          <div
            style={{
              fontSize: '0.68rem',
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.06em',
              color: '#94A3B8',
              padding: '4px 12px 8px',
            }}
          >
            Platform Governance
          </div>
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-label={item.label}
                onClick={() => setTab(item.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  width: '100%',
                  padding: '11px 14px',
                  borderRadius: 12,
                  border: 'none',
                  background: active ? '#0E7490' : 'transparent',
                  color: active ? '#FFFFFF' : '#475569',
                  fontWeight: active ? 700 : 500,
                  fontSize: '0.88rem',
                  cursor: 'pointer',
                  textAlign: 'left',
                  transition: 'background 0.15s ease',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                  <Icon size={17} />
                  {item.label}
                </span>
                {item.badge !== undefined && (
                  <span
                    style={{
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 9999,
                      background: active ? 'rgba(255,255,255,0.22)' : item.id === 'payments' ? '#FEF3C7' : '#F1F5F9',
                      color: active ? '#FFFFFF' : item.id === 'payments' ? '#B45309' : '#475569',
                    }}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div style={{ padding: 14, borderTop: '1px solid #E7ECF3' }}>
          <div
            style={{
              padding: '12px',
              borderRadius: 14,
              background: '#F8FAFC',
              border: '1px solid #E7ECF3',
            }}
          >
            <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#1E293B', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {user?.email || 'Platform Super Admin'}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
              <span
                style={{
                  fontSize: '0.68rem',
                  fontWeight: 700,
                  padding: '2px 8px',
                  borderRadius: 9999,
                  background: '#CFFAFE',
                  color: '#0E7490',
                }}
              >
                Platform Super Admin
              </span>
            </div>
          </div>
        </div>
      </aside>

      {/* Right Full-Width Content Workspace */}
      <div className="saas-portal-main">
        {/* Top Fixed Header */}
        <header
          style={{
            height: 72,
            background: '#FFFFFF',
            borderBottom: '1px solid #E7ECF3',
            padding: '0 28px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            position: 'sticky',
            top: 0,
            zIndex: 20,
            gap: 16,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <h1 style={{ fontSize: '1.25rem', fontWeight: 700, margin: 0, color: '#1E293B', lineHeight: 1.2 }}>
              {tabMeta[tab].title}
            </h1>
            <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {tabMeta[tab].subtitle}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            <button
              type="button"
              onClick={onLogout}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '9px 15px',
                borderRadius: 12,
                border: 'none',
                background: '#0E7490',
                color: '#FFFFFF',
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: '0.84rem',
              }}
            >
              <LogOut size={14} /> Sign Out
            </button>
          </div>
        </header>

        {/* Mobile Horizontal Tab Strip */}
        <div className="saas-mobile-nav">
          {navItems.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-label={item.label}
                onClick={() => setTab(item.id)}
                style={{
                  whiteSpace: 'nowrap',
                  padding: '8px 14px',
                  borderRadius: 10,
                  border: 'none',
                  background: active ? '#0E7490' : '#F1F5F9',
                  color: active ? '#FFFFFF' : '#475569',
                  fontWeight: 600,
                  fontSize: '0.82rem',
                  cursor: 'pointer',
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Full-Width Workspace Body */}
        <main style={{ width: '100%', padding: '24px 28px 36px', boxSizing: 'border-box' }}>
          {notice && (
            <div
              style={{
                marginBottom: 20,
                padding: '12px 16px',
                borderRadius: 12,
                background: notice.type === 'success' ? '#ECFEFF' : '#FEE2E2',
                border: `1px solid ${notice.type === 'success' ? '#0E7490' : '#EF4444'}`,
                color: notice.type === 'success' ? '#0E7490' : '#B91C1C',
                fontSize: '0.88rem',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <span>{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', display: 'inline-flex' }}
              >
                <X size={16} />
              </button>
            </div>
          )}

          {/* TAB 1: DASHBOARD */}
          {tab === 'dashboard' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              {/* Action Bar */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                <div style={{ fontSize: '0.86rem', color: '#64748B', fontWeight: 500 }}>
                  Real-time SaaS health across all registered companies and subscriptions.
                </div>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={async () => {
                      const r = await saasService.runLifecycleSweep();
                      showMsg('success', `Lifecycle sweep evaluated ${r.evaluatedCount} companies (${r.transitionedCount} transitioned).`);
                      await loadAll();
                    }}
                    style={{
                      padding: '9px 14px',
                      borderRadius: 12,
                      border: '1px solid #E2E8F0',
                      background: '#FFFFFF',
                      color: '#1E293B',
                      cursor: 'pointer',
                      fontWeight: 600,
                      fontSize: '0.84rem',
                    }}
                  >
                    Run UTC Lifecycle Sweep
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const r = await saasService.runAlertsSweep();
                      showMsg('success', `Renewal alerts sweep: ${r.sentCount} sent, ${r.skippedCount} skipped, ${r.deduplicatedCount} deduplicated.`);
                    }}
                    style={{
                      padding: '9px 14px',
                      borderRadius: 12,
                      border: 'none',
                      background: '#0E7490',
                      color: '#FFFFFF',
                      cursor: 'pointer',
                      fontWeight: 600,
                      fontSize: '0.84rem',
                    }}
                  >
                    Run Renewal Alerts Sweep
                  </button>
                </div>
              </div>

              {/* Balanced 8-Card Executive KPI Grid (2 clean rows of 4 — zero orphan cards) */}
              {metrics && (
                <div className="saas-kpi-grid-4">
                  {[
                    {
                      label: 'Total Companies',
                      value: metrics.totalCompanies,
                      sub: `${metrics.activeCompanies} active · ${metrics.suspendedCompanies} suspended`,
                      icon: Building2,
                      iconBg: '#ECFEFF',
                      iconColor: '#0E7490',
                      onClick: async () => {
                        setCompanyStatusFilter('ALL');
                        setTab('companies');
                        const list = await saasService.listCompanies(companySearch, 'ALL').catch(() => null);
                        if (list) setCompanies(list);
                      },
                    },
                    {
                      label: 'Total Active Employees',
                      value: metrics.totalActiveEmployees,
                      sub: 'Across all non-archived workspaces',
                      icon: Users,
                      iconBg: '#EFF6FF',
                      iconColor: '#2563EB',
                      onClick: () => setTab('companies'),
                    },
                    {
                      label: 'Paid Subscriptions',
                      value: metrics.paidSubscriptions,
                      sub: `${metrics.expiringSubscriptions} expiring within 7 days`,
                      icon: CheckCircle2,
                      iconBg: '#DCFCE7',
                      iconColor: '#16A34A',
                      onClick: () => setTab('plans'),
                    },
                    {
                      label: 'Verified Revenue',
                      value: `₹${metrics.verifiedRevenue.toLocaleString('en-IN')}`,
                      sub: 'From verified manual/renewal payments',
                      icon: IndianRupee,
                      iconBg: '#FEF3C7',
                      iconColor: '#D97706',
                      onClick: () => setTab('payments'),
                    },
                    {
                      label: 'Active Companies',
                      value: metrics.activeCompanies,
                      sub: 'Workspaces with unrestricted access',
                      icon: Activity,
                      iconBg: '#DCFCE7',
                      iconColor: '#15803D',
                      onClick: async () => {
                        setCompanyStatusFilter('ACTIVE');
                        setTab('companies');
                        const list = await saasService.listCompanies(companySearch, 'ACTIVE').catch(() => null);
                        if (list) setCompanies(list);
                      },
                    },
                    {
                      label: 'Trial Companies',
                      value: metrics.trialCompanies,
                      sub: `${metrics.expiringTrials} expiring within 2 days`,
                      icon: Clock,
                      iconBg: '#E0F2FE',
                      iconColor: '#0284C7',
                      onClick: async () => {
                        setCompanyStatusFilter('TRIAL_ALL');
                        setTab('companies');
                        const list = await saasService.listCompanies(companySearch, 'TRIAL_ALL').catch(() => null);
                        if (list) setCompanies(list);
                      },
                    },
                    {
                      label: 'Pending Payments',
                      value: metrics.pendingPayments,
                      sub: `${metrics.renewalsDue} renewals due`,
                      icon: AlertTriangle,
                      iconBg: '#FEF3C7',
                      iconColor: '#B45309',
                      onClick: () => setTab('payments'),
                    },
                    {
                      label: 'Suspended Companies',
                      value: metrics.suspendedCompanies,
                      sub: 'Data preserved · awaiting renewal',
                      icon: ShieldAlert,
                      iconBg: '#FEE2E2',
                      iconColor: '#DC2626',
                      onClick: async () => {
                        setCompanyStatusFilter('SUSPENDED');
                        setTab('companies');
                        const list = await saasService.listCompanies(companySearch, 'SUSPENDED').catch(() => null);
                        if (list) setCompanies(list);
                      },
                    },
                  ].map((kpi) => {
                    const Icon = kpi.icon;
                    return (
                      <div
                        key={kpi.label}
                        role="button"
                        tabIndex={0}
                        onClick={() => void kpi.onClick()}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter' || ev.key === ' ') {
                            ev.preventDefault();
                            void kpi.onClick();
                          }
                        }}
                        style={{
                          background: '#FFFFFF',
                          border: '1px solid #E7ECF3',
                          borderRadius: 16,
                          padding: '18px 20px',
                          boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          gap: 12,
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                          <span style={{ fontSize: '0.82rem', color: '#64748B', fontWeight: 600 }}>{kpi.label}</span>
                          <span
                            style={{
                              width: 34,
                              height: 34,
                              borderRadius: 10,
                              background: kpi.iconBg,
                              color: kpi.iconColor,
                              display: 'grid',
                              placeItems: 'center',
                              flexShrink: 0,
                            }}
                          >
                            <Icon size={17} />
                          </span>
                        </div>
                        <div>
                          <div style={{ fontSize: '1.75rem', fontWeight: 700, color: '#1E293B', lineHeight: 1.15 }}>
                            {kpi.value}
                          </div>
                          <div style={{ fontSize: '0.75rem', color: '#64748B', marginTop: 6 }}>{kpi.sub}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Bottom 2-Column Live Summary Row */}
              <div className="saas-two-col">
                <div
                  style={{
                    background: '#FFFFFF',
                    borderRadius: 16,
                    border: '1px solid #E7ECF3',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      padding: '16px 20px',
                      borderBottom: '1px solid #E7ECF3',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <h2 style={{ margin: 0, fontSize: '1rem', fontWeight: 700 }}>Registered Companies</h2>
                    <button
                      type="button"
                      onClick={() => setTab('companies')}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: '#0E7490',
                        fontWeight: 600,
                        fontSize: '0.82rem',
                        cursor: 'pointer',
                      }}
                    >
                      View all →
                    </button>
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
                      <thead>
                        <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B' }}>
                          <th style={{ padding: '10px 18px', fontWeight: 600 }}>Company</th>
                          <th style={{ padding: '10px 14px', fontWeight: 600 }}>Plan</th>
                          <th style={{ padding: '10px 14px', fontWeight: 600 }}>Status</th>
                          <th style={{ padding: '10px 18px', fontWeight: 600, textAlign: 'right' }}>Seats</th>
                        </tr>
                      </thead>
                      <tbody>
                        {companies.slice(0, 6).map((c) => (
                          <tr key={c.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                            <td style={{ padding: '12px 18px', fontWeight: 600 }}>
                              {c.name}
                              {c.isGrandfathered && (
                                <span
                                  style={{
                                    marginLeft: 8,
                                    padding: '2px 8px',
                                    borderRadius: 9999,
                                    background: '#CFFAFE',
                                    color: '#0E7490',
                                    fontSize: '0.7rem',
                                    fontWeight: 700,
                                  }}
                                >
                                  Grandfathered
                                </span>
                              )}
                            </td>
                            <td style={{ padding: '12px 14px', color: '#475569' }}>{formatPlanLabel(c.planCode)}</td>
                            <td style={{ padding: '12px 14px' }}>
                              <span
                                style={{
                                  ...getStatusBadgeStyle(c.subscriptionStatus),
                                  padding: '3px 10px',
                                  borderRadius: 9999,
                                  fontSize: '0.74rem',
                                  fontWeight: 600,
                                  display: 'inline-block',
                                }}
                              >
                                {formatStatusLabel(c.subscriptionStatus)}
                              </span>
                            </td>
                            <td style={{ padding: '12px 18px', textAlign: 'right', fontWeight: 600, color: '#334155' }}>
                              {c.activeEmployees} / {c.maxEmployees === null ? 'Unlimited' : c.maxEmployees}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div
                  style={{
                    background: '#FFFFFF',
                    borderRadius: 16,
                    border: '1px solid #E7ECF3',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  <div
                    style={{
                      padding: '16px 20px',
                      borderBottom: '1px solid #E7ECF3',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <h2 style={{ margin: 0, fontSize: '1rem', fontWeight: 700 }}>Pending Renewals & Recent Activity</h2>
                    <button
                      type="button"
                      onClick={() => setTab('payments')}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: '#0E7490',
                        fontWeight: 600,
                        fontSize: '0.82rem',
                        cursor: 'pointer',
                      }}
                    >
                      Review queue →
                    </button>
                  </div>
                  <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
                    {payments.filter((p) => p.status === 'PAYMENT_PENDING').length === 0 ? (
                      <div style={{ padding: 14, borderRadius: 12, background: '#F8FAFC', color: '#64748B', fontSize: '0.84rem' }}>
                        All renewal payments are up to date.
                      </div>
                    ) : (
                      payments
                        .filter((p) => p.status === 'PAYMENT_PENDING')
                        .slice(0, 3)
                        .map((pay) => (
                          <div
                            key={pay.id}
                            style={{
                              padding: '12px 14px',
                              borderRadius: 12,
                              background: '#FFFBEB',
                              border: '1px solid #FDE68A',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 12,
                            }}
                          >
                            <div>
                              <div style={{ fontWeight: 700, fontSize: '0.86rem', color: '#1E293B' }}>
                                {pay.company_name || pay.company_id} · ₹{Number(pay.amount || 0).toLocaleString('en-IN')}
                              </div>
                              <div style={{ fontSize: '0.76rem', color: '#92400E', marginTop: 2 }}>
                                Ref: {pay.payment_reference} · {formatPlanLabel(pay.plan_code, pay.plan_name)}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setTab('payments')}
                              style={{
                                padding: '6px 12px',
                                borderRadius: 10,
                                border: 'none',
                                background: '#0E7490',
                                color: '#FFFFFF',
                                fontSize: '0.78rem',
                                fontWeight: 600,
                                cursor: 'pointer',
                                flexShrink: 0,
                              }}
                            >
                              Inspect
                            </button>
                          </div>
                        ))
                    )}

                    <div style={{ borderTop: '1px solid #F1F5F9', paddingTop: 12 }}>
                      <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#64748B', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                        Latest Governance Events
                      </div>
                      {auditLogs.slice(0, 3).map((log) => (
                        <div
                          key={log.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '7px 0',
                            borderBottom: '1px solid #F8FAFC',
                            fontSize: '0.8rem',
                            gap: 10,
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <span style={{ fontWeight: 600, color: '#1E293B' }}>{formatActionLabel(log.action)}</span>
                            <span style={{ color: '#64748B' }}> · {log.target_company_id || 'Platform'}</span>
                          </div>
                          <span style={{ color: '#94A3B8', fontSize: '0.74rem', flexShrink: 0 }}>
                            {formatDateTimeDDMMYYYY(log.created_at)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: COMPANIES */}
          {tab === 'companies' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div
                style={{
                  background: '#FFFFFF',
                  borderRadius: 16,
                  border: '1px solid #E7ECF3',
                  padding: '14px 18px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 12,
                  boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
                }}
              >
                <form onSubmit={handleSearchCompanies} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ position: 'relative' }}>
                    <Search size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: '#94A3B8' }} />
                    <input
                      value={companySearch}
                      onChange={(e) => setCompanySearch(e.target.value)}
                      placeholder="Search company ID, code, or name"
                      style={{
                        padding: '9px 12px 9px 36px',
                        borderRadius: 10,
                        border: '1px solid #E2E8F0',
                        minWidth: 280,
                        fontSize: '0.86rem',
                        color: '#1E293B',
                      }}
                    />
                  </div>
                  <select
                    value={companyStatusFilter}
                    onChange={async (e) => {
                      const nextStatus = e.target.value;
                      setCompanyStatusFilter(nextStatus);
                      try {
                        const list = await saasService.listCompanies(companySearch, nextStatus);
                        setCompanies(list);
                      } catch (err: any) {
                        showMsg('error', err?.message || 'Failed to filter companies.');
                      }
                    }}
                    style={{
                      padding: '9px 12px',
                      borderRadius: 10,
                      border: '1px solid #E2E8F0',
                      background: '#FFFFFF',
                      fontSize: '0.86rem',
                      color: '#1E293B',
                    }}
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="TRIAL_ALL">All Trial Companies</option>
                    <option value="ACTIVE">Active</option>
                    <option value="TRIAL_ACTIVE">Trial Active</option>
                    <option value="TRIAL_EXPIRING">Trial Expiring</option>
                    <option value="TRIAL_EXPIRED">Trial Expired</option>
                    <option value="GRACE_PERIOD">Grace Period</option>
                    <option value="SUSPENDED">Suspended</option>
                  </select>
                  <button
                    type="submit"
                    style={{
                      padding: '9px 16px',
                      borderRadius: 10,
                      border: '1px solid #E2E8F0',
                      background: '#F8FAFC',
                      color: '#1E293B',
                      fontWeight: 600,
                      fontSize: '0.84rem',
                      cursor: 'pointer',
                    }}
                  >
                    Filter
                  </button>
                </form>

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => openRegisterModal({ accessMode: 'TRIAL', planCode: 'STANDARD', trialDays: '3' })}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '10px 15px',
                      borderRadius: 12,
                      border: '1px solid #0E7490',
                      background: '#ECFEFF',
                      color: '#0E7490',
                      fontWeight: 600,
                      fontSize: '0.84rem',
                      cursor: 'pointer',
                    }}
                  >
                    <Clock size={15} /> Start Trial Company
                  </button>
                  <button
                    type="button"
                    onClick={() => openRegisterModal({ accessMode: 'PAID', planCode: 'STANDARD' })}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '10px 18px',
                      borderRadius: 12,
                      border: 'none',
                      background: '#0E7490',
                      color: '#FFFFFF',
                      fontWeight: 600,
                      fontSize: '0.86rem',
                      cursor: 'pointer',
                    }}
                  >
                    <Plus size={16} /> Register New Company
                  </button>
                </div>
              </div>

              <div
                style={{
                  background: '#FFFFFF',
                  borderRadius: 16,
                  border: '1px solid #E7ECF3',
                  overflow: 'hidden',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
                }}
              >
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
                    <thead>
                      <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B' }}>
                        <th style={{ padding: '14px 20px', fontWeight: 600 }}>Company</th>
                        <th style={{ padding: '14px 16px', fontWeight: 600 }}>Workspace ID / Code</th>
                        <th style={{ padding: '14px 16px', fontWeight: 600 }}>Subscription Plan</th>
                        <th style={{ padding: '14px 16px', fontWeight: 600 }}>Status</th>
                        <th style={{ padding: '14px 16px', fontWeight: 600 }}>Employee Seats</th>
                        <th style={{ padding: '14px 20px', fontWeight: 600, textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {companies.map((c) => {
                        const selected = selectedCompanyId === c.id;
                        const pct = c.maxEmployees ? Math.min(100, Math.round((c.activeEmployees / c.maxEmployees) * 100)) : 0;
                        return (
                          <tr
                            key={c.id}
                            style={{
                              borderBottom: '1px solid #E7ECF3',
                              background: selected ? '#ECFEFF' : '#FFFFFF',
                              borderLeft: selected ? '4px solid #0E7490' : '4px solid transparent',
                            }}
                          >
                            <td style={{ padding: '14px 20px', fontWeight: 600, color: '#1E293B' }}>
                              <div>
                                {c.name}
                                {c.isGrandfathered && (
                                  <span
                                    style={{
                                      marginLeft: 8,
                                      padding: '2px 9px',
                                      borderRadius: 9999,
                                      background: '#CFFAFE',
                                      color: '#0E7490',
                                      fontSize: '0.72rem',
                                      fontWeight: 700,
                                    }}
                                  >
                                    Grandfathered
                                  </span>
                                )}
                              </div>
                              {c.ceoEmail && (
                                <div style={{ fontSize: '0.75rem', fontWeight: 500, color: '#64748B', marginTop: 3 }}>
                                  CEO: {c.ceoEmail}
                                </div>
                              )}
                            </td>
                            <td style={{ padding: '14px 16px', color: '#64748B', fontFamily: 'monospace', fontSize: '0.82rem' }}>
                              {c.id} <span style={{ color: '#94A3B8' }}>({c.companyCode})</span>
                            </td>
                            <td style={{ padding: '14px 16px' }}>
                              <span
                                style={{
                                  padding: '3px 10px',
                                  borderRadius: 9999,
                                  background: c.planCode === 'CUSTOM' ? '#FEF3C7' : '#F1F5F9',
                                  color: c.planCode === 'CUSTOM' ? '#B45309' : '#334155',
                                  fontSize: '0.76rem',
                                  fontWeight: 600,
                                  display: 'inline-block',
                                }}
                              >
                                {formatPlanLabel(c.planCode)}
                              </span>
                              {(c.enabledModulesCount || 0) > 0 && (
                                <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: 4 }}>
                                  {c.enabledModulesCount} HRMS · {c.enabledIntegrationsCount || 0} Int
                                </div>
                              )}
                            </td>
                            <td style={{ padding: '14px 16px' }}>
                              <span
                                style={{
                                  ...getStatusBadgeStyle(c.subscriptionStatus),
                                  padding: '4px 10px',
                                  borderRadius: 9999,
                                  fontSize: '0.76rem',
                                  fontWeight: 600,
                                  display: 'inline-block',
                                }}
                              >
                                {formatStatusLabel(c.subscriptionStatus)}
                              </span>
                              <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: 4 }}>
                                {c.isGrandfathered
                                  ? 'No Expiry'
                                  : c.daysRemaining !== null && c.daysRemaining !== undefined
                                  ? c.daysRemaining >= 0
                                    ? `${c.daysRemaining}d remaining`
                                    : `Expired ${Math.abs(c.daysRemaining)}d ago`
                                  : '-'}
                              </div>
                            </td>
                            <td style={{ padding: '14px 16px', minWidth: 150 }}>
                              <div style={{ fontWeight: 600, color: '#1E293B', fontSize: '0.84rem' }}>
                                {c.activeEmployees} / {c.maxEmployees === null ? 'Unlimited' : c.maxEmployees}
                              </div>
                              {c.maxEmployees !== null && (
                                <div style={{ width: 110, height: 5, background: '#E2E8F0', borderRadius: 9999, marginTop: 5, overflow: 'hidden' }}>
                                  <div
                                    style={{
                                      width: `${pct}%`,
                                      height: '100%',
                                      background: pct >= 90 ? '#EF4444' : '#0E7490',
                                      borderRadius: 9999,
                                    }}
                                  />
                                </div>
                              )}
                            </td>
                            <td style={{ padding: '14px 20px', textAlign: 'right' }}>
                              <button
                                type="button"
                                onClick={() => void loadCompanyDetail(c.id)}
                                style={{
                                  padding: '7px 14px',
                                  borderRadius: 10,
                                  border: '1px solid #0E7490',
                                  background: selected ? '#0E7490' : '#FFFFFF',
                                  color: selected ? '#FFFFFF' : '#0E7490',
                                  fontWeight: 600,
                                  fontSize: '0.82rem',
                                  cursor: 'pointer',
                                }}
                              >
                                Manage
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Company Detail & Module Entitlement Drawer */}
              {companyDetail && (
                <div
                  style={{
                    background: '#FFFFFF',
                    borderRadius: 16,
                    border: '1px solid #CBD5E1',
                    padding: 24,
                    boxShadow: '0 4px 12px rgba(15,23,42,0.05)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 16, paddingBottom: 18, borderBottom: '1px solid #E7ECF3' }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 700 }}>{companyDetail.company.companyName}</h2>
                        <span
                          style={{
                            ...getStatusBadgeStyle(companyDetail.company.subscriptionStatus),
                            padding: '3px 10px',
                            borderRadius: 9999,
                            fontSize: '0.74rem',
                            fontWeight: 700,
                          }}
                        >
                          {formatStatusLabel(companyDetail.company.subscriptionStatus)}
                        </span>
                      </div>
                      <div style={{ color: '#64748B', fontSize: '0.83rem', marginTop: 6 }}>
                        Workspace ID: <strong>{companyDetail.company.companyId}</strong> · Plan: <strong>{formatPlanLabel(companyDetail.company.planCode)}</strong> · Active Employees: <strong>{companyDetail.usage.activeCount} / {companyDetail.usage.maxEmployees ?? 'Unlimited'}</strong>
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <button
                        type="button"
                        onClick={() => setEditingCompanyMeta((prev) => !prev)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '8px 12px',
                          borderRadius: 10,
                          border: '1px solid #CBD5E1',
                          background: editingCompanyMeta ? '#ECFEFF' : '#FFFFFF',
                          color: editingCompanyMeta ? '#0E7490' : '#334155',
                          cursor: 'pointer',
                          fontWeight: 600,
                          fontSize: '0.82rem',
                        }}
                      >
                        <Edit3 size={14} /> Edit Info
                      </button>
                      {!companyDetail.company.isGrandfathered && (
                        <>
                          <select
                            aria-label="Change Company Plan"
                            value={companyDetail.company.planCode}
                            onChange={async (e) => {
                              try {
                                await saasService.changeCompanyPlan(companyDetail.company.companyId, { planCode: e.target.value });
                                showMsg('success', `Plan updated to ${e.target.value}.`);
                                await loadCompanyDetail(companyDetail.company.companyId);
                                await loadAll();
                              } catch (err: any) {
                                showMsg('error', err?.message || 'Plan update failed.');
                              }
                            }}
                            style={{ padding: '8px 12px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.84rem' }}
                          >
                            {commercialPlans.map((p) => (
                              <option key={p.code} value={p.code}>
                                {p.name} ({p.maxEmployees ?? 'Custom'} emp)
                              </option>
                            ))}
                          </select>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 10, padding: '3px 6px' }}>
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label="Extend trial days"
                              value={customTrialExtendDays}
                              onChange={(e) => setCustomTrialExtendDays(e.target.value.replace(/[^\d]/g, ''))}
                              style={{ width: 42, padding: '4px 6px', borderRadius: 6, border: '1px solid #CBD5E1', fontSize: '0.8rem', textAlign: 'center' }}
                            />
                            <button
                              type="button"
                              onClick={async () => {
                                const days = Math.max(1, Number(customTrialExtendDays) || 3);
                                try {
                                  await saasService.extendTrial(companyDetail.company.companyId, {
                                    extraDays: days,
                                    reason: `Super Admin ${days}-day trial extension`,
                                  });
                                  showMsg('success', `Trial extended by ${days} day${days === 1 ? '' : 's'}.`);
                                  await loadCompanyDetail(companyDetail.company.companyId);
                                  await loadAll();
                                } catch (err: any) {
                                  showMsg('error', err?.message || 'Trial extension failed.');
                                }
                              }}
                              style={{ padding: '5px 10px', borderRadius: 8, border: 'none', background: '#0E7490', color: '#FFFFFF', cursor: 'pointer', fontWeight: 600, fontSize: '0.78rem' }}
                            >
                              +Extend Trial
                            </button>
                          </div>
                          {companyDetail.company.subscriptionStatus === 'SUSPENDED' || companyDetail.company.subscriptionStatus === 'TRIAL_EXPIRED' ? (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await saasService.reactivateCompany(companyDetail.company.companyId, 'Reactivated by Super Admin');
                                  showMsg('success', 'Company reactivated.');
                                  await loadCompanyDetail(companyDetail.company.companyId);
                                  await loadAll();
                                } catch (err: any) {
                                  showMsg('error', err?.message || 'Reactivation failed.');
                                }
                              }}
                              style={{ padding: '8px 14px', borderRadius: 10, border: 'none', background: '#16A34A', color: '#FFFFFF', cursor: 'pointer', fontWeight: 600, fontSize: '0.84rem' }}
                            >
                              Reactivate
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await saasService.suspendCompany(companyDetail.company.companyId, 'Suspended by Super Admin');
                                  showMsg('success', 'Company suspended (data preserved).');
                                  await loadCompanyDetail(companyDetail.company.companyId);
                                  await loadAll();
                                } catch (err: any) {
                                  showMsg('error', err?.message || 'Suspension failed.');
                                }
                              }}
                              style={{ padding: '8px 14px', borderRadius: 10, border: 'none', background: '#DC2626', color: '#FFFFFF', cursor: 'pointer', fontWeight: 600, fontSize: '0.84rem' }}
                            >
                              Suspend
                            </button>
                          )}
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCompanyId(null);
                          setCompanyDetail(null);
                        }}
                        aria-label="Close Company Details"
                        style={{
                          padding: 8,
                          borderRadius: 10,
                          border: '1px solid #E2E8F0',
                          background: '#F8FAFC',
                          color: '#64748B',
                          cursor: 'pointer',
                          display: 'inline-flex',
                        }}
                      >
                        <X size={16} />
                      </button>
                    </div>
                  </div>

                  {/* Inline Company Details & Seat Limit Override Controls */}
                  {editingCompanyMeta && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        try {
                          await saasService.updateCompanyDetails(companyDetail.company.companyId, {
                            name: companyMetaDraft.name,
                            displayName: companyMetaDraft.displayName,
                            timezone: companyMetaDraft.timezone,
                            currency: companyMetaDraft.currency,
                          });
                          showMsg('success', 'Company details updated.');
                          setEditingCompanyMeta(false);
                          await loadCompanyDetail(companyDetail.company.companyId);
                          await loadAll();
                        } catch (err: any) {
                          showMsg('error', err?.message || 'Failed to update company details.');
                        }
                      }}
                      style={{
                        marginTop: 16,
                        padding: 16,
                        borderRadius: 12,
                        background: '#F8FAFC',
                        border: '1px solid #E2E8F0',
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                        gap: 12,
                        alignItems: 'end',
                      }}
                    >
                      <label style={{ display: 'grid', gap: 4, fontSize: '0.78rem', fontWeight: 600, color: '#475569' }}>
                        Company Name
                        <input
                          required
                          value={companyMetaDraft.name}
                          onChange={(e) => setCompanyMetaDraft((prev) => ({ ...prev, name: e.target.value }))}
                          style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: '0.86rem' }}
                        />
                      </label>
                      <label style={{ display: 'grid', gap: 4, fontSize: '0.78rem', fontWeight: 600, color: '#475569' }}>
                        Display Name
                        <input
                          value={companyMetaDraft.displayName}
                          onChange={(e) => setCompanyMetaDraft((prev) => ({ ...prev, displayName: e.target.value }))}
                          style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: '0.86rem' }}
                        />
                      </label>
                      <label style={{ display: 'grid', gap: 4, fontSize: '0.78rem', fontWeight: 600, color: '#475569' }}>
                        Timezone
                        <input
                          value={companyMetaDraft.timezone}
                          onChange={(e) => setCompanyMetaDraft((prev) => ({ ...prev, timezone: e.target.value }))}
                          style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: '0.86rem' }}
                        />
                      </label>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="submit"
                          style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: '#0E7490', color: '#FFFFFF', fontWeight: 600, fontSize: '0.82rem', cursor: 'pointer' }}
                        >
                          Save Info
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingCompanyMeta(false)}
                          style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#475569', fontWeight: 600, fontSize: '0.82rem', cursor: 'pointer' }}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}

                  {!companyDetail.company.isGrandfathered && (
                    <div
                      style={{
                        marginTop: 16,
                        padding: '12px 16px',
                        borderRadius: 12,
                        background: '#F8FAFC',
                        border: '1px solid #E7ECF3',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 12,
                      }}
                    >
                      <div style={{ fontSize: '0.82rem', color: '#475569' }}>
                        <strong>Employee Seat Limit Override:</strong>{' '}
                        Current usage <strong>{companyDetail.usage.activeCount}</strong> /{' '}
                        <strong>{companyDetail.usage.maxEmployees ?? 'Unlimited'}</strong>
                        {companyDetail.company.trialEndAt && companyDetail.company.subscriptionStatus.startsWith('TRIAL_') && (
                          <span> · Trial ends {formatDateTimeDDMMYYYY(companyDetail.company.trialEndAt)}</span>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <input
                          type="text"
                          inputMode="numeric"
                          placeholder="Custom seat cap"
                          value={seatLimitDraft}
                          onChange={(e) => setSeatLimitDraft(e.target.value.replace(/[^\d]/g, ''))}
                          style={{ width: 128, padding: '7px 10px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: '0.82rem' }}
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            const val = seatLimitDraft.trim() === '' ? null : Number(seatLimitDraft.trim());
                            if (val !== null && (!Number.isInteger(val) || val < 1)) {
                              showMsg('error', 'Enter a positive integer for seat limit or leave blank for plan default.');
                              return;
                            }
                            try {
                              await saasService.setEmployeeLimitOverride(companyDetail.company.companyId, {
                                maxEmployeesOverride: val,
                                reason: val ? `Super Admin set custom seat cap to ${val}` : 'Super Admin cleared seat limit override',
                              });
                              showMsg('success', val ? `Employee seat limit updated to ${val}.` : 'Seat limit reset to plan default.');
                              await loadCompanyDetail(companyDetail.company.companyId);
                              await loadAll();
                            } catch (err: any) {
                              showMsg('error', err?.message || 'Failed to update seat limit.');
                            }
                          }}
                          style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #0E7490', background: '#FFFFFF', color: '#0E7490', fontWeight: 600, fontSize: '0.8rem', cursor: 'pointer' }}
                        >
                          Update Seat Cap
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Authorized Company Users (CEO, HR, Accounts, Employees) */}
                  <div style={{ marginTop: 20, paddingBottom: 18, borderBottom: '1px solid #E7ECF3' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <UserCheck size={16} color="#0E7490" />
                        <h3 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: '#1E293B' }}>
                          Company Login Members ({Array.isArray(companyDetail.members) ? companyDetail.members.length : 0})
                        </h3>
                      </div>
                      <span style={{ fontSize: '0.76rem', color: '#64748B' }}>
                        Scoped strictly to {companyDetail.company.companyName} ({companyDetail.company.companyId})
                      </span>
                    </div>
                    {Array.isArray(companyDetail.members) && companyDetail.members.length > 0 ? (
                      <div style={{ border: '1px solid #E7ECF3', borderRadius: 12, overflow: 'hidden' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                          <thead>
                            <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B' }}>
                              <th style={{ padding: '9px 14px', fontWeight: 600 }}>Name & Code</th>
                              <th style={{ padding: '9px 14px', fontWeight: 600 }}>Login Email</th>
                              <th style={{ padding: '9px 14px', fontWeight: 600 }}>Role</th>
                              <th style={{ padding: '9px 14px', fontWeight: 600 }}>Department</th>
                              <th style={{ padding: '9px 14px', fontWeight: 600 }}>Access</th>
                            </tr>
                          </thead>
                          <tbody>
                            {companyDetail.members.map((mem: any) => (
                              <tr key={mem.membershipId} style={{ borderBottom: '1px solid #F1F5F9' }}>
                                <td style={{ padding: '9px 14px', fontWeight: 600, color: '#1E293B' }}>
                                  {mem.fullName}{' '}
                                  {mem.employeeCode && <span style={{ color: '#94A3B8', fontWeight: 500 }}>({mem.employeeCode})</span>}
                                </td>
                                <td style={{ padding: '9px 14px', color: '#334155', fontFamily: 'monospace', fontSize: '0.79rem' }}>
                                  {mem.email}
                                </td>
                                <td style={{ padding: '9px 14px' }}>
                                  <span
                                    style={{
                                      padding: '2px 9px',
                                      borderRadius: 9999,
                                      fontSize: '0.72rem',
                                      fontWeight: 700,
                                      background: mem.roleKey === 'ceo' ? '#CFFAFE' : mem.roleKey === 'hr_admin' ? '#EDE9FE' : '#F1F5F9',
                                      color: mem.roleKey === 'ceo' ? '#0E7490' : mem.roleKey === 'hr_admin' ? '#6D28D9' : '#334155',
                                    }}
                                  >
                                    {mem.roleLabel}
                                  </span>
                                </td>
                                <td style={{ padding: '9px 14px', color: '#64748B' }}>{mem.department || '-'}</td>
                                <td style={{ padding: '9px 14px' }}>
                                  <span style={{ ...getStatusBadgeStyle(mem.status), padding: '2px 8px', borderRadius: 9999, fontSize: '0.71rem', fontWeight: 600 }}>
                                    {formatStatusLabel(mem.status)}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div style={{ padding: 12, borderRadius: 10, background: '#F8FAFC', color: '#64748B', fontSize: '0.82rem' }}>
                        No tenant login memberships recorded yet for this company.
                      </div>
                    )}
                  </div>

                  {/* Dynamic Module Plug-In / Plug-Out */}
                  <div style={{ marginTop: 20 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                      <div>
                        <h3 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 700 }}>Module Entitlements (Plug-In / Plug-Out)</h3>
                        <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: 2 }}>
                          Disabling a module hides navigation & blocks APIs without deleting historical data.
                        </div>
                      </div>
                      {!companyDetail.company.isGrandfathered && (
                        <button
                          type="button"
                          onClick={async () => {
                            await saasService.restoreModuleDefaults(companyDetail.company.companyId);
                            showMsg('success', 'Restored plan default modules.');
                            await loadCompanyDetail(companyDetail.company.companyId);
                          }}
                          style={{ padding: '7px 14px', borderRadius: 10, border: '1px solid #E2E8F0', background: '#FFFFFF', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600, color: '#334155' }}
                        >
                          Restore Plan Defaults
                        </button>
                      )}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                      <div>
                        <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 10 }}>
                          HRMS Modules ({(companyDetail.modules as CompanyModuleState[]).filter((m) => m.category !== 'Integrations' && m.isEnabled).length} / {(companyDetail.modules as CompanyModuleState[]).filter((m) => m.category !== 'Integrations').length} enabled)
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10 }}>
                          {(companyDetail.modules as CompanyModuleState[])
                            .filter((m) => m.category !== 'Integrations')
                            .map((m) => (
                              <label
                                key={m.moduleKey}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  padding: '11px 14px',
                                  borderRadius: 12,
                                  border: `1px solid ${m.isEnabled ? '#A5F3FC' : '#E7ECF3'}`,
                                  background: m.isEnabled ? '#ECFEFF' : '#F8FAFC',
                                  cursor: companyDetail.company.isGrandfathered || m.isCore ? 'not-allowed' : 'pointer',
                                }}
                              >
                                <div>
                                  <div style={{ fontSize: '0.84rem', fontWeight: 600, color: '#1E293B' }}>{m.displayName}</div>
                                  <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: 2 }}>
                                    {m.category} · {m.isCore ? 'Core Required' : m.source}
                                  </div>
                                </div>
                                <input
                                  type="checkbox"
                                  checked={m.isEnabled}
                                  disabled={companyDetail.company.isGrandfathered || m.isCore}
                                  onChange={() => void handleToggleModule(companyDetail.company.companyId, m)}
                                  style={{ accentColor: '#0E7490', width: 17, height: 17 }}
                                />
                              </label>
                            ))}
                        </div>
                      </div>

                      <div>
                        <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 10 }}>
                          Enterprise Integrations ({(companyDetail.modules as CompanyModuleState[]).filter((m) => m.category === 'Integrations' && m.isEnabled).length} / {(companyDetail.modules as CompanyModuleState[]).filter((m) => m.category === 'Integrations').length} enabled)
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 10 }}>
                          {(companyDetail.modules as CompanyModuleState[])
                            .filter((m) => m.category === 'Integrations')
                            .map((m) => (
                              <label
                                key={m.moduleKey}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  padding: '11px 14px',
                                  borderRadius: 12,
                                  border: `1px solid ${m.isEnabled ? '#A5F3FC' : '#E7ECF3'}`,
                                  background: m.isEnabled ? '#ECFEFF' : '#F8FAFC',
                                  cursor: companyDetail.company.isGrandfathered ? 'not-allowed' : 'pointer',
                                  gap: 10,
                                }}
                              >
                                <div>
                                  <div style={{ fontSize: '0.84rem', fontWeight: 600, color: '#1E293B' }}>{m.displayName}</div>
                                  <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: 2 }}>Integration · {m.source}</div>
                                </div>
                                <input
                                  type="checkbox"
                                  checked={m.isEnabled}
                                  disabled={companyDetail.company.isGrandfathered}
                                  onChange={() => void handleToggleModule(companyDetail.company.companyId, m)}
                                  style={{ accentColor: '#0E7490', width: 17, height: 17, flexShrink: 0 }}
                                />
                              </label>
                            ))}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: SUBSCRIPTION PLANS */}
          {tab === 'plans' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                <button
                  type="button"
                  onClick={() => {
                    const existingCustom = plans.find((p) => p.code === 'CUSTOM');
                    openPlanEditor(
                      existingCustom || {
                        code: 'CUSTOM',
                        name: 'Custom Enterprise Plan',
                        maxEmployees: 250,
                        monthlyPrice: 0,
                        annualPrice: 0,
                        defaultTrialDays: 3,
                        defaultGraceDays: 7,
                        isCustom: true,
                        modules: moduleCatalog.filter((m) => m.isCore).map((m) => m.moduleKey),
                      }
                    );
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '10px 18px',
                    borderRadius: 12,
                    border: 'none',
                    background: '#0E7490',
                    color: '#FFFFFF',
                    fontWeight: 600,
                    fontSize: '0.86rem',
                    cursor: 'pointer',
                  }}
                >
                  <Plus size={16} /> Configure Custom Plan
                </button>
              </div>

              {/* Balanced 4-Column Commercial Plan Grid with Equal-Height Cards & Bottom-Aligned Buttons */}
              <div className="saas-plans-grid">
                {commercialPlans.map((p) => {
                  const isFeatured = p.code === 'STANDARD';
                  return (
                    <div
                      key={p.id}
                      style={{
                        background: '#FFFFFF',
                        borderRadius: 16,
                        border: isFeatured ? '2px solid #0E7490' : '1px solid #E7ECF3',
                        padding: 22,
                        boxShadow: isFeatured ? '0 8px 20px -6px rgba(14,116,144,0.14)' : '0 1px 3px rgba(0,0,0,0.04)',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        gap: 16,
                      }}
                    >
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                          <span style={{ fontWeight: 700, fontSize: '1.05rem', color: '#1E293B' }}>{p.name}</span>
                          <span
                            style={{
                              fontSize: '0.7rem',
                              padding: '3px 9px',
                              borderRadius: 9999,
                              background: isFeatured ? '#0E7490' : '#ECFEFF',
                              color: isFeatured ? '#FFFFFF' : '#0E7490',
                              fontWeight: 700,
                              flexShrink: 0,
                            }}
                          >
                            {p.code}
                          </span>
                        </div>

                        <div style={{ marginTop: 14, paddingBottom: 14, borderBottom: '1px solid #F1F5F9' }}>
                          <div style={{ fontSize: '1.5rem', fontWeight: 700, color: '#1E293B' }}>
                            {p.monthlyPrice > 0 ? `₹${p.monthlyPrice.toLocaleString('en-IN')}` : p.code === 'CUSTOM' ? 'Custom' : '₹0'}
                            <span style={{ fontSize: '0.8rem', fontWeight: 500, color: '#64748B' }}> / mo</span>
                          </div>
                          <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: 3 }}>
                            Annual: <strong>₹{p.annualPrice.toLocaleString('en-IN')}</strong> / yr
                          </div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 14, fontSize: '0.78rem' }}>
                          <div style={{ background: '#F8FAFC', borderRadius: 10, padding: '8px 10px' }}>
                            <div style={{ color: '#64748B' }}>Max Employees</div>
                            <div style={{ fontWeight: 700, color: '#1E293B', marginTop: 2 }}>{p.maxEmployees ?? 'Custom'}</div>
                          </div>
                          <div style={{ background: '#F8FAFC', borderRadius: 10, padding: '8px 10px' }}>
                            <div style={{ color: '#64748B' }}>Trial / Grace</div>
                            <div style={{ fontWeight: 700, color: '#1E293B', marginTop: 2 }}>
                              {p.defaultTrialDays}d / {p.defaultGraceDays}d
                            </div>
                          </div>
                        </div>

                        <div style={{ marginTop: 14 }}>
                          {(() => {
                            const planHrmsMods = p.modules.filter((mk) => !isIntegrationKey(mk));
                            const planIntMods = p.modules.filter((mk) => isIntegrationKey(mk));
                            return (
                              <>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                  <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#475569' }}>
                                    HRMS Modules ({planHrmsMods.length})
                                  </span>
                                  <span
                                    style={{
                                      fontSize: '0.7rem',
                                      padding: '2px 8px',
                                      borderRadius: 9999,
                                      background: planIntMods.length > 0 ? '#FEF3C7' : '#F1F5F9',
                                      color: planIntMods.length > 0 ? '#B45309' : '#64748B',
                                      fontWeight: 700,
                                    }}
                                  >
                                    Integrations: {planIntMods.length}/{integrationCatalogModules.length || 8}
                                  </span>
                                </div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                  {planHrmsMods.slice(0, 5).map((mk) => (
                                    <span
                                      key={mk}
                                      style={{
                                        fontSize: '0.72rem',
                                        padding: '3px 8px',
                                        borderRadius: 8,
                                        background: '#F1F5F9',
                                        color: '#334155',
                                        fontWeight: 500,
                                      }}
                                    >
                                      {humanizeModule(mk)}
                                    </span>
                                  ))}
                                  {planHrmsMods.length > 5 && (
                                    <span
                                      style={{
                                        fontSize: '0.72rem',
                                        padding: '3px 8px',
                                        borderRadius: 8,
                                        background: '#ECFEFF',
                                        color: '#0E7490',
                                        fontWeight: 600,
                                      }}
                                    >
                                      +{planHrmsMods.length - 5} more
                                    </span>
                                  )}
                                </div>
                              </>
                            );
                          })()}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => openPlanEditor(p)}
                        style={{
                          width: '100%',
                          padding: '10px 14px',
                          borderRadius: 10,
                          border: isFeatured ? 'none' : '1px solid #0E7490',
                          background: isFeatured ? '#0E7490' : '#FFFFFF',
                          color: isFeatured ? '#FFFFFF' : '#0E7490',
                          fontWeight: 600,
                          fontSize: '0.84rem',
                          cursor: 'pointer',
                        }}
                      >
                        Edit Plan & Pricing
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* Dedicated Full-Width Horizontal Card for Grandfathered VRM Plan (No Orphan Card!) */}
              {grandfatheredPlan && (
                <div
                  style={{
                    background: '#FFFFFF',
                    borderRadius: 16,
                    border: '1px solid #A5F3FC',
                    padding: '18px 22px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 16,
                    boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    <div
                      style={{
                        width: 42,
                        height: 42,
                        borderRadius: 12,
                        background: '#ECFEFF',
                        color: '#0E7490',
                        display: 'grid',
                        placeItems: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <ShieldCheck size={20} />
                    </div>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 700, fontSize: '1rem', color: '#1E293B' }}>{grandfatheredPlan.name}</span>
                        <span style={{ fontSize: '0.7rem', padding: '3px 9px', borderRadius: 9999, background: '#CFFAFE', color: '#0E7490', fontWeight: 700 }}>
                          {grandfatheredPlan.code}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.82rem', color: '#64748B', marginTop: 3 }}>
                        Protected founding production tenant (VRM Structures · <code>company-a</code>). Exempt from seat limits, trial expiry, and auto-suspension.
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 18, alignItems: 'center', fontSize: '0.84rem' }}>
                    <div>
                      <div style={{ color: '#64748B', fontSize: '0.74rem' }}>Employees</div>
                      <div style={{ fontWeight: 700, color: '#1E293B' }}>Unlimited</div>
                    </div>
                    <div>
                      <div style={{ color: '#64748B', fontSize: '0.74rem' }}>HRMS Modules & Integrations</div>
                      <div style={{ fontWeight: 700, color: '#0E7490' }}>
                        {grandfatheredPlan.modules.filter((mk) => !isIntegrationKey(mk)).length} Modules · {grandfatheredPlan.modules.filter((mk) => isIntegrationKey(mk)).length} Integrations
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: PAYMENTS & RENEWALS */}
          {tab === 'payments' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 16 }}>
                <div style={{ background: '#FFFFFF', borderRadius: 16, border: '1px solid #E7ECF3', padding: '16px 20px' }}>
                  <div style={{ fontSize: '0.78rem', color: '#64748B', fontWeight: 600 }}>Pending Verification</div>
                  <div style={{ fontSize: '1.5rem', fontWeight: 700, color: '#B45309', marginTop: 6 }}>{pendingPaymentsCount}</div>
                </div>
                <div style={{ background: '#FFFFFF', borderRadius: 16, border: '1px solid #E7ECF3', padding: '16px 20px' }}>
                  <div style={{ fontSize: '0.78rem', color: '#64748B', fontWeight: 600 }}>Approved Renewals</div>
                  <div style={{ fontSize: '1.5rem', fontWeight: 700, color: '#15803D', marginTop: 6 }}>{approvedPaymentsCount}</div>
                </div>
                <div style={{ background: '#FFFFFF', borderRadius: 16, border: '1px solid #E7ECF3', padding: '16px 20px' }}>
                  <div style={{ fontSize: '0.78rem', color: '#64748B', fontWeight: 600 }}>Verified Revenue</div>
                  <div style={{ fontSize: '1.5rem', fontWeight: 700, color: '#1E293B', marginTop: 6 }}>
                    ₹{(metrics?.verifiedRevenue || 0).toLocaleString('en-IN')}
                  </div>
                </div>
              </div>

              <div
                style={{
                  background: '#FFFFFF',
                  borderRadius: 16,
                  border: '1px solid #E7ECF3',
                  overflow: 'hidden',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
                }}
              >
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
                    <thead>
                      <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B' }}>
                        <th style={{ padding: '14px 20px', fontWeight: 600 }}>Company</th>
                        <th style={{ padding: '14px 16px', fontWeight: 600 }}>Plan & Period</th>
                        <th style={{ padding: '14px 16px', fontWeight: 600 }}>Amount</th>
                        <th style={{ padding: '14px 16px', fontWeight: 600 }}>Payment Reference</th>
                        <th style={{ padding: '14px 16px', fontWeight: 600 }}>Submitted</th>
                        <th style={{ padding: '14px 16px', fontWeight: 600 }}>Status</th>
                        <th style={{ padding: '14px 20px', fontWeight: 600, textAlign: 'right' }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {payments.length === 0 ? (
                        <tr>
                          <td colSpan={7} style={{ padding: 28, textAlign: 'center', color: '#64748B' }}>
                            No renewal payments recorded yet.
                          </td>
                        </tr>
                      ) : (
                        payments.map((pay) => {
                          const planDisplay = formatPlanLabel(pay.plan_code, pay.plan_name);
                          const periodDisplay = formatActionLabel(pay.billing_period || 'MONTHLY');
                          return (
                            <tr key={pay.id} style={{ borderBottom: '1px solid #E7ECF3' }}>
                              <td style={{ padding: '14px 20px', fontWeight: 600, color: '#1E293B' }}>
                                {pay.company_name || pay.company_id}
                              </td>
                              <td style={{ padding: '14px 16px', color: '#334155' }}>
                                <span style={{ fontWeight: 600 }}>{planDisplay}</span>
                                <span style={{ color: '#64748B' }}> · {periodDisplay}</span>
                              </td>
                              <td style={{ padding: '14px 16px', fontWeight: 700, color: '#1E293B' }}>
                                ₹{Number(pay.amount || 0).toLocaleString('en-IN')}
                              </td>
                              <td style={{ padding: '14px 16px' }}>
                                <code style={{ background: '#F1F5F9', padding: '3px 8px', borderRadius: 6, fontSize: '0.8rem', color: '#334155' }}>
                                  {pay.payment_reference}
                                </code>
                              </td>
                              <td style={{ padding: '14px 16px', color: '#64748B', fontSize: '0.82rem' }}>
                                {formatDateTimeDDMMYYYY(pay.created_at || pay.payment_date)}
                              </td>
                              <td style={{ padding: '14px 16px' }}>
                                <span
                                  style={{
                                    ...getStatusBadgeStyle(pay.status),
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 5,
                                    padding: '4px 10px',
                                    borderRadius: 9999,
                                    fontSize: '0.76rem',
                                    fontWeight: 600,
                                  }}
                                >
                                  {pay.status === 'RENEWAL_APPROVED' ? (
                                    <CheckCircle2 size={13} />
                                  ) : pay.status === 'PAYMENT_REJECTED' ? (
                                    <XCircle size={13} />
                                  ) : (
                                    <Clock size={13} />
                                  )}
                                  {formatStatusLabel(pay.status)}
                                </span>
                              </td>
                              <td style={{ padding: '14px 20px', textAlign: 'right' }}>
                                {pay.status === 'PAYMENT_PENDING' ? (
                                  <div style={{ display: 'inline-flex', gap: 8 }}>
                                    <button
                                      type="button"
                                      onClick={() => void handleVerifyPayment(pay.id, 'VERIFY')}
                                      style={{
                                        padding: '7px 12px',
                                        borderRadius: 10,
                                        border: 'none',
                                        background: '#0E7490',
                                        color: '#FFFFFF',
                                        fontWeight: 600,
                                        fontSize: '0.8rem',
                                        cursor: 'pointer',
                                      }}
                                    >
                                      Verify & Reactivate
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleVerifyPayment(pay.id, 'REJECT')}
                                      style={{
                                        padding: '7px 12px',
                                        borderRadius: 10,
                                        border: '1px solid #FCA5A5',
                                        background: '#FFFFFF',
                                        color: '#DC2626',
                                        fontWeight: 600,
                                        fontSize: '0.8rem',
                                        cursor: 'pointer',
                                      }}
                                    >
                                      Reject
                                    </button>
                                  </div>
                                ) : (
                                  <span style={{ color: '#94A3B8', fontSize: '0.8rem' }}>Processed</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 5: AUDIT LOGS */}
          {tab === 'audit' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div
                style={{
                  background: '#FFFFFF',
                  borderRadius: 16,
                  border: '1px solid #E7ECF3',
                  padding: '14px 18px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 12,
                }}
              >
                <div style={{ position: 'relative' }}>
                  <Search size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: '#94A3B8' }} />
                  <input
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                    placeholder="Filter by actor, action, company, or reason"
                    style={{
                      padding: '9px 12px 9px 36px',
                      borderRadius: 10,
                      border: '1px solid #E2E8F0',
                      minWidth: 350,
                      fontSize: '0.86rem',
                    }}
                  />
                </div>
                <span style={{ fontSize: '0.82rem', color: '#64748B', fontWeight: 600 }}>
                  Showing {filteredAuditLogs.length} audit {filteredAuditLogs.length === 1 ? 'entry' : 'entries'}
                </span>
              </div>

              <div
                style={{
                  background: '#FFFFFF',
                  borderRadius: 16,
                  border: '1px solid #E7ECF3',
                  overflow: 'hidden',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
                }}
              >
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.86rem' }}>
                    <thead>
                      <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B' }}>
                        <th style={{ padding: '14px 20px', fontWeight: 600 }}>Timestamp</th>
                        <th style={{ padding: '14px 16px', fontWeight: 600 }}>Actor</th>
                        <th style={{ padding: '14px 16px', fontWeight: 600 }}>Action</th>
                        <th style={{ padding: '14px 16px', fontWeight: 600 }}>Target Company</th>
                        <th style={{ padding: '14px 20px', fontWeight: 600 }}>Reason / Notes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAuditLogs.length === 0 ? (
                        <tr>
                          <td colSpan={5} style={{ padding: 28, textAlign: 'center', color: '#64748B' }}>
                            No matching security audit entries.
                          </td>
                        </tr>
                      ) : (
                        filteredAuditLogs.map((log) => (
                          <tr key={log.id} style={{ borderBottom: '1px solid #E7ECF3' }}>
                            <td style={{ padding: '13px 20px', color: '#64748B', whiteSpace: 'nowrap' }}>
                              {formatDateTimeDDMMYYYY(log.created_at)}
                            </td>
                            <td style={{ padding: '13px 16px', fontWeight: 500, color: '#1E293B' }}>{log.actor_email}</td>
                            <td style={{ padding: '13px 16px' }}>
                              <span
                                style={{
                                  padding: '3px 10px',
                                  borderRadius: 9999,
                                  background: '#ECFEFF',
                                  color: '#0E7490',
                                  fontSize: '0.75rem',
                                  fontWeight: 700,
                                }}
                              >
                                {log.action}
                              </span>
                            </td>
                            <td style={{ padding: '13px 16px' }}>
                              {log.target_company_id ? (
                                <code style={{ background: '#F1F5F9', padding: '3px 8px', borderRadius: 6, fontSize: '0.8rem', color: '#334155' }}>
                                  {log.target_company_id}
                                </code>
                              ) : (
                                <span style={{ color: '#94A3B8' }}>Platform</span>
                              )}
                            </td>
                            <td style={{ padding: '13px 20px', color: '#475569' }}>{log.reason || '-'}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Register New Company Modal — Full Custom Plan, Minimal Free Trial & Dedicated Company CEO Onboarding */}
      {showRegisterModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.52)', display: 'grid', placeItems: 'center', zIndex: 50, padding: 16 }}>
          <form
            autoComplete="off"
            onSubmit={handleRegisterCompany}
            style={{
              background: '#FFFFFF',
              borderRadius: 20,
              width: '100%',
              maxWidth: 800,
              maxHeight: '92vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 24px 38px -8px rgba(15,23,42,0.18)',
            }}
          >
            {/* Hidden anti-autofill decoys so Chrome/Brave never injects saved Super Admin email/password */}
            <input type="text" name="prevent_autofill_user" tabIndex={-1} aria-hidden="true" autoComplete="username" style={{ position: 'absolute', opacity: 0, width: 0, height: 0, pointerEvents: 'none' }} />
            <input type="password" name="prevent_autofill_pass" tabIndex={-1} aria-hidden="true" autoComplete="current-password" style={{ position: 'absolute', opacity: 0, width: 0, height: 0, pointerEvents: 'none' }} />

            {/* Sticky Modal Header */}
            <div style={{ padding: '20px 24px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.18rem', fontWeight: 700, color: '#1E293B' }}>Register New Company</h3>
                <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: 2 }}>
                  Create an isolated tenant workspace with its own subscription plan, minimal free trial, custom modules, and dedicated CEO login.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowRegisterModal(false)}
                aria-label="Close Register Company Modal"
                style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 10, padding: 6, cursor: 'pointer', color: '#64748B', display: 'inline-flex' }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Scrollable Body */}
            <div style={{ padding: '20px 24px', overflowY: 'auto', display: 'grid', gap: 20 }}>
              {/* SECTION 1: Company Identity */}
              <div style={{ display: 'grid', gap: 12 }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0E7490', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  1. Company Identity
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.6fr', gap: 12 }}>
                  <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                    Company Code *
                    <input
                      required
                      name="new_company_code"
                      autoComplete="off"
                      placeholder="e.g. NOVA, ACME"
                      value={regForm.companyCode}
                      onChange={(e) => setRegForm((prev) => ({ ...prev, companyCode: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '') }))}
                      style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.88rem', fontWeight: 600, color: '#1E293B' }}
                    />
                  </label>
                  <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                    Company Name *
                    <input
                      required
                      name="new_company_name"
                      autoComplete="off"
                      placeholder="e.g. Nova Tech Private Limited"
                      value={regForm.name}
                      onChange={(e) => setRegForm((prev) => ({ ...prev, name: e.target.value }))}
                      style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.88rem', color: '#1E293B' }}
                    />
                  </label>
                </div>
              </div>

              {/* SECTION 2: Access Mode (Free Trial vs Paid) & Subscription Plan */}
              <div style={{ borderTop: '1px solid #E7ECF3', paddingTop: 18, display: 'grid', gap: 14 }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0E7490', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  2. Free Trial or Paid Subscription Plan
                </div>

                {/* Standalone Free Trial vs Paid Active Toggle */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <button
                    type="button"
                    onClick={() => setRegForm((prev) => ({ ...prev, accessMode: 'TRIAL' }))}
                    style={{
                      textAlign: 'left',
                      padding: '12px 14px',
                      borderRadius: 12,
                      border: regForm.accessMode === 'TRIAL' ? '2px solid #0E7490' : '1px solid #E2E8F0',
                      background: regForm.accessMode === 'TRIAL' ? '#ECFEFF' : '#FFFFFF',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 700, fontSize: '0.88rem', color: '#1E293B' }}>
                      <Clock size={16} color="#0E7490" /> Free Trial (Minimal Days)
                    </div>
                    <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: 3 }}>
                      Separate trial company with short configurable evaluation window (1, 3, 5, 7, 14, 30 or custom days).
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRegForm((prev) => ({ ...prev, accessMode: 'PAID' }))}
                    style={{
                      textAlign: 'left',
                      padding: '12px 14px',
                      borderRadius: 12,
                      border: regForm.accessMode === 'PAID' ? '2px solid #0E7490' : '1px solid #E2E8F0',
                      background: regForm.accessMode === 'PAID' ? '#ECFEFF' : '#FFFFFF',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 700, fontSize: '0.88rem', color: '#1E293B' }}>
                      <CheckCircle2 size={16} color="#16A34A" /> Paid Active Subscription
                    </div>
                    <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: 3 }}>
                      Activate directly on a Monthly, Annual, or Custom duration commercial billing cycle.
                    </div>
                  </button>
                </div>

                {/* Trial Minimal Days Presets OR Paid Billing Cycle */}
                {regForm.accessMode === 'TRIAL' ? (
                  <div style={{ padding: '12px 14px', borderRadius: 12, background: '#F8FAFC', border: '1px solid #E7ECF3', display: 'grid', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                      <div style={{ fontSize: '0.8rem', fontWeight: 600, color: '#334155' }}>
                        Trial Duration (Minimal Days)
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                        {['1', '3', '5', '7', '14', '30'].map((d) => {
                          const active = regForm.trialDays === d;
                          return (
                            <button
                              key={d}
                              type="button"
                              onClick={() => setRegForm((prev) => ({ ...prev, trialDays: d }))}
                              style={{
                                padding: '5px 10px',
                                borderRadius: 8,
                                border: active ? '1px solid #0E7490' : '1px solid #CBD5E1',
                                background: active ? '#0E7490' : '#FFFFFF',
                                color: active ? '#FFFFFF' : '#334155',
                                fontSize: '0.76rem',
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              {d} {d === '1' ? 'Day' : 'Days'}
                            </button>
                          );
                        })}
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginLeft: 4 }}>
                          <span style={{ fontSize: '0.76rem', color: '#64748B' }}>Custom:</span>
                          <input
                            type="text"
                            inputMode="numeric"
                            aria-label="Custom Trial Days"
                            placeholder="3"
                            value={regForm.trialDays}
                            onChange={(e) => setRegForm((prev) => ({ ...prev, trialDays: e.target.value.replace(/[^\d]/g, '') }))}
                            style={{ width: 58, padding: '5px 8px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: '0.8rem', fontWeight: 600, textAlign: 'center' }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: regForm.billingCycle === 'CUSTOM' ? '1fr 1fr' : '1fr', gap: 12 }}>
                    <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                      Billing Period
                      <select
                        value={regForm.billingCycle}
                        onChange={(e) => setRegForm((prev) => ({ ...prev, billingCycle: e.target.value as 'MONTHLY' | 'ANNUAL' | 'CUSTOM' }))}
                        style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.86rem' }}
                      >
                        <option value="MONTHLY">Monthly (30 Days)</option>
                        <option value="ANNUAL">Annual (365 Days)</option>
                        <option value="CUSTOM">Custom Duration</option>
                      </select>
                    </label>
                    {regForm.billingCycle === 'CUSTOM' && (
                      <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                        Custom Duration (Days)
                        <input
                          type="text"
                          inputMode="numeric"
                          placeholder="e.g. 90"
                          value={regForm.durationDays}
                          onChange={(e) => setRegForm((prev) => ({ ...prev, durationDays: e.target.value.replace(/[^\d]/g, '') }))}
                          style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.86rem' }}
                        />
                      </label>
                    )}
                  </div>
                )}

                {/* Subscription Plan Selector */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
                  {commercialPlans.map((p) => {
                    const selected = regForm.planCode === p.code;
                    const hrmsCount = p.modules.filter((mk) => !isIntegrationKey(mk)).length;
                    const intCount = p.modules.filter((mk) => isIntegrationKey(mk)).length;
                    return (
                      <button
                        key={p.code}
                        type="button"
                        onClick={() => handleRegPlanChange(p.code)}
                        style={{
                          textAlign: 'left',
                          padding: '11px 12px',
                          borderRadius: 12,
                          border: selected ? '2px solid #0E7490' : '1px solid #E2E8F0',
                          background: selected ? '#ECFEFF' : '#FFFFFF',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#1E293B' }}>{p.name}</div>
                        <div style={{ fontSize: '0.73rem', color: '#0E7490', fontWeight: 600, marginTop: 3 }}>
                          {p.code === 'CUSTOM' ? 'Custom Seats & Modules' : `Max ${p.maxEmployees ?? 'Custom'} emp`}
                        </div>
                        <div style={{ fontSize: '0.7rem', color: '#64748B', marginTop: 2 }}>
                          {p.code === 'CUSTOM' ? 'Pick exact modules' : `${hrmsCount} HRMS · ${intCount} Int`}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Custom Employee Count, Custom Price & Module Selector (Automatic for CUSTOM plan, optional toggle for Trial/Other plans) */}
                {regForm.planCode !== 'CUSTOM' && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.8rem', fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={regForm.customizeModules}
                      onChange={(e) => setRegForm((prev) => ({ ...prev, customizeModules: e.target.checked }))}
                      style={{ accentColor: '#0E7490', width: 15, height: 15 }}
                    />
                    Customize Employee Limit or Modules / Integrations for this company
                  </label>
                )}

                {(regForm.planCode === 'CUSTOM' || regForm.customizeModules) && (
                  <div style={{ padding: 16, borderRadius: 14, background: '#F8FAFC', border: '1px solid #BAE6FD', display: 'grid', gap: 14 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                      <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#0E7490' }}>
                        {regForm.planCode === 'CUSTOM' ? 'Custom Plan Configuration (Seats, Price, Modules & Integrations)' : 'Company-Specific Overrides'}
                      </div>
                      <span style={{ fontSize: '0.74rem', color: '#475569', fontWeight: 600 }}>
                        {regForm.selectedModules.filter((k) => !isIntegrationKey(k)).length} HRMS · {regForm.selectedModules.filter((k) => isIntegrationKey(k)).length} Integrations
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <label style={{ display: 'grid', gap: 5, fontSize: '0.78rem', fontWeight: 600, color: '#475569' }}>
                        Max Active Employees {regForm.planCode === 'CUSTOM' ? '*' : '(optional override)'}
                        <input
                          type="text"
                          inputMode="numeric"
                          required={regForm.planCode === 'CUSTOM'}
                          placeholder="e.g. 25, 75, 150"
                          value={regForm.customMaxEmployees}
                          onChange={(e) => setRegForm((prev) => ({ ...prev, customMaxEmployees: e.target.value.replace(/[^\d]/g, '') }))}
                          style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.88rem', fontWeight: 600 }}
                        />
                      </label>
                      <label style={{ display: 'grid', gap: 5, fontSize: '0.78rem', fontWeight: 600, color: '#475569' }}>
                        Custom Agreed Price (₹) (optional)
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="e.g. 7999"
                          value={regForm.customPrice}
                          onChange={(e) => {
                            const clean = e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
                            setRegForm((prev) => ({ ...prev, customPrice: clean }));
                          }}
                          style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.88rem', fontWeight: 600 }}
                        />
                      </label>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <input
                        type="text"
                        placeholder="Search HRMS modules or integrations..."
                        value={regModuleSearch}
                        onChange={(e) => setRegModuleSearch(e.target.value)}
                        style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.8rem', minWidth: 220 }}
                      />
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          onClick={() =>
                            setRegForm((prev) => ({
                              ...prev,
                              selectedModules: Array.from(new Set([...prev.selectedModules, ...hrmsCatalogModules.map((m) => String(m.moduleKey))])),
                            }))
                          }
                          style={{ padding: '5px 10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.74rem', fontWeight: 600, color: '#0E7490', cursor: 'pointer' }}
                        >
                          All HRMS
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setRegForm((prev) => ({
                              ...prev,
                              selectedModules: Array.from(
                                new Set([
                                  ...prev.selectedModules.filter((k) => isIntegrationKey(k)),
                                  ...hrmsCatalogModules.filter((m) => m.isCore).map((m) => String(m.moduleKey)),
                                ])
                              ),
                            }))
                          }
                          style={{ padding: '5px 10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.74rem', fontWeight: 600, color: '#64748B', cursor: 'pointer' }}
                        >
                          Core Only
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setRegForm((prev) => ({
                              ...prev,
                              selectedModules: Array.from(new Set([...prev.selectedModules, ...integrationCatalogModules.map((m) => String(m.moduleKey))])),
                            }))
                          }
                          style={{ padding: '5px 10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.74rem', fontWeight: 600, color: '#B45309', cursor: 'pointer' }}
                        >
                          All 8 Integrations
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setRegForm((prev) => ({
                              ...prev,
                              selectedModules: prev.selectedModules.filter((k) => !isIntegrationKey(k)),
                            }))
                          }
                          style={{ padding: '5px 10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.74rem', fontWeight: 600, color: '#64748B', cursor: 'pointer' }}
                        >
                          No Integrations
                        </button>
                      </div>
                    </div>

                    {/* HRMS Modules Grid */}
                    <div>
                      <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginBottom: 6 }}>
                        HRMS Modules ({regForm.selectedModules.filter((k) => !isIntegrationKey(k)).length} / {hrmsCatalogModules.length})
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6, maxHeight: 210, overflowY: 'auto', paddingRight: 4 }}>
                        {hrmsCatalogModules
                          .filter((m) => {
                            const q = regModuleSearch.trim().toLowerCase();
                            if (!q) return true;
                            return `${m.displayName || ''} ${m.moduleKey || ''} ${m.category || ''}`.toLowerCase().includes(q);
                          })
                          .map((m) => {
                            const key = String(m.moduleKey);
                            const checked = regForm.selectedModules.includes(key) || Boolean(m.isCore);
                            return (
                              <label
                                key={key}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  padding: '7px 10px',
                                  borderRadius: 9,
                                  border: `1px solid ${checked ? '#7DD3FC' : '#E2E8F0'}`,
                                  background: checked ? '#FFFFFF' : '#F1F5F9',
                                  cursor: m.isCore ? 'not-allowed' : 'pointer',
                                  gap: 8,
                                }}
                              >
                                <span style={{ fontSize: '0.79rem', fontWeight: 600, color: '#1E293B' }}>
                                  {m.displayName} {m.isCore && <span style={{ fontSize: '0.65rem', color: '#0E7490' }}>(Core)</span>}
                                </span>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={Boolean(m.isCore)}
                                  onChange={() => toggleRegModule(key, Boolean(m.isCore))}
                                  style={{ accentColor: '#0E7490', width: 15, height: 15, flexShrink: 0 }}
                                />
                              </label>
                            );
                          })}
                      </div>
                    </div>

                    {/* 8 Enterprise Integrations Grid */}
                    <div>
                      <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginBottom: 6 }}>
                        Enterprise Integrations ({regForm.selectedModules.filter((k) => isIntegrationKey(k)).length} / {integrationCatalogModules.length})
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
                        {integrationCatalogModules
                          .filter((m) => {
                            const q = regModuleSearch.trim().toLowerCase();
                            if (!q) return true;
                            return `${m.displayName || ''} ${m.moduleKey || ''}`.toLowerCase().includes(q);
                          })
                          .map((m) => {
                            const key = String(m.moduleKey);
                            const checked = regForm.selectedModules.includes(key);
                            return (
                              <label
                                key={key}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  padding: '7px 10px',
                                  borderRadius: 9,
                                  border: `1px solid ${checked ? '#FCD34D' : '#E2E8F0'}`,
                                  background: checked ? '#FFFBEB' : '#F1F5F9',
                                  cursor: 'pointer',
                                  gap: 8,
                                }}
                              >
                                <span style={{ fontSize: '0.77rem', fontWeight: 600, color: '#1E293B' }}>{m.displayName}</span>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleRegModule(key, false)}
                                  style={{ accentColor: '#0E7490', width: 15, height: 15, flexShrink: 0 }}
                                />
                              </label>
                            );
                          })}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* SECTION 3: Dedicated Company CEO Account (Zero Autofill, Company-Scoped Only) */}
              <div style={{ borderTop: '1px solid #E7ECF3', paddingTop: 18, display: 'grid', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.78rem', fontWeight: 700, color: '#0E7490', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    <KeyRound size={14} /> 3. Initial Company CEO Login (Dedicated to This Company)
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      onClick={() => {
                        const pwd = generateStrongCeoPassword();
                        setRegForm((prev) => ({ ...prev, adminPassword: pwd }));
                        setShowRegPassword(true);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '5px 10px',
                        borderRadius: 8,
                        border: '1px solid #CBD5E1',
                        background: '#FFFFFF',
                        color: '#0E7490',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      <Sparkles size={13} /> Generate Secure Password
                    </button>
                    {regForm.adminEmail && regForm.adminPassword && (
                      <button
                        type="button"
                        onClick={() => {
                          const text = `Company: ${regForm.name || regForm.companyCode}\nCEO Email: ${regForm.adminEmail}\nPassword: ${regForm.adminPassword}`;
                          void navigator.clipboard?.writeText(text);
                          showMsg('success', 'CEO onboarding credentials copied to clipboard.');
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '5px 10px',
                          borderRadius: 8,
                          border: '1px solid #CBD5E1',
                          background: '#FFFFFF',
                          color: '#334155',
                          fontSize: '0.75rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        <Copy size={13} /> Copy Credentials
                      </button>
                    )}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr 1.2fr', gap: 12 }}>
                  <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                    CEO Full Name *
                    <input
                      required
                      name="tenant_ceo_fullname"
                      autoComplete="off"
                      placeholder="e.g. Rajesh Kumar"
                      value={regForm.adminName}
                      onChange={(e) => setRegForm((prev) => ({ ...prev, adminName: e.target.value }))}
                      style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.86rem', color: '#1E293B' }}
                    />
                  </label>
                  <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                    CEO Login Email *
                    <input
                      required
                      type="email"
                      name="tenant_ceo_contact_addr"
                      autoComplete="off"
                      placeholder="ceo@newcompany.com"
                      value={regForm.adminEmail}
                      onChange={(e) => setRegForm((prev) => ({ ...prev, adminEmail: e.target.value }))}
                      style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.86rem', color: '#1E293B' }}
                    />
                  </label>
                  <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                    CEO Initial Password * (min 8 chars)
                    <div style={{ position: 'relative' }}>
                      <input
                        required
                        minLength={8}
                        type={showRegPassword ? 'text' : 'password'}
                        name="tenant_ceo_onboard_secret"
                        autoComplete="new-password"
                        placeholder="Min 8 characters"
                        value={regForm.adminPassword}
                        onChange={(e) => setRegForm((prev) => ({ ...prev, adminPassword: e.target.value }))}
                        style={{ width: '100%', boxSizing: 'border-box', padding: '10px 36px 10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.86rem', color: '#1E293B' }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowRegPassword((s) => !s)}
                        aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                        style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: '#64748B', display: 'inline-flex' }}
                      >
                        {showRegPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                  </label>
                </div>

                <div style={{ padding: '10px 12px', borderRadius: 10, background: '#ECFEFF', border: '1px solid #CFFAFE', fontSize: '0.76rem', color: '#0E7490', lineHeight: 1.45 }}>
                  <strong>Strict Company Isolation:</strong> This CEO logs into <strong>{regForm.name || 'this company'}</strong> only, can add HR Managers, Accounts, and Employees inside this company, and HR can add Employees inside this company only. VRM Structures and other companies remain completely isolated.
                </div>
              </div>
            </div>

            {/* Sticky Footer */}
            <div style={{ padding: '16px 24px', borderTop: '1px solid #E7ECF3', background: '#F8FAFC', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div style={{ fontSize: '0.8rem', color: '#475569' }}>
                <strong>{formatPlanLabel(regForm.planCode)}</strong> ·{' '}
                {regForm.accessMode === 'TRIAL' ? `${regForm.trialDays || 3}-Day Free Trial` : `${regForm.billingCycle} Active`} ·{' '}
                <strong>
                  {regForm.customMaxEmployees
                    ? `${regForm.customMaxEmployees} seats`
                    : commercialPlans.find((p) => p.code === regForm.planCode)?.maxEmployees
                    ? `${commercialPlans.find((p) => p.code === regForm.planCode)?.maxEmployees} seats`
                    : 'Custom seats'}
                </strong>
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => setShowRegisterModal(false)}
                  style={{ padding: '9px 16px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, cursor: 'pointer', color: '#334155' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  style={{ padding: '9px 20px', borderRadius: 10, border: 'none', background: '#0E7490', color: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}
                >
                  {loading ? 'Registering…' : regForm.accessMode === 'TRIAL' ? 'Register Trial Company' : 'Register Company'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Edit Plan Modal — Pricing, Limits, Trial/Grace & Module Selector */}
      {editingPlan && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', display: 'grid', placeItems: 'center', zIndex: 50, padding: 16 }}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const parsedMonthly = planForm.monthlyPrice.trim() === '' ? 0 : Number(planForm.monthlyPrice);
                const parsedAnnual = planForm.annualPrice.trim() === '' ? 0 : Number(planForm.annualPrice);
                const parsedMax = planForm.maxEmployees.trim() === '' ? null : Number(planForm.maxEmployees);
                const parsedTrial = planForm.defaultTrialDays.trim() === '' ? 3 : Number(planForm.defaultTrialDays);
                const parsedGrace = planForm.defaultGraceDays.trim() === '' ? 7 : Number(planForm.defaultGraceDays);

                if (Number.isNaN(parsedMonthly) || parsedMonthly < 0 || Number.isNaN(parsedAnnual) || parsedAnnual < 0) {
                  showMsg('error', 'Please enter valid non-negative Monthly and Annual amounts.');
                  return;
                }

                await saasService.upsertPlan({
                  ...editingPlan,
                  name: planForm.name.trim(),
                  maxEmployees: parsedMax !== null && !Number.isNaN(parsedMax) && parsedMax > 0 ? parsedMax : null,
                  monthlyPrice: parsedMonthly,
                  annualPrice: parsedAnnual,
                  defaultTrialDays: Number.isNaN(parsedTrial) ? 3 : Math.max(0, parsedTrial),
                  defaultGraceDays: Number.isNaN(parsedGrace) ? 7 : Math.max(0, parsedGrace),
                  moduleKeys: planForm.modules,
                });
                setEditingPlan(null);
                showMsg('success', `Plan "${editingPlan.code}" saved with ${planForm.modules.length} modules.`);
                await loadAll();
              } catch (err: any) {
                showMsg('error', err?.message || 'Failed to save plan.');
              }
            }}
            style={{
              background: '#FFFFFF',
              borderRadius: 20,
              width: '100%',
              maxWidth: 760,
              maxHeight: '90vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.14)',
            }}
          >
            {/* Modal Header */}
            <div style={{ padding: '20px 24px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 700, color: '#1E293B' }}>
                  Edit Plan: {editingPlan.code}
                </h3>
                <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: 2 }}>
                  Configure pricing amounts, employee seat cap, trial/grace days, and included HRMS modules.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingPlan(null)}
                aria-label="Close Plan Modal"
                style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 10, padding: 6, cursor: 'pointer', color: '#64748B', display: 'inline-flex' }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Scrollable Body */}
            <div style={{ padding: '20px 24px', overflowY: 'auto', display: 'grid', gap: 16 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: 14 }}>
                <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                  Plan Name *
                  <input
                    required
                    placeholder="Plan Name"
                    value={planForm.name}
                    onChange={(e) => setPlanForm((prev) => ({ ...prev, name: e.target.value }))}
                    style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.9rem', color: '#1E293B' }}
                  />
                </label>
                <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                  Max Active Employees (blank = Unlimited)
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="e.g. 50, 100, 200"
                    value={planForm.maxEmployees}
                    onChange={(e) => setPlanForm((prev) => ({ ...prev, maxEmployees: e.target.value.replace(/[^\d]/g, '') }))}
                    style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.9rem', color: '#1E293B' }}
                  />
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
                <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                  Monthly Amount (₹)
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="e.g. 4999"
                    value={planForm.monthlyPrice}
                    onChange={(e) => {
                      const clean = e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
                      setPlanForm((prev) => ({ ...prev, monthlyPrice: clean }));
                    }}
                    style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.92rem', fontWeight: 600, color: '#1E293B' }}
                  />
                </label>
                <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                  Annual Amount (₹)
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="e.g. 49999"
                    value={planForm.annualPrice}
                    onChange={(e) => {
                      const clean = e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
                      setPlanForm((prev) => ({ ...prev, annualPrice: clean }));
                    }}
                    style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.92rem', fontWeight: 600, color: '#1E293B' }}
                  />
                </label>
                <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                  Trial Days
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="3"
                    value={planForm.defaultTrialDays}
                    onChange={(e) => setPlanForm((prev) => ({ ...prev, defaultTrialDays: e.target.value.replace(/[^\d]/g, '') }))}
                    style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.9rem', color: '#1E293B' }}
                  />
                </label>
                <label style={{ display: 'grid', gap: 5, fontSize: '0.8rem', fontWeight: 600, color: '#475569' }}>
                  Grace Days
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="7"
                    value={planForm.defaultGraceDays}
                    onChange={(e) => setPlanForm((prev) => ({ ...prev, defaultGraceDays: e.target.value.replace(/[^\d]/g, '') }))}
                    style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: '0.9rem', color: '#1E293B' }}
                  />
                </label>
              </div>

              {/* Included HRMS Modules & 8 Enterprise Integrations Picker */}
              <div style={{ borderTop: '1px solid #E7ECF3', paddingTop: 16, display: 'grid', gap: 18 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                  <div>
                    <div style={{ fontSize: '0.92rem', fontWeight: 700, color: '#1E293B' }}>
                      HRMS Modules ({planForm.modules.filter((mk) => !isIntegrationKey(mk)).length} / {hrmsCatalogModules.length} selected)
                    </div>
                    <div style={{ fontSize: '0.75rem', color: '#64748B', marginTop: 2 }}>
                      Only real BUSINZ HRMS modules are listed. Core modules stay enabled automatically.
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      placeholder="Search modules or integrations..."
                      value={planModuleSearch}
                      onChange={(e) => setPlanModuleSearch(e.target.value)}
                      style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: '0.8rem', width: 200 }}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setPlanForm((prev) => ({
                          ...prev,
                          modules: Array.from(new Set([...prev.modules, ...hrmsCatalogModules.map((m) => String(m.moduleKey))])),
                        }))
                      }
                      style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.76rem', fontWeight: 600, color: '#0E7490', cursor: 'pointer' }}
                    >
                      Select All HRMS
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setPlanForm((prev) => ({
                          ...prev,
                          modules: Array.from(
                            new Set([
                              ...prev.modules.filter((k) => isIntegrationKey(k)),
                              ...hrmsCatalogModules.filter((m) => m.isCore).map((m) => String(m.moduleKey)),
                            ])
                          ),
                        }))
                      }
                      style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.76rem', fontWeight: 600, color: '#64748B', cursor: 'pointer' }}
                    >
                      Core Only
                    </button>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                  {hrmsCatalogModules
                    .filter((m) => {
                      const q = planModuleSearch.trim().toLowerCase();
                      if (!q) return true;
                      return `${m.displayName || ''} ${m.moduleKey || ''} ${m.category || ''}`.toLowerCase().includes(q);
                    })
                    .map((m) => {
                      const key = String(m.moduleKey);
                      const checked = planForm.modules.includes(key) || Boolean(m.isCore);
                      return (
                        <label
                          key={key}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '9px 12px',
                            borderRadius: 10,
                            border: `1px solid ${checked ? '#A5F3FC' : '#E7ECF3'}`,
                            background: checked ? '#ECFEFF' : '#F8FAFC',
                            cursor: m.isCore ? 'not-allowed' : 'pointer',
                            gap: 10,
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: '0.82rem', fontWeight: 600, color: '#1E293B', display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span>{m.displayName || humanizeModule(key)}</span>
                              {m.isCore && (
                                <span style={{ fontSize: '0.66rem', padding: '1px 6px', borderRadius: 9999, background: '#CFFAFE', color: '#0E7490', fontWeight: 700 }}>
                                  Core
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: '0.71rem', color: '#64748B', marginTop: 1 }}>{m.category || 'HRMS'}</div>
                          </div>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={Boolean(m.isCore)}
                            onChange={() => togglePlanDraftModule(key, Boolean(m.isCore))}
                            style={{ accentColor: '#0E7490', width: 16, height: 16, flexShrink: 0 }}
                          />
                        </label>
                      );
                    })}
                </div>

                {/* 8 Enterprise Integrations Section */}
                <div style={{ borderTop: '1px solid #E7ECF3', paddingTop: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
                    <div>
                      <div style={{ fontSize: '0.92rem', fontWeight: 700, color: '#1E293B' }}>
                        Enterprise Integrations ({planForm.modules.filter((mk) => isIntegrationKey(mk)).length} / {integrationCatalogModules.length} selected)
                      </div>
                      <div style={{ fontSize: '0.75rem', color: '#64748B', marginTop: 2 }}>
                        Only the integrations selected here will be available to add in the company&apos;s Settings → Integrations page.
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        onClick={() =>
                          setPlanForm((prev) => ({
                            ...prev,
                            modules: Array.from(new Set([...prev.modules, ...integrationCatalogModules.map((m) => String(m.moduleKey))])),
                          }))
                        }
                        style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.76rem', fontWeight: 600, color: '#0E7490', cursor: 'pointer' }}
                      >
                        Select All 8
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setPlanForm((prev) => ({
                            ...prev,
                            modules: prev.modules.filter((k) => !isIntegrationKey(k)),
                          }))
                        }
                        style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontSize: '0.76rem', fontWeight: 600, color: '#64748B', cursor: 'pointer' }}
                      >
                        Clear Integrations
                      </button>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                    {integrationCatalogModules
                      .filter((m) => {
                        const q = planModuleSearch.trim().toLowerCase();
                        if (!q) return true;
                        return `${m.displayName || ''} ${m.moduleKey || ''} ${m.description || ''}`.toLowerCase().includes(q);
                      })
                      .map((m) => {
                        const key = String(m.moduleKey);
                        const checked = planForm.modules.includes(key);
                        return (
                          <label
                            key={key}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '10px 12px',
                              borderRadius: 10,
                              border: `1px solid ${checked ? '#FDE68A' : '#E7ECF3'}`,
                              background: checked ? '#FFFBEB' : '#F8FAFC',
                              cursor: 'pointer',
                              gap: 10,
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: '0.82rem', fontWeight: 600, color: '#1E293B' }}>
                                {m.displayName}
                              </div>
                              <div style={{ fontSize: '0.71rem', color: '#64748B', marginTop: 2 }}>
                                {m.description || 'Enterprise Integration'}
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => togglePlanDraftModule(key, false)}
                              style={{ accentColor: '#0E7490', width: 16, height: 16, flexShrink: 0 }}
                            />
                          </label>
                        );
                      })}
                  </div>
                </div>
              </div>
            </div>

            {/* Sticky Footer */}
            <div style={{ padding: '16px 24px', borderTop: '1px solid #E7ECF3', background: '#F8FAFC', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: '0.82rem', color: '#475569' }}>
                Preview: <strong>₹{Number(planForm.monthlyPrice || 0).toLocaleString('en-IN')}/mo</strong> ·{' '}
                <strong>₹{Number(planForm.annualPrice || 0).toLocaleString('en-IN')}/yr</strong> ·{' '}
                <strong>{planForm.modules.filter((mk) => !isIntegrationKey(mk)).length} HRMS</strong> ·{' '}
                <strong>{planForm.modules.filter((mk) => isIntegrationKey(mk)).length} Integrations</strong>
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => setEditingPlan(null)}
                  style={{ padding: '9px 16px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, cursor: 'pointer', color: '#334155' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  style={{ padding: '9px 20px', borderRadius: 10, border: 'none', background: '#0E7490', color: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}
                >
                  Save Plan
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
