import { hasDatabaseTable, query } from '../config/database.js';
import {
  RoleDefinition,
  ModuleDefinition,
  PermissionAction,
  SpecialPermissionItem,
  RolePermissionConfig,
  PermissionAuditLog,
  RBACDataResponse,
  DataAccessLevel,
} from '../types/rbac.js';

const ALL_ACTIONS: PermissionAction[] = [
  'view',
  'create',
  'edit',
  'delete',
  'approve',
  'reject',
  'assign',
  'export',
];

export const CORE_MODULES: ModuleDefinition[] = [
  { id: 'mod-1', key: 'dashboard', name: 'Dashboard', category: 'Executive', isCustom: false, description: 'Executive KPIs, analytics cards, and operational widgets' },
  { id: 'mod-2', key: 'employees', name: 'Employees', category: 'HR Core', isCustom: false, description: 'Staff directory, onboarding records, profiles & designations' },
  { id: 'mod-3', key: 'attendance', name: 'Attendance', category: 'Time & Attendance', isCustom: false, description: 'Daily biometric punches, timesheets & regularization' },
  { id: 'mod-4', key: 'shift', name: 'Shift', category: 'Time & Attendance', isCustom: false, description: 'Roster scheduling, shift rotation & grace policies' },
  { id: 'mod-5', key: 'leave', name: 'Leave', category: 'Time & Attendance', isCustom: false, description: 'Leave quota management, requests & multi-tier approvals' },
  { id: 'mod-6', key: 'tasks', name: 'Tasks', category: 'Operations', isCustom: false, description: 'Delegated assignments, subtasks, deadlines & checklists' },
  { id: 'mod-7', key: 'payroll', name: 'Payroll', category: 'Finance', isCustom: false, description: 'Salary calculations, payslips, EPF/ESIC statutory rules' },
  { id: 'mod-8', key: 'advance_salary', name: 'Advance Salary', category: 'Finance', isCustom: false, description: 'Salary advances, loan policies & monthly EMI deductions' },
  { id: 'mod-9', key: 'expenses', name: 'Expenses', category: 'Finance', isCustom: false, description: 'Reimbursement claims, TaDa travel allowance & receipts' },
  { id: 'mod-10', key: 'performance', name: 'Performance', category: 'HR Core', isCustom: false, description: 'Quarterly appraisals, KPI scorecards & achievement reviews' },
  { id: 'mod-11', key: 'site_visit', name: 'Site Visit', category: 'Field Force', isCustom: false, description: 'Client site check-ins, field verification & geo-tagging' },
  { id: 'mod-12', key: 'gps_tracking', name: 'GPS Tracking', category: 'Field Force', isCustom: false, description: 'Real-time live location, route history & travel trails' },
  { id: 'mod-13', key: 'reports', name: 'Reports', category: 'Executive', isCustom: false, description: 'Master audit sheets, exportable compliance & MIS reports' },
  { id: 'mod-14', key: 'documents', name: 'Documents', category: 'HR Core', isCustom: false, description: 'Contracts, KYC files, policy documents & certificates' },
  { id: 'mod-15', key: 'notifications', name: 'Notifications', category: 'System', isCustom: false, description: 'System alerts, broadcast announcements & push alerts' },
  { id: 'mod-16', key: 'settings', name: 'Settings', category: 'System', isCustom: false, description: 'System configurations, company identity & policy engines' },
  { id: 'mod-17', key: 'customer_data', name: 'Customer Data Collection', category: 'Operations', isCustom: false, description: 'Field customer capture, visiting card OCR scanning, WhatsApp consent and templates' },
  { id: 'mod-18', key: 'whatsapp_crm', name: 'WhatsApp CRM', category: 'Operations', isCustom: false, description: 'Shared WhatsApp Business Cloud API Inbox, Contacts, Broadcasts & Templates' },
  { id: 'mod-19', key: 'assets', name: 'Asset Management', category: 'HR Core', isCustom: false, description: 'Company asset inventory, assignment, return and maintenance history' },
  { id: 'mod-20', key: 'field_allowance', name: 'Finance and Claims', category: 'Finance', isCustom: false, description: 'Field visit advances, daily expense proofs, settlements and reimbursements' },
  { id: 'mod-21', key: 'petty_cash', name: 'Petty Cash', category: 'Finance', isCustom: false, description: 'Custodian wallet, fund requests, CEO approvals, disbursements and ledger' },
  { id: 'mod-22', key: 'accounts_payment', name: 'Payment Disbursement', category: 'Finance', isCustom: false, description: 'Unified accounts disbursement register for payroll, claims, advances and petty cash' },
  { id: 'mod-23', key: 'face_attendance', name: 'Face Attendance', category: 'Time & Attendance', isCustom: false, description: 'Live front-camera GPS face attendance punch-in and punch-out' },
  { id: 'mod-24', key: 'holidays', name: 'Holiday Management', category: 'Time & Attendance', isCustom: false, description: 'Company holiday calendar and policies' },
  { id: 'mod-25', key: 'overtime', name: 'Overtime', category: 'Time & Attendance', isCustom: false, description: 'Overtime requests, policies and approvals' },
  { id: 'mod-26', key: 'recruitment', name: 'Recruitment', category: 'HR Core', isCustom: false, description: 'Job openings, candidate pipeline and employee referrals' },
  { id: 'mod-27', key: 'call_tracking', name: 'Call Tracking', category: 'Operations', isCustom: false, description: 'Consent-based SIM call logging, analytics, missed call tracking & CRM lead history' },
];

export const SPECIAL_PERMISSIONS_CATALOG: SpecialPermissionItem[] = [
  { key: 'view_salary', label: 'View Salary', category: 'Payroll', description: 'View compensation structure and monthly remuneration' },
  { key: 'edit_salary', label: 'Edit Salary', category: 'Payroll', description: 'Modify wage components, CTC and bonus structures' },
  { key: 'process_payroll', label: 'Process Payroll', category: 'Payroll', description: 'Trigger monthly batch payroll calculations' },
  { key: 'approve_payroll', label: 'Approve Payroll', category: 'Payroll', description: 'Final sign-off and disbursal approval for payroll batches' },
  { key: 'view_employee_documents', label: 'View Employee Documents', category: 'Documents', description: 'Inspect identity cards, KYC and contracts' },
  { key: 'upload_documents', label: 'Upload Documents', category: 'Documents', description: 'Attach new confidential records and certificates' },
  { key: 'edit_attendance', label: 'Edit Attendance', category: 'Attendance', description: 'Manually alter punch records, overtime and timesheets' },
  { key: 'approve_attendance_regularization', label: 'Approve Attendance Regularization', category: 'Attendance', description: 'Sanction employee miss-punch and regularization requests' },
  { key: 'approve_leave', label: 'Approve Leave', category: 'Leave', description: 'Approve applied leave applications' },
  { key: 'reject_leave', label: 'Reject Leave', category: 'Leave', description: 'Decline leave applications with reason' },
  { key: 'create_tasks', label: 'Create Tasks', category: 'Tasks', description: 'Spawn new actionable assignments and work tickets' },
  { key: 'assign_tasks', label: 'Assign Tasks', category: 'Tasks', description: 'Delegate tasks to team members or departments' },
  { key: 'view_all_tasks', label: 'View All Tasks', category: 'Tasks', description: 'Global task board visibility across all departments' },
  { key: 'approve_salary_advance', label: 'Approve Advance Salary', category: 'Advance Salary', description: 'Authorize loan & advance applications up to policy cap' },
  { key: 'view_gps_location', label: 'View GPS Location', category: 'Tracking', description: 'View current coordinates and check-in positions' },
  { key: 'view_travel_history', label: 'View Employee Travel History', category: 'Tracking', description: 'Inspect historical breadcrumbs and odometer calculations' },
  { key: 'view_reports', label: 'View Reports', category: 'Reports', description: 'Access standard business analytics and dashboards' },
  { key: 'export_reports', label: 'Export Reports', category: 'Reports', description: 'Download CSV/Excel/PDF consolidated reports' },
  { key: 'schedule_reports', label: 'Schedule Reports', category: 'Reports', description: 'Create and manage recurring email report schedules' },
  { key: 'download_all_reports', label: 'Download All Reports', category: 'Reports', description: 'Bulk-download all authorized module reports in XLSX, ZIP, or PDF' },
  { key: 'view_unmasked_sensitive_ids', label: 'View Unmasked Bank / PAN / Aadhaar', category: 'Reports', description: 'View unmasked bank account, PAN, and Aadhaar values in reports and exports' },
  { key: 'manage_employees', label: 'Manage Employees', category: 'Administration', description: 'Add, archive, terminate and edit employee records' },
  { key: 'manage_roles', label: 'Manage Roles', category: 'Administration', description: 'Create, modify and duplicate organizational roles' },
  { key: 'manage_permissions', label: 'Manage Permissions', category: 'Administration', description: 'Adjust module permissions and data access levels' },
  { key: 'manage_hrms_settings', label: 'Manage HRMS Settings', category: 'Administration', description: 'Modify enterprise policies, time shifts and company details' },
];

interface TenantRbacStore {
  roles: RoleDefinition[];
  modules: ModuleDefinition[];
  permissionsByRole: Record<string, RolePermissionConfig>;
  auditLogs: PermissionAuditLog[];
  hydratedFromDb: boolean;
}

function buildBaselineRoles(): RoleDefinition[] {
  return [
    { id: 'role-ceo', name: 'CEO', description: 'Chief Executive Officer with comprehensive administrative authority and organizational visibility.', department: 'Executive Board', status: 'Active', isDefault: true, userCount: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'role-hr', name: 'HR', description: 'Human Resources Administrator overseeing employee profiles, payroll processing, leaves and compliance.', department: 'Human Resources', status: 'Active', isDefault: true, userCount: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'role-admin', name: 'Admin', description: 'System Administrator with control over software configurations, user roles, security policies and logs.', department: 'IT & Administration', status: 'Active', isDefault: true, userCount: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'role-manager', name: 'Manager', description: 'Departmental Manager managing direct reports, approving team leaves, attendance and reviewing performance.', department: 'Operations & Engineering', status: 'Active', isDefault: true, userCount: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'role-team-leader', name: 'Team Leader', description: 'Frontline leader monitoring daily task assignments, team shift rosters and shift attendance.', department: 'Operations', status: 'Active', isDefault: true, userCount: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'role-employee', name: 'Employee', description: 'Standard staff member with self-service access to punches, payslips, leave applications and personal data.', department: 'General Staff', status: 'Active', isDefault: true, userCount: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'role-accounts', name: 'Finance Manager', description: 'Accounts & Finance staff responsible for disbursement of CEO-approved financial requests, ledger tracking and payment recording.', department: 'Accounts & Finance', status: 'Active', isDefault: true, userCount: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  ];
}

function buildBaselinePermissions(modules: ModuleDefinition[]): Record<string, RolePermissionConfig> {
  const now = new Date().toISOString();
  const perms: Record<string, RolePermissionConfig> = {};

  const ceoModules: Record<string, PermissionAction[]> = {};
  modules.forEach((m) => {
    ceoModules[m.key] = m.key === 'accounts_payment' ? [] : [...ALL_ACTIONS];
  });
  perms['role-ceo'] = {
    roleId: 'role-ceo',
    roleName: 'CEO',
    dataAccess: 'all',
    modulePermissions: ceoModules,
    specialPermissions: SPECIAL_PERMISSIONS_CATALOG.map((sp) => sp.key),
    updatedAt: now,
    updatedBy: 'System',
  };

  const hrModules: Record<string, PermissionAction[]> = {};
  modules.forEach((m) => {
    if (['expenses', 'advance_salary', 'payroll'].includes(m.key)) {
      hrModules[m.key] = ['view', 'create', 'export'];
    } else if (m.key === 'accounts_payment' || m.key === 'petty_cash') {
      hrModules[m.key] = [];
    } else if (
      ['employees', 'attendance', 'face_attendance', 'shift', 'leave', 'holidays', 'overtime', 'tasks', 'field_allowance', 'gps_tracking', 'site_visit', 'reports', 'documents', 'notifications', 'dashboard', 'customer_data', 'whatsapp_crm', 'recruitment', 'call_tracking'].includes(m.key)
    ) {
      hrModules[m.key] = [...ALL_ACTIONS];
    } else if (m.key === 'assets') {
      hrModules[m.key] = ['view', 'create', 'edit', 'delete', 'export'];
    } else {
      hrModules[m.key] = ['view'];
    }
  });
  perms['role-hr'] = {
    roleId: 'role-hr',
    roleName: 'HR',
    dataAccess: 'all',
    modulePermissions: hrModules,
    specialPermissions: [
      'view_salary',
      'edit_salary',
      'process_payroll',
      'view_employee_documents',
      'upload_documents',
      'edit_attendance',
      'approve_attendance_regularization',
      'approve_leave',
      'reject_leave',
      'create_tasks',
      'assign_tasks',
      'view_all_tasks',
      'view_gps_location',
      'view_travel_history',
      'view_reports',
      'export_reports',
      'schedule_reports',
      'download_all_reports',
      'manage_employees',
      'manage_hrms_settings',
    ],
    updatedAt: now,
    updatedBy: 'System',
  };

  const adminModules: Record<string, PermissionAction[]> = {};
  modules.forEach((m) => {
    adminModules[m.key] = m.key === 'accounts_payment' ? [] : [...ALL_ACTIONS];
  });
  perms['role-admin'] = {
    roleId: 'role-admin',
    roleName: 'Admin',
    dataAccess: 'all',
    modulePermissions: adminModules,
    specialPermissions: SPECIAL_PERMISSIONS_CATALOG.map((sp) => sp.key),
    updatedAt: now,
    updatedBy: 'System',
  };

  perms['role-manager'] = {
    roleId: 'role-manager',
    roleName: 'Manager',
    dataAccess: 'department',
    modulePermissions: {
      dashboard: ['view'],
      employees: ['view'],
      attendance: ['view', 'create', 'approve', 'export'],
      face_attendance: ['view', 'create'],
      shift: ['view', 'assign'],
      leave: ['view', 'create', 'approve', 'reject'],
      holidays: ['view'],
      overtime: ['view', 'create', 'approve'],
      tasks: ['view', 'create', 'edit', 'assign'],
      performance: ['view', 'edit'],
      site_visit: ['view', 'create'],
      gps_tracking: ['view'],
      reports: ['view'],
      documents: ['view'],
      notifications: ['view'],
      assets: ['view'],
      customer_data: ['view', 'create'],
      whatsapp_crm: ['view', 'create'],
      call_tracking: ['view', 'create', 'edit', 'export'],
    },
    specialPermissions: ['approve_leave', 'reject_leave', 'create_tasks', 'assign_tasks', 'view_gps_location', 'view_reports'],
    updatedAt: now,
    updatedBy: 'System',
  };

  perms['role-team-leader'] = {
    roleId: 'role-team-leader',
    roleName: 'Team Leader',
    dataAccess: 'team',
    modulePermissions: {
      dashboard: ['view'],
      attendance: ['view', 'create'],
      face_attendance: ['view', 'create'],
      shift: ['view'],
      leave: ['view', 'create'],
      holidays: ['view'],
      tasks: ['view', 'create', 'edit', 'assign'],
      site_visit: ['view', 'create'],
      notifications: ['view'],
      assets: ['view'],
      customer_data: ['view', 'create'],
      call_tracking: ['view', 'create', 'edit', 'export'],
    },
    specialPermissions: ['create_tasks', 'assign_tasks'],
    updatedAt: now,
    updatedBy: 'System',
  };

  perms['role-employee'] = {
    roleId: 'role-employee',
    roleName: 'Employee',
    dataAccess: 'own',
    modulePermissions: {
      dashboard: ['view'],
      attendance: ['view', 'create'],
      face_attendance: ['view', 'create'],
      shift: ['view'],
      leave: ['view', 'create'],
      holidays: ['view'],
      overtime: ['view', 'create'],
      tasks: ['view', 'create', 'edit', 'assign'],
      payroll: ['view', 'export'],
      advance_salary: ['view', 'create'],
      expenses: ['view', 'create'],
      field_allowance: ['view', 'create'],
      gps_tracking: ['view', 'create'],
      site_visit: ['view', 'create'],
      documents: ['view'],
      notifications: ['view'],
      assets: ['view'],
      customer_data: ['view', 'create'],
      whatsapp_crm: ['view', 'create', 'edit'],
      call_tracking: ['view', 'create', 'edit'],
    },
    specialPermissions: ['create_tasks', 'assign_tasks'],
    updatedAt: now,
    updatedBy: 'System',
  };

  perms['role-accounts'] = {
    roleId: 'role-accounts',
    roleName: 'Finance Manager',
    dataAccess: 'own',
    modulePermissions: {
      dashboard: ['view'],
      attendance: ['view', 'create'],
      face_attendance: ['view', 'create'],
      shift: ['view'],
      leave: ['view', 'create'],
      holidays: ['view'],
      tasks: ['view', 'create', 'edit', 'assign'],
      payroll: ['view', 'export'],
      advance_salary: ['view', 'create', 'export'],
      expenses: ['view', 'create', 'export'],
      field_allowance: ['view', 'create', 'export'],
      petty_cash: ['view', 'create', 'export'],
      accounts_payment: ['view', 'create', 'export'],
      documents: ['view'],
      notifications: ['view'],
      assets: ['view'],
      customer_data: [...ALL_ACTIONS],
      whatsapp_crm: [...ALL_ACTIONS],
      call_tracking: ['view', 'create', 'edit'],
    },
    specialPermissions: ['create_tasks', 'assign_tasks', 'view_reports', 'export_reports'],
    updatedAt: now,
    updatedBy: 'System',
  };

  return perms;
}

export class RbacRepository {
  private tenantStores = new Map<string, TenantRbacStore>();

  private getTenantStore(companyId = 'company-a'): TenantRbacStore {
    const cleanCompanyId = String(companyId || 'company-a').trim() || 'company-a';
    let store = this.tenantStores.get(cleanCompanyId);
    if (!store) {
      const modules = CORE_MODULES.map((m) => ({ ...m }));
      store = {
        roles: buildBaselineRoles(),
        modules,
        permissionsByRole: buildBaselinePermissions(modules),
        auditLogs: [],
        hydratedFromDb: false,
      };
      this.tenantStores.set(cleanCompanyId, store);
    }
    return store;
  }

  public async hydrateTenantStore(companyId = 'company-a'): Promise<void> {
    const cleanCompanyId = String(companyId || 'company-a').trim() || 'company-a';
    const store = this.getTenantStore(cleanCompanyId);
    if (store.hydratedFromDb) return;
    try {
      if (!(await hasDatabaseTable('company_rbac_permissions'))) {
        store.hydratedFromDb = true;
        return;
      }
      const res = await query(
        `SELECT role_key, role_name, data_access, module_permissions, special_permissions, updated_by, updated_at
         FROM public.company_rbac_permissions
         WHERE company_id = $1`,
        [cleanCompanyId]
      );
      for (const row of res.rows) {
        const roleKey = String(row.role_key);
        const modPerms = typeof row.module_permissions === 'object' && row.module_permissions ? row.module_permissions : {};
        const specPerms = Array.isArray(row.special_permissions) ? row.special_permissions : [];
        if (!store.roles.some((r) => r.id === roleKey)) {
          store.roles.push({
            id: roleKey,
            name: String(row.role_name || roleKey),
            description: 'Custom company role',
            department: 'General',
            status: 'Active',
            isDefault: false,
            userCount: 0,
            createdAt: new Date(row.updated_at || Date.now()).toISOString(),
            updatedAt: new Date(row.updated_at || Date.now()).toISOString(),
          });
        }
        store.permissionsByRole[roleKey] = {
          roleId: roleKey,
          roleName: String(row.role_name || roleKey),
          dataAccess: (row.data_access || 'own') as DataAccessLevel,
          modulePermissions: modPerms,
          specialPermissions: specPerms,
          updatedAt: new Date(row.updated_at || Date.now()).toISOString(),
          updatedBy: row.updated_by ? String(row.updated_by) : 'Admin',
        };
      }
      store.hydratedFromDb = true;
    } catch {
      // Safe fallback in isolated non-DB unit tests
    }
  }

  private async persistRolePermissions(companyId: string, config: RolePermissionConfig): Promise<void> {
    try {
      if (!(await hasDatabaseTable('company_rbac_permissions'))) return;
      await query(
        `INSERT INTO public.company_rbac_permissions
           (company_id, role_key, role_name, data_access, module_permissions, special_permissions, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::text[], $7, NOW())
         ON CONFLICT (company_id, role_key) DO UPDATE SET
           role_name = EXCLUDED.role_name,
           data_access = EXCLUDED.data_access,
           module_permissions = EXCLUDED.module_permissions,
           special_permissions = EXCLUDED.special_permissions,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()`,
        [
          companyId,
          config.roleId,
          config.roleName,
          config.dataAccess,
          JSON.stringify(config.modulePermissions || {}),
          config.specialPermissions || [],
          config.updatedBy || 'Admin',
        ]
      );
    } catch {
      // Keep non-fatal if running in mocked unit test without DB
    }
  }

  public getAllRBACData(companyId = 'company-a'): RBACDataResponse {
    const store = this.getTenantStore(companyId);
    return {
      roles: [...store.roles],
      modules: [...store.modules],
      permissionsByRole: { ...store.permissionsByRole },
      specialPermissionsList: [...SPECIAL_PERMISSIONS_CATALOG],
      auditLogs: [...store.auditLogs].sort((a, b) => b.timestamp - a.timestamp),
    };
  }

  public getRoleById(id: string, companyId = 'company-a'): RoleDefinition | undefined {
    return this.getTenantStore(companyId).roles.find((r) => r.id === id);
  }

  public getRoleByName(name: string, companyId = 'company-a'): RoleDefinition | undefined {
    return this.getTenantStore(companyId).roles.find((r) => r.name.toLowerCase() === name.toLowerCase());
  }

  public getRolePermissions(roleIdOrName: string, companyId = 'company-a'): RolePermissionConfig | undefined {
    const store = this.getTenantStore(companyId);
    if (store.permissionsByRole[roleIdOrName]) {
      return store.permissionsByRole[roleIdOrName];
    }
    const clean = (roleIdOrName || '').toLowerCase().trim();
    if (clean === 'super admin' || clean === 'ceo' || clean.includes('ceo')) {
      return store.permissionsByRole['role-ceo'];
    }
    const role = store.roles.find(
      (r) =>
        r.id === roleIdOrName ||
        r.name.toLowerCase() === clean ||
        (clean.includes('hr') && r.name === 'HR') ||
        ((clean.includes('finance') || clean.includes('account')) && r.name === 'Finance Manager') ||
        (clean.includes('admin') && r.name === 'Admin')
    );
    if (role && store.permissionsByRole[role.id]) {
      return store.permissionsByRole[role.id];
    }
    return undefined;
  }

  public createRole(
    data: {
      name: string;
      description: string;
      department: string;
      status: 'Active' | 'Inactive';
      cloneFromRoleId?: string;
    },
    changedBy: string = 'Admin',
    companyId = 'company-a'
  ): RoleDefinition {
    const store = this.getTenantStore(companyId);
    const existing = this.getRoleByName(data.name, companyId);
    if (existing) {
      throw new Error(`Role with name "${data.name}" already exists.`);
    }

    const id = `role-${data.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${Date.now().toString().slice(-4)}`;
    const now = new Date().toISOString();

    const newRole: RoleDefinition = {
      id,
      name: data.name.trim(),
      description: data.description.trim(),
      department: data.department.trim() || 'General',
      status: data.status,
      isDefault: false,
      userCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    store.roles.push(newRole);

    if (data.cloneFromRoleId && store.permissionsByRole[data.cloneFromRoleId]) {
      const source = store.permissionsByRole[data.cloneFromRoleId];
      store.permissionsByRole[id] = {
        roleId: id,
        roleName: newRole.name,
        dataAccess: source.dataAccess,
        modulePermissions: JSON.parse(JSON.stringify(source.modulePermissions)),
        specialPermissions: [...source.specialPermissions],
        updatedAt: now,
        updatedBy: changedBy,
      };
    } else {
      store.permissionsByRole[id] = {
        roleId: id,
        roleName: newRole.name,
        dataAccess: 'own',
        modulePermissions: { dashboard: ['view'] },
        specialPermissions: [],
        updatedAt: now,
        updatedBy: changedBy,
      };
    }

    void this.persistRolePermissions(companyId, store.permissionsByRole[id]);
    this.appendAuditLog(
      {
        changedBy,
        role: newRole.name,
        permissionChanged: `Role created: ${newRole.name}`,
        oldPermission: 'None',
        newPermission: `Role registered with status "${newRole.status}" in department "${newRole.department}"`,
      },
      companyId
    );

    return newRole;
  }

  public updateRole(
    id: string,
    updates: {
      name?: string;
      description?: string;
      department?: string;
      status?: 'Active' | 'Inactive';
    },
    changedBy: string = 'Admin',
    companyId = 'company-a'
  ): RoleDefinition {
    const store = this.getTenantStore(companyId);
    const roleIndex = store.roles.findIndex((r) => r.id === id);
    if (roleIndex === -1) {
      throw new Error(`Role not found: ${id}`);
    }

    const currentRole = store.roles[roleIndex];
    const now = new Date().toISOString();

    const updatedRole: RoleDefinition = {
      ...currentRole,
      ...updates,
      updatedAt: now,
    };

    store.roles[roleIndex] = updatedRole;

    if (store.permissionsByRole[id] && updates.name) {
      store.permissionsByRole[id].roleName = updates.name;
      void this.persistRolePermissions(companyId, store.permissionsByRole[id]);
    }

    this.appendAuditLog(
      {
        changedBy,
        role: updatedRole.name,
        permissionChanged: `Role metadata updated: ${updatedRole.name}`,
        oldPermission: `${currentRole.name} (${currentRole.status})`,
        newPermission: `${updatedRole.name} (${updatedRole.status})`,
      },
      companyId
    );

    return updatedRole;
  }

  public duplicateRole(id: string, newName: string, changedBy: string = 'Admin', companyId = 'company-a'): RoleDefinition {
    const sourceRole = this.getRoleById(id, companyId);
    if (!sourceRole) {
      throw new Error(`Source role not found: ${id}`);
    }

    return this.createRole(
      {
        name: newName.trim(),
        description: `Duplicate of ${sourceRole.name}. ${sourceRole.description}`,
        department: sourceRole.department,
        status: 'Active',
        cloneFromRoleId: sourceRole.id,
      },
      changedBy,
      companyId
    );
  }

  public deleteRole(id: string, changedBy: string = 'Admin', companyId = 'company-a'): boolean {
    const store = this.getTenantStore(companyId);
    const role = store.roles.find((r) => r.id === id);
    if (!role) {
      throw new Error(`Role not found: ${id}`);
    }

    if (role.isDefault) {
      throw new Error(`Cannot delete core system default role "${role.name}".`);
    }

    store.roles = store.roles.filter((r) => r.id !== id);
    delete store.permissionsByRole[id];

    void query(
      `DELETE FROM public.company_rbac_permissions WHERE company_id = $1 AND role_key = $2`,
      [companyId, id]
    ).catch(() => {});

    this.appendAuditLog(
      {
        changedBy,
        role: role.name,
        permissionChanged: `Role deleted: ${role.name}`,
        oldPermission: `Role ${role.name} (${role.department})`,
        newPermission: 'Deleted',
      },
      companyId
    );

    return true;
  }

  public saveRolePermissions(
    roleId: string,
    updates: {
      dataAccess: DataAccessLevel;
      modulePermissions: Record<string, PermissionAction[]>;
      specialPermissions: string[];
    },
    changedBy: string = 'Admin',
    companyId = 'company-a'
  ): RolePermissionConfig {
    const store = this.getTenantStore(companyId);
    const role = store.roles.find((r) => r.id === roleId);
    if (!role) {
      throw new Error(`Role not found: ${roleId}`);
    }

    const previousConfig = store.permissionsByRole[roleId];
    const now = new Date().toISOString();

    const newConfig: RolePermissionConfig = {
      roleId,
      roleName: role.name,
      dataAccess: updates.dataAccess,
      modulePermissions: updates.modulePermissions,
      specialPermissions: updates.specialPermissions,
      updatedAt: now,
      updatedBy: changedBy,
    };

    store.permissionsByRole[roleId] = newConfig;
    void this.persistRolePermissions(companyId, newConfig);

    const diffs: string[] = [];
    if (previousConfig) {
      if (previousConfig.dataAccess !== updates.dataAccess) {
        diffs.push(`Data Access: "${previousConfig.dataAccess}" -> "${updates.dataAccess}"`);
      }

      const allModKeys = Array.from(
        new Set([...Object.keys(previousConfig.modulePermissions || {}), ...Object.keys(updates.modulePermissions || {})])
      );
      for (const mKey of allModKeys) {
        const oldActs = (previousConfig.modulePermissions[mKey] || []).sort().join(',');
        const newActs = (updates.modulePermissions[mKey] || []).sort().join(',');
        if (oldActs !== newActs) {
          diffs.push(`${mKey}: [${oldActs || 'none'}] -> [${newActs || 'none'}]`);
        }
      }

      const oldSpec = (previousConfig.specialPermissions || []).sort().join(',');
      const newSpec = (updates.specialPermissions || []).sort().join(',');
      if (oldSpec !== newSpec) {
        diffs.push(`Special: [${oldSpec || 'none'}] -> [${newSpec || 'none'}]`);
      }
    } else {
      diffs.push('Config initialized');
    }

    if (diffs.length > 0) {
      this.appendAuditLog(
        {
          changedBy,
          role: role.name,
          permissionChanged: `Permissions modified for ${role.name}`,
          oldPermission: previousConfig
            ? `DataAccess: ${previousConfig.dataAccess}, Spec: ${previousConfig.specialPermissions.length}`
            : 'None',
          newPermission: diffs.slice(0, 3).join('; ') + (diffs.length > 3 ? ` (+${diffs.length - 3} more)` : ''),
        },
        companyId
      );
    }

    return newConfig;
  }

  public addDynamicModule(
    moduleData: {
      key: string;
      name: string;
      category?: string;
      description?: string;
    },
    changedBy: string = 'Admin',
    companyId = 'company-a'
  ): ModuleDefinition {
    const store = this.getTenantStore(companyId);
    const key = moduleData.key.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const existing = store.modules.find((m) => m.key === key);
    if (existing) {
      throw new Error(`Module with key "${key}" already exists.`);
    }

    const newModule: ModuleDefinition = {
      id: `mod-custom-${Date.now()}`,
      key,
      name: moduleData.name.trim(),
      category: moduleData.category?.trim() || 'Custom Extensions',
      isCustom: true,
      description: moduleData.description?.trim() || `Dynamic extension module "${moduleData.name.trim()}"`,
    };

    store.modules.push(newModule);

    if (store.permissionsByRole['role-ceo']) {
      store.permissionsByRole['role-ceo'].modulePermissions[key] = [...ALL_ACTIONS];
    }
    if (store.permissionsByRole['role-admin']) {
      store.permissionsByRole['role-admin'].modulePermissions[key] = [...ALL_ACTIONS];
    }

    this.appendAuditLog(
      {
        changedBy,
        role: 'Global System',
        permissionChanged: `New Module Registered: ${newModule.name}`,
        oldPermission: 'Module Not Present',
        newPermission: `Module "${newModule.name}" (key: ${newModule.key}) added to dynamic registry`,
      },
      companyId
    );

    return newModule;
  }

  public appendAuditLog(
    entry: {
      changedBy: string;
      role: string;
      permissionChanged: string;
      oldPermission: string;
      newPermission: string;
    },
    companyId = 'company-a'
  ): PermissionAuditLog {
    const store = this.getTenantStore(companyId);
    const now = new Date();
    const dateStr = now.toISOString().split('T')[0];
    const timeStr = now.toTimeString().split(' ')[0];

    const log: PermissionAuditLog = {
      id: `audit-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      changedBy: entry.changedBy,
      role: entry.role,
      permissionChanged: entry.permissionChanged,
      oldPermission: entry.oldPermission,
      newPermission: entry.newPermission,
      date: dateStr,
      time: timeStr,
      timestamp: now.getTime(),
    };

    store.auditLogs.unshift(log);
    if (store.auditLogs.length > 500) {
      store.auditLogs.pop();
    }

    return log;
  }

  public getAuditLogs(companyId = 'company-a'): PermissionAuditLog[] {
    return [...this.getTenantStore(companyId).auditLogs];
  }
}

export const rbacRepository = new RbacRepository();
