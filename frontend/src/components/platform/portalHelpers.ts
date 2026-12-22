import type React from 'react';

export const formatCurrencyINR = (amount?: number | null, currency = 'INR'): string => {
  const num = Number(amount || 0);
  const symbol = currency === 'INR' ? '₹' : `${currency} `;
  return `${symbol}${num.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
};

export const formatDateDDMMYYYY = (iso?: string | null): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
};

export const formatDateTimeDDMMYYYY = (iso?: string | null): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}-${mm}-${yyyy} ${hh}:${min}`;
};

export const formatRelativeTime = (iso?: string | null): string => {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const diffMs = Date.now() - d.getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return formatDateDDMMYYYY(iso);
};

export const isLocalTestEnvironment = (): boolean => {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return (
    import.meta.env.VITE_LOCAL_TEST_BANNER === 'true' ||
    host === 'localhost' ||
    host === '127.0.0.1'
  );
};

export const formatBillingCycleLabel = (
  billingCycle?: string | null,
  subscriptionStatus?: string | null,
  isLegacy?: boolean
): string => {
  if (isLegacy) return 'Legacy';
  const sub = String(subscriptionStatus || '').toUpperCase();
  if (sub.startsWith('TRIAL_')) return 'Free Trial';
  const c = String(billingCycle || '').toUpperCase();
  if (c === 'ANNUAL' || c === 'YEARLY') return 'Yearly';
  if (c === 'MONTHLY') return 'Monthly';
  if (c === 'CUSTOM') return 'Custom';
  return c || 'Monthly';
};

export const formatStatusLabel = (raw?: string | null): string => {
  const s = String(raw || '').trim().toUpperCase();
  const map: Record<string, string> = {
    ACTIVE: 'Active',
    LEGACY: 'Legacy',
    TRIAL: 'Trial',
    TRIAL_ACTIVE: 'Trial',
    TRIAL_EXPIRING: 'Trial',
    TRIAL_EXPIRED: 'Overdue',
    TRIAL_PENDING: 'Trial',
    CONVERTED_TO_PAID: 'Paid',
    PAID: 'Paid',
    NOT_PAID: 'Not Paid',
    DUE_SOON: 'Due Soon',
    EXPIRING: 'Due Soon',
    GRACE_PERIOD: 'Grace Period',
    SUSPENDED: 'Suspended',
    ARCHIVED: 'Archived',
    REACTIVATION_PENDING: 'To Verify',
    CANCELLED: 'Cancelled',
    TO_VERIFY: 'To Verify',
    PAYMENT_PENDING: 'To Verify',
    PAYMENT_VERIFIED: 'Paid',
    RENEWAL_APPROVED: 'Paid',
    PAYMENT_REJECTED: 'Rejected',
    OVERDUE: 'Overdue',
    SUCCESS: 'Success',
    FAILED: 'Failed',
    RUNNING: 'Running',
    IDLE: 'Not run yet',
  };
  return map[s] || s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) || '—';
};

export const getStatusBadgeStyle = (raw?: string | null): React.CSSProperties => {
  const s = String(raw || '').trim().toUpperCase();
  if (['ACTIVE', 'PAID', 'CONVERTED_TO_PAID', 'RENEWAL_APPROVED', 'PAYMENT_VERIFIED', 'SUCCESS'].includes(s)) {
    return { background: '#DCFCE7', color: '#15803D', border: '1px solid #BBF7D0' };
  }
  if (['LEGACY', 'TRIAL', 'TRIAL_ACTIVE', 'TRIAL_PENDING', 'RUNNING'].includes(s)) {
    return { background: '#ECFEFF', color: '#0E7490', border: '1px solid #A5F3FC' };
  }
  if (['TRIAL_EXPIRING', 'DUE_SOON', 'EXPIRING', 'GRACE_PERIOD', 'TO_VERIFY', 'PAYMENT_PENDING', 'REACTIVATION_PENDING'].includes(s)) {
    return { background: '#FEF3C7', color: '#B45309', border: '1px solid #FDE68A' };
  }
  if (['NOT_PAID', 'IDLE', 'ARCHIVED'].includes(s)) {
    return { background: '#F1F5F9', color: '#475569', border: '1px solid #CBD5E1' };
  }
  return { background: '#FEE2E2', color: '#B91C1C', border: '1px solid #FECACA' };
};

export const formatPlanName = (planCode?: string | null, planName?: string | null, isLegacy?: boolean): string => {
  if (isLegacy || String(planCode || '').toUpperCase() === 'GRANDFATHERED_VRM') {
    return 'Legacy plan';
  }
  if (planName && !/grandfathered/i.test(planName)) return planName;
  const c = String(planCode || '').toUpperCase();
  if (c === 'BASIC') return 'Basic Plan';
  if (c === 'STANDARD') return 'Standard Plan';
  if (c === 'ADVANCED') return 'Advanced Plan';
  if (c === 'CUSTOM') return 'Custom Plan';
  return planName || c || '—';
};

export const formatActionLabel = (action?: string | null): string => {
  const map: Record<string, string> = {
    SUPER_ADMIN_LOGIN: 'Super Admin Sign-In',
    SUPER_ADMIN_2FA_SETUP_INITIATED: '2FA Setup Started',
    SUPER_ADMIN_2FA_ENABLED: '2FA Enabled',
    SUPER_ADMIN_2FA_DISABLED: '2FA Disabled',
    SUPER_ADMIN_2FA_FAILED: '2FA Failed Attempt',
    SUPER_ADMIN_SESSION_TIMEOUT_UPDATED: 'Session Timeout Changed',
    REGISTER_COMPANY: 'Added Company',
    UPDATE_COMPANY_DETAILS: 'Updated Company Details',
    SUSPEND_COMPANY: 'Suspended Company',
    REACTIVATE_COMPANY: 'Reactivated Company',
    ARCHIVE_COMPANY: 'Archived Company',
    RESTORE_COMPANY: 'Restored Company',
    RENEW_SUBSCRIPTION: 'Renewed Subscription',
    RESEND_COMPANY_ADMIN_INVITE: 'Resent CEO Invite',
    START_COMPANY_TRIAL: 'Started Free Trial',
    EXTEND_TRIAL: 'Extended Free Trial',
    CHANGE_COMPANY_PLAN: 'Changed Company Plan',
    SET_EMPLOYEE_LIMIT_OVERRIDE: 'Updated Employee Limit',
    ENABLE_COMPANY_MODULE: 'Enabled Module',
    DISABLE_COMPANY_MODULE: 'Disabled Module',
    RESTORE_PLAN_MODULE_DEFAULTS: 'Restored Plan Modules',
    UPSERT_SUBSCRIPTION_PLAN: 'Updated Plan',
    RECORD_SUBSCRIPTION_PAYMENT: 'Recorded Payment',
    VERIFY_PAYMENT_AND_REACTIVATE: 'Approved Payment',
    REJECT_SUBSCRIPTION_PAYMENT: 'Rejected Payment',
    UPDATE_RENEWAL_ALERT_RULES: 'Updated Alert Rules',
    UPDATE_STATUTORY_SETTING: 'Updated Statutory Setting',
    RUN_SYSTEM_JOB_SUBSCRIPTION_LIFECYCLE_SWEEP: 'Ran Lifecycle Job',
    RUN_SYSTEM_JOB_RENEWAL_ALERTS_SWEEP: 'Ran Renewal Alerts Job',
  };
  const key = String(action || '').toUpperCase();
  if (map[key]) return map[key];
  return key
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase()) || '—';
};

export const summarizeJsonDiff = (val: unknown): string => {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'string') return val;
  if (typeof val !== 'object') return String(val);
  const entries = Object.entries(val as Record<string, unknown>).filter(([, v]) => v !== null && v !== undefined && v !== '');
  if (entries.length === 0) return '—';
  return entries
    .slice(0, 4)
    .map(([k, v]) => {
      const label = k.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').trim();
      const formatted = typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'object' ? JSON.stringify(v) : String(v);
      return `${label}: ${formatted}`;
    })
    .join(' · ');
};

export const downloadCsvFile = (filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) => {
  const escapeCell = (val: string | number | null | undefined) => {
    const raw = val === null || val === undefined ? '' : String(val);
    const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines = [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))];
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

// Shared Super Admin Portal UI tokens (consistent margins, padding, gaps, radii, 40px controls & typography)
export const PORTAL_UI = {
  headerHeight: 72,
  gap: 24,
  cardRadius: 16,
  cardPadding: 20,
  buttonHeight: 40,
  buttonRadius: 12,
  inputHeight: 40,
  inputRadius: 10,
  modalRadius: 20,
  colors: {
    primary: '#0E7490',
    primaryHover: '#0891B2',
    primaryLight: '#ECFEFF',
    primaryBorder: '#A5F3FC',
    bg: '#F7F9FC',
    card: '#FFFFFF',
    border: '#E7ECF3',
    inputBorder: '#CBD5E1',
    textPrimary: '#1E293B',
    textSecondary: '#64748B',
  },
  card: {
    background: '#FFFFFF',
    border: '1px solid #E7ECF3',
    borderRadius: 16,
    padding: 20,
    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.04), 0 1px 2px rgba(0, 0, 0, 0.02)',
    boxSizing: 'border-box',
  } as React.CSSProperties,
  tableCard: {
    background: '#FFFFFF',
    border: '1px solid #E7ECF3',
    borderRadius: 16,
    overflow: 'hidden',
    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.04), 0 1px 2px rgba(0, 0, 0, 0.02)',
  } as React.CSSProperties,
  pageTitle: {
    margin: 0,
    fontSize: 24,
    fontWeight: 700,
    lineHeight: 1.25,
    color: '#1E293B',
    letterSpacing: '-0.015em',
  } as React.CSSProperties,
  pageSubtitle: {
    margin: '4px 0 0',
    fontSize: 14,
    lineHeight: 1.45,
    color: '#64748B',
  } as React.CSSProperties,
  sectionTitle: {
    margin: 0,
    fontSize: 16,
    fontWeight: 700,
    lineHeight: 1.3,
    color: '#1E293B',
  } as React.CSSProperties,
  btnPrimary: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 40,
    padding: '0 16px',
    borderRadius: 12,
    border: 'none',
    background: '#0E7490',
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    boxSizing: 'border-box',
  } as React.CSSProperties,
  btnSecondary: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 40,
    padding: '0 16px',
    borderRadius: 12,
    border: '1px solid #E2E8F0',
    background: '#FFFFFF',
    color: '#1E293B',
    fontSize: 13.5,
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    boxSizing: 'border-box',
  } as React.CSSProperties,
  btnDanger: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 40,
    padding: '0 16px',
    borderRadius: 12,
    border: 'none',
    background: '#DC2626',
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    boxSizing: 'border-box',
  } as React.CSSProperties,
  input: {
    width: '100%',
    height: 40,
    padding: '0 12px',
    borderRadius: 10,
    border: '1px solid #CBD5E1',
    background: '#FFFFFF',
    color: '#1E293B',
    fontSize: 14,
    boxSizing: 'border-box',
  } as React.CSSProperties,
  select: {
    width: '100%',
    height: 40,
    padding: '0 12px',
    borderRadius: 10,
    border: '1px solid #CBD5E1',
    background: '#FFFFFF',
    color: '#1E293B',
    fontSize: 14,
    boxSizing: 'border-box',
  } as React.CSSProperties,
  textarea: {
    width: '100%',
    padding: '10px 12px',
    borderRadius: 10,
    border: '1px solid #CBD5E1',
    background: '#FFFFFF',
    color: '#1E293B',
    fontSize: 14,
    boxSizing: 'border-box',
    resize: 'vertical',
  } as React.CSSProperties,
  label: {
    display: 'block',
    fontSize: 12.5,
    fontWeight: 600,
    color: '#334155',
    marginBottom: 6,
  } as React.CSSProperties,
  th: {
    padding: '12px 14px',
    fontSize: 11.5,
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    color: '#64748B',
    textAlign: 'left',
    whiteSpace: 'nowrap',
    verticalAlign: 'middle',
  } as React.CSSProperties,
  thRight: {
    padding: '12px 14px',
    fontSize: 11.5,
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    color: '#64748B',
    textAlign: 'right',
    whiteSpace: 'nowrap',
    verticalAlign: 'middle',
  } as React.CSSProperties,
  modalOverlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 1000,
    background: 'rgba(15, 23, 42, 0.45)',
    display: 'grid',
    placeItems: 'center',
    padding: 16,
  } as React.CSSProperties,
  modalHeader: {
    padding: '18px 24px',
    borderBottom: '1px solid #E7ECF3',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    flexShrink: 0,
  } as React.CSSProperties,
  modalBody: {
    padding: 24,
    display: 'flex',
    flexDirection: 'column',
    gap: 16,
  } as React.CSSProperties,
  modalFooter: {
    padding: '16px 24px',
    borderTop: '1px solid #E7ECF3',
    display: 'flex',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 10,
    flexShrink: 0,
    background: '#FFFFFF',
  } as React.CSSProperties,
};
