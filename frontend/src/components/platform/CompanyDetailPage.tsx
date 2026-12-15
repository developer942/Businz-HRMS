import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  Calendar,
  Check,
  CreditCard,
  History,
  Layers,
  Lock,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Shield,
  Users,
  X,
} from 'lucide-react';
import { saasService, type CompanyModuleState, type SaasPlanRecord } from '../../services/saasService';
import {
  formatActionLabel,
  formatCurrencyINR,
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY,
  formatPlanName,
  formatRelativeTime,
  formatStatusLabel,
  getStatusBadgeStyle,
  summarizeJsonDiff,
} from './portalHelpers';

interface CompanyDetailPageProps {
  detail: any;
  plans: SaasPlanRecord[];
  loading: boolean;
  onBack: () => void;
  onRefresh: () => Promise<void>;
  onNotify: (type: 'success' | 'error', text: string) => void;
  onOpenRecordPayment: (companyId: string) => void;
}

type DetailTab = 'overview' | 'users' | 'modules' | 'subscription' | 'payments' | 'activity';

type ConfirmActionModal =
  | null
  | { type: 'SUSPEND' }
  | { type: 'REACTIVATE' }
  | { type: 'EXTEND_TRIAL' }
  | { type: 'CHANGE_PLAN' }
  | { type: 'LIMIT_OVERRIDE' };

export const CompanyDetailPage: React.FC<CompanyDetailPageProps> = ({
  detail,
  plans,
  loading,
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

  // Editable company metadata
  const company = detail?.company;
  const [editName, setEditName] = useState(company?.companyName || '');
  const [editLegal, setEditLegal] = useState(company?.legalName || '');
  const [editTz, setEditTz] = useState(company?.timezone || 'Asia/Kolkata');

  React.useEffect(() => {
    if (company) {
      setEditName(company.companyName || '');
      setEditLegal(company.legalName || '');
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

  if (loading && !company) {
    return <div style={{ padding: 48, textAlign: 'center', color: '#64748B' }}>Loading company details…</div>;
  }
  if (!company) {
    return (
      <div style={{ padding: 32 }}>
        <button type="button" onClick={onBack} style={{ background: 'none', border: 'none', color: '#0E7490', fontWeight: 600, cursor: 'pointer' }}>
          ← Back to Companies
        </button>
        <p style={{ color: '#64748B', marginTop: 12 }}>Company not found.</p>
      </div>
    );
  }

  const companyId = company.companyId;
  const isLegacy = Boolean(company.isGrandfathered || company.isLegacyPlan);
  const isSuspended = company.companyStatus === 'SUSPENDED' || company.subscriptionStatus === 'SUSPENDED';
  const empCounts = detail.employeeCounts || { active: detail.usage?.activeCount ?? 0, inactive: 0, total: detail.usage?.activeCount ?? 0 };
  const loginCounts = detail.loginUserCounts || { active: (detail.members || []).filter((m: any) => m.status === 'ACTIVE').length, inactive: 0, total: (detail.members || []).length };
  const entityCounts = detail.entityCounts || { departments: 0, attendance: 0, leave: 0, payroll: 0, assets: 0 };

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
    if (modalReason.trim().length < 3) {
      onNotify('error', 'Please enter a short reason (at least 3 characters) for the audit log.');
      return;
    }
    setBusy(true);
    try {
      if (modal.type === 'SUSPEND') {
        await saasService.suspendCompany(companyId, modalReason.trim());
        onNotify('success', `${company.companyName} has been suspended. All employee and payroll data is preserved.`);
      } else if (modal.type === 'REACTIVATE') {
        await saasService.reactivateCompany(companyId, modalReason.trim());
        onNotify('success', `${company.companyName} has been reactivated.`);
      } else if (modal.type === 'EXTEND_TRIAL') {
        await saasService.extendTrial(companyId, { extraDays: Number(extraTrialDays), reason: modalReason.trim() });
        onNotify('success', `Extended trial by ${extraTrialDays} days.`);
      } else if (modal.type === 'CHANGE_PLAN') {
        await saasService.changeCompanyPlan(companyId, {
          planCode: targetPlanCode,
          billingCycle: targetBillingCycle,
          reason: modalReason.trim(),
        });
        onNotify('success', `Plan updated to ${targetPlanCode}.`);
      } else if (modal.type === 'LIMIT_OVERRIDE') {
        await saasService.setEmployeeLimitOverride(companyId, {
          maxEmployeesOverride: overrideLimit.trim() === '' ? null : Number(overrideLimit),
          reason: modalReason.trim(),
        });
        onNotify('success', 'Employee limit updated.');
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

  const tabs: Array<{ key: DetailTab; label: string; icon: React.ReactNode }> = [
    { key: 'overview', label: 'Overview', icon: <Building2 size={15} /> },
    { key: 'users', label: `Users (${loginCounts.total})`, icon: <Users size={15} /> },
    { key: 'modules', label: 'Modules', icon: <Layers size={15} /> },
    { key: 'subscription', label: 'Subscription', icon: <Calendar size={15} /> },
    { key: 'payments', label: `Payments (${(detail.payments || []).length})`, icon: <CreditCard size={15} /> },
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
              <span style={{ ...getStatusBadgeStyle(company.subscriptionStatus || company.companyStatus), padding: '4px 10px', borderRadius: 9999, fontSize: 12, fontWeight: 600 }}>
                {formatStatusLabel(company.subscriptionStatus || company.companyStatus)}
              </span>
              <span style={{ padding: '4px 10px', borderRadius: 9999, fontSize: 12, fontWeight: 600, background: isLegacy ? '#ECFEFF' : '#F1F5F9', color: isLegacy ? '#0E7490' : '#334155' }}>
                {formatPlanName(company.planCode, company.planName, isLegacy)}
              </span>
            </div>
            <div style={{ fontSize: 13, color: '#64748B', marginTop: 4 }}>
              Code: <strong>{company.companyCode}</strong> · ID: <code>{companyId}</code> · Timezone: {company.timezone}
            </div>
          </div>

          {!isLegacy && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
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
                {isSuspended ? 'Reactivate Company' : 'Suspend Company'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Tabs Bar */}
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
          {/* Separated Employees vs Login Users cards */}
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
                Suspended/Inactive logins: {loginCounts.inactive} · Total: {loginCounts.total}
              </div>
              <div style={{ fontSize: 12, color: '#475569', marginTop: 4 }}>
                Separate from HR employee headcount
              </div>
            </div>

            <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 18 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Workspace Records</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginTop: 10, fontSize: 13 }}>
                <div>Departments: <strong>{entityCounts.departments}</strong></div>
                <div>Assets: <strong>{entityCounts.assets}</strong></div>
                <div>Attendance: <strong>{entityCounts.attendance}</strong></div>
                <div>Leave: <strong>{entityCounts.leave}</strong></div>
                <div>Payroll runs/recs: <strong>{entityCounts.payroll}</strong></div>
              </div>
            </div>
          </div>

          {/* Privacy Guarantee */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderRadius: 12, background: '#F8FAFC', border: '1px solid #E2E8F0', fontSize: 13, color: '#475569' }}>
            <Shield size={16} color="#0E7490" />
            <span>
              <strong>Privacy Protection:</strong> Employee salary, bank details, uploaded documents, and GPS locations are strictly hidden from the Super Admin Portal. Only aggregated counts and login identities are shown.
            </span>
          </div>

          {/* Company Profile Edit */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 20 }}>
            <h3 style={{ margin: '0 0 14px', fontSize: 16, fontWeight: 700, color: '#1E293B' }}>Company Information</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Company Name</label>
                <input value={editName} onChange={(e) => setEditName(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Legal Name</label>
                <input value={editLegal} onChange={(e) => setEditLegal(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Time Zone</label>
                <input value={editTz} onChange={(e) => setEditTz(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }} />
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
          <div style={{ padding: '14px 18px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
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

      {/* TAB 3: MODULES (Grouped by Category with On/Off Switches & Lock Reasons) */}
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
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 10 }}>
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
                          transition: 'background 0.15s ease',
                        }}
                      >
                        <span style={{ width: 20, height: 20, borderRadius: 9999, background: '#FFFFFF', boxShadow: '0 1px 2px rgba(0,0,0,0.2)' }} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* TAB 4: SUBSCRIPTION */}
      {tab === 'subscription' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 20 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#1E293B' }}>
                  Current Plan: {formatPlanName(company.planCode, company.planName, isLegacy)}
                </h3>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748B' }}>
                  {isLegacy
                    ? 'Protected founding customer on Legacy plan. Exempt from employee limits, trial expiry, and automatic suspension.'
                    : `Status: ${formatStatusLabel(company.subscriptionStatus)} · Billing: ${company.billingCycle} · Renewal / End: ${formatDateDDMMYYYY(company.trialEndAt || company.currentPeriodEnd)}`}
                </p>
              </div>
              {!isLegacy && (
                <button
                  type="button"
                  onClick={() => {
                    setOverrideLimit(detail.usage?.maxEmployees ? String(detail.usage.maxEmployees) : '');
                    setModalReason('');
                    setModal({ type: 'LIMIT_OVERRIDE' });
                  }}
                  style={{ padding: '8px 14px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#1E293B', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                >
                  Edit Employee Limit
                </button>
              )}
            </div>
          </div>

          <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, padding: 20 }}>
            <h3 style={{ margin: '0 0 12px', fontSize: 15, fontWeight: 700, color: '#1E293B' }}>Subscription History</h3>
            {(detail.history || []).length === 0 ? (
              <div style={{ color: '#64748B', fontSize: 13 }}>No subscription changes yet.</div>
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

      {/* TAB 5: PAYMENTS */}
      {tab === 'payments' && (
        <div style={{ background: '#FFFFFF', border: '1px solid #E7ECF3', borderRadius: 16, overflow: 'hidden' }}>
          <div style={{ padding: '14px 18px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#1E293B' }}>Company Payments</h3>
            {!isLegacy && (
              <button
                type="button"
                onClick={() => onOpenRecordPayment(companyId)}
                style={{ padding: '8px 14px', borderRadius: 10, border: 'none', background: '#0E7490', color: '#FFFFFF', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
              >
                + Record Payment
              </button>
            )}
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E7ECF3', textAlign: 'left', color: '#64748B', fontSize: 12 }}>
                  <th style={{ padding: '11px 16px' }}>Reference</th>
                  <th style={{ padding: '11px 14px' }}>Plan & Period</th>
                  <th style={{ padding: '11px 14px' }}>Amount</th>
                  <th style={{ padding: '11px 14px' }}>Status</th>
                  <th style={{ padding: '11px 16px' }}>Date</th>
                </tr>
              </thead>
              <tbody>
                {(detail.payments || []).length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ padding: 28, textAlign: 'center', color: '#64748B' }}>No payments recorded for this company.</td>
                  </tr>
                ) : (
                  (detail.payments || []).map((p: any) => (
                    <tr key={p.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                      <td style={{ padding: '11px 16px', fontWeight: 600, color: '#1E293B' }}>{p.payment_reference}</td>
                      <td style={{ padding: '11px 14px' }}>{p.plan_code} · {p.billing_period}</td>
                      <td style={{ padding: '11px 14px', fontWeight: 600 }}>{formatCurrencyINR(p.amount, p.currency)}</td>
                      <td style={{ padding: '11px 14px' }}>
                        <span style={{ ...getStatusBadgeStyle(p.status), padding: '3px 9px', borderRadius: 9999, fontSize: 11, fontWeight: 600 }}>
                          {formatStatusLabel(p.status)}
                        </span>
                      </td>
                      <td style={{ padding: '11px 16px', color: '#64748B' }}>{formatDateTimeDDMMYYYY(p.created_at)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 6: ACTIVITY */}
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

      {/* Confirmation + Reason Modal for Suspend / Reactivate / Extend Trial / Change Plan / Limit */}
      {modal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.45)', display: 'grid', placeItems: 'center', padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 480, background: '#FFFFFF', borderRadius: 20, border: '1px solid #E7ECF3', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.12)' }}>
            <div style={{ padding: '16px 22px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#1E293B' }}>
                {modal.type === 'SUSPEND' && `Suspend ${company.companyName}`}
                {modal.type === 'REACTIVATE' && `Reactivate ${company.companyName}`}
                {modal.type === 'EXTEND_TRIAL' && `Extend Trial for ${company.companyName}`}
                {modal.type === 'CHANGE_PLAN' && `Change Plan for ${company.companyName}`}
                {modal.type === 'LIMIT_OVERRIDE' && `Update Employee Limit`}
              </h3>
              <button type="button" onClick={() => setModal(null)} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 14 }}>
              {modal.type === 'SUSPEND' && (
                <div style={{ padding: 12, borderRadius: 10, background: '#FEF2F2', color: '#B91C1C', fontSize: 13 }}>
                  Suspending pauses HRMS access for <strong>{company.companyName}</strong> only. No employee, attendance, or payroll data will be deleted.
                </div>
              )}
              {modal.type === 'EXTEND_TRIAL' && (
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Extra Trial Days</label>
                  <input type="number" min={1} max={180} value={extraTrialDays} onChange={(e) => setExtraTrialDays(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }} />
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
                  <input type="number" min={1} value={overrideLimit} onChange={(e) => setOverrideLimit(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14 }} />
                </div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 4 }}>Reason (required for Activity Log) *</label>
                <textarea
                  rows={3}
                  value={modalReason}
                  onChange={(e) => setModalReason(e.target.value)}
                  placeholder="Explain why this change is being made…"
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 14, resize: 'vertical' }}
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
                  padding: '8px 16px',
                  borderRadius: 11,
                  border: 'none',
                  background: modal.type === 'SUSPEND' ? '#DC2626' : '#0E7490',
                  color: '#FFFFFF',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <Check size={15} /> {busy ? 'Processing…' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
