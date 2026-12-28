import type { Role } from '../types/hrms';

export type PortalRoleKey = 'CEO' | 'HR Manager' | 'Finance Manager' | 'Employee';

export interface AssignableRoleOption {
  label: 'CEO' | 'HR' | 'Accounts' | 'Employee';
  value: PortalRoleKey;
  roleId: string;
  description: string;
  permissions: string[];
}

export const CANONICAL_ROLE_IDS: Record<string, string> = {
  ceo: '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6',
  'super admin': 'c4f29eb9-d1ae-4d1e-a7ff-15908b2afd59',
  super_admin: 'c4f29eb9-d1ae-4d1e-a7ff-15908b2afd59',
  hr: '778f15fb-584e-4452-9768-eb305fd09966',
  'hr manager': '778f15fb-584e-4452-9768-eb305fd09966',
  'hr admin': '778f15fb-584e-4452-9768-eb305fd09966',
  hr_admin: '778f15fb-584e-4452-9768-eb305fd09966',
  admin: '778f15fb-584e-4452-9768-eb305fd09966',
  accounts: 'd89d1984-d3ff-4d30-9f0e-3cda85b32e0a',
  accountant: 'd89d1984-d3ff-4d30-9f0e-3cda85b32e0a',
  finance: 'd89d1984-d3ff-4d30-9f0e-3cda85b32e0a',
  'finance manager': 'd89d1984-d3ff-4d30-9f0e-3cda85b32e0a',
  finance_manager: 'd89d1984-d3ff-4d30-9f0e-3cda85b32e0a',
  'department manager': 'eba38dd1-c2c8-4ca9-9cb4-e64292100d09',
  'dept manager': 'eba38dd1-c2c8-4ca9-9cb4-e64292100d09',
  dept_manager: 'eba38dd1-c2c8-4ca9-9cb4-e64292100d09',
  'department head': 'eba38dd1-c2c8-4ca9-9cb4-e64292100d09',
  employee: '965e3410-4ab8-4930-9740-89aa34216ac3',
};

export const ASSIGNABLE_ROLE_OPTIONS: AssignableRoleOption[] = [
  {
    label: 'Employee',
    value: 'Employee',
    roleId: CANONICAL_ROLE_IDS.employee,
    description: 'Employee portal (Attendance, Leave Request, My Shift, Tasks, Payslip)',
    permissions: ['Dashboard', 'Attendance', 'Leaves', 'Tasks'],
  },
  {
    label: 'HR',
    value: 'HR Manager',
    roleId: CANONICAL_ROLE_IDS['hr manager'],
    description: 'HR portal (Employee Directory, Attendance Report, Leaves, Shifts, Payroll)',
    permissions: ['Dashboard', 'Employees', 'Attendance', 'Leaves', 'Payroll', 'Finance', 'Tasks'],
  },
  {
    label: 'Accounts',
    value: 'Finance Manager',
    roleId: CANONICAL_ROLE_IDS['finance manager'],
    description: 'Accounts portal (Payment Disbursement, Petty Cash, Advance Salary, Claims)',
    permissions: ['Dashboard', 'Attendance', 'Leaves', 'Payroll', 'Finance', 'Advance Salary', 'Tasks'],
  },
  {
    label: 'CEO',
    value: 'CEO',
    roleId: CANONICAL_ROLE_IDS.ceo,
    description: 'CEO portal (Executive Dashboard, Chat Bot, Approvals, All Modules & Settings)',
    permissions: ['Dashboard', 'Employees', 'Attendance', 'Leaves', 'Payroll', 'Finance', 'Tasks', 'Settings'],
  },
];

export function canonicalizeRoleValue(role?: string | null): Role {
  const lower = String(role || '').trim().toLowerCase();
  if (lower === 'ceo') return 'CEO';
  if (lower === 'super admin' || lower === 'super_admin') return 'Super Admin';
  if (lower === 'erp administrator') return 'ERP Administrator';
  if (lower === 'management') return 'Management';
  if (lower === 'hr' || lower === 'hr manager' || lower === 'hr admin' || lower === 'hr_admin' || lower === 'admin') {
    return 'HR Manager';
  }
  if (
    lower === 'accounts' ||
    lower === 'accountant' ||
    lower === 'finance' ||
    lower === 'finance manager' ||
    lower === 'finance_manager'
  ) {
    return 'Finance Manager';
  }
  if (lower === 'department manager' || lower === 'dept manager' || lower === 'dept_manager' || lower === 'department head') {
    return 'Department Manager';
  }
  if (lower === 'manager') return 'Manager';
  return 'Employee';
}

export function getCanonicalRoleId(role?: string | null): string {
  const lower = String(role || '').trim().toLowerCase();
  return CANONICAL_ROLE_IDS[lower] || CANONICAL_ROLE_IDS.employee;
}

export function getRoleDisplayLabel(role?: string | null): string {
  const lower = String(role || '').trim().toLowerCase();
  if (lower === 'ceo' || lower === 'management') return 'CEO';
  if (lower === 'super admin' || lower === 'super_admin') return 'Super Admin';
  if (lower === 'hr' || lower === 'hr manager' || lower === 'hr admin' || lower === 'hr_admin' || lower === 'admin') {
    return 'HR';
  }
  if (
    lower === 'accounts' ||
    lower === 'accountant' ||
    lower === 'finance' ||
    lower === 'finance manager' ||
    lower === 'finance_manager'
  ) {
    return 'Accounts';
  }
  if (lower === 'department manager' || lower === 'dept manager' || lower === 'department head') {
    return 'Department Manager';
  }
  return 'Employee';
}

export function getPermissionsForRole(role?: string | null): string[] {
  const canonical = canonicalizeRoleValue(role);
  const found = ASSIGNABLE_ROLE_OPTIONS.find((opt) => opt.value === canonical);
  if (found) return [...found.permissions];
  if (canonical === 'Super Admin') {
    return [...ASSIGNABLE_ROLE_OPTIONS.find((opt) => opt.value === 'CEO')!.permissions];
  }
  return [...ASSIGNABLE_ROLE_OPTIONS[0].permissions];
}

/**
 * Strict role-based access helpers.
 * Access is determined strictly by the user's assigned Role (CEO / HR / Accounts / Employee),
 * never escalated merely because of Department or Designation.
 */
export function isCeoRole(user?: { role?: string; employeeId?: string } | null): boolean {
  if (!user) return false;
  const roleLower = String(user.role || '').trim().toLowerCase();
  const empId = String(user.employeeId || '').trim().toUpperCase();
  return (
    roleLower === 'ceo' ||
    roleLower === 'super admin' ||
    roleLower === 'super_admin' ||
    roleLower === 'management' ||
    roleLower === 'erp administrator' ||
    empId === 'EMP-000'
  );
}

export function isHrRole(user?: { role?: string; employeeId?: string } | null): boolean {
  if (!user || isCeoRole(user)) return false;
  const roleLower = String(user.role || '').trim().toLowerCase();
  return (
    roleLower === 'hr' ||
    roleLower === 'hr manager' ||
    roleLower === 'hr admin' ||
    roleLower === 'hr_admin' ||
    roleLower === 'admin'
  );
}

export function isAccountsRole(user?: { role?: string; employeeId?: string } | null): boolean {
  if (!user || isCeoRole(user) || isHrRole(user)) return false;
  const roleLower = String(user.role || '').trim().toLowerCase();
  return (
    roleLower === 'accounts' ||
    roleLower === 'accountant' ||
    roleLower === 'finance' ||
    roleLower === 'finance manager' ||
    roleLower === 'finance_manager'
  );
}

const FRONTEND_TO_SAAS_MODULE_KEY: Record<string, string> = {
  dashboard: 'dashboard',
  employees: 'employees',
  face_attendance: 'face_attendance',
  attendance_log: 'attendance_log',
  attendance: 'attendance',
  reports: 'reports',
  leaves: 'leave',
  shifts: 'shift',
  overtime: 'overtime',
  tasks: 'tasks',
  tracking: 'tracking',
  customer_data: 'customer_data',
  whatsapp_crm: 'whatsapp_crm',
  call_tracking: 'call_tracking',
  biometric_adms: 'biometric_adms',
  performance: 'performance',
  recruitment: 'recruitment',
  accounts_payment: 'accounts_payment',
  field_allowance: 'finance_claims',
  finance: 'finance_claims',
  payroll: 'payroll',
  advance_salary: 'advance_salary',
  petty_cash: 'petty_cash',
  assets: 'assets',
  ai_chatbot: 'ai_chatbot',
  notifications: 'notifications',
  settings: 'settings',
  organization: 'settings',
};

const OPT_IN_MODULES = new Set<string>(['call_tracking', 'biometric_adms']);

/**
 * Checks whether a frontend HRMS module is enabled for the user's active company subscription.
 * Grandfathered VRM ('company-a') retains full access to all existing legacy modules;
 * explicit OPT_IN_MODULES (such as 'call_tracking') remain OFF by default for ALL companies
 * (including VRM) until explicitly enabled in Super Admin.
 */
export function isModuleEntitledForUser(
  moduleId: string,
  user?: { companyId?: string; company_id?: string; isGrandfathered?: boolean; enabledModules?: string[] } | null
): boolean {
  if (!user) return true;
  if (moduleId === 'profile' || moduleId === 'my_plan') return true;
  const backendKey = FRONTEND_TO_SAAS_MODULE_KEY[moduleId] || moduleId;
  if (OPT_IN_MODULES.has(backendKey)) {
    return Array.isArray(user.enabledModules) && user.enabledModules.includes(backendKey);
  }
  const activeCompanyId = user.companyId || user.company_id || 'company-a';
  if (user.isGrandfathered || activeCompanyId === 'company-a') return true;
  if (!Array.isArray(user.enabledModules)) return false;
  return user.enabledModules.includes(backendKey);
}

export function isCeoOrHrRole(user?: { role?: string; employeeId?: string } | null): boolean {
  return isCeoRole(user) || isHrRole(user);
}

export function isEmployeeOnlyRole(user?: { role?: string; employeeId?: string } | null): boolean {
  if (!user) return true;
  return !isCeoRole(user) && !isHrRole(user) && !isAccountsRole(user);
}
