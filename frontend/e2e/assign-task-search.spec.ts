import { expect, test } from '@playwright/test';
import * as path from 'path';

const EMPLOYEE_USER = {
  id: '22222222-2222-4222-8222-222222222227',
  name: 'Ahilesh K',
  email: 'ahilesh@vrmstructures.in',
  role: 'Employee',
  employeeId: 'VRM-027',
  department: 'Technical',
  designation: 'Developer',
  company_id: 'company-a',
  companyId: 'company-a',
};

const DEPARTMENTS = [
  { id: 'dept-acc', name: 'Accounts', code: 'ACC' },
  { id: 'dept-sales', name: 'SALES', code: 'SAL' },
  { id: 'dept-hr', name: 'HR', code: 'HR' },
  { id: 'dept-tech', name: 'Technical', code: 'TECH' },
];

const ASSIGNABLE_DIRECTORY = [
  {
    id: 'emp-ceo',
    employeeId: 'VRM-001',
    firstName: 'Velmurugan',
    lastName: 'M',
    department: 'Management',
    designation: 'CEO',
    role: 'CEO',
    status: 'Active',
    accountStatus: 'ACTIVE',
    email: 'ceo@vrmstructures.in',
  },
  {
    id: 'emp-self',
    employeeId: 'VRM-027',
    firstName: 'Ahilesh',
    lastName: 'K',
    department: 'Technical',
    designation: 'Developer',
    role: 'Employee',
    status: 'Active',
    accountStatus: 'ACTIVE',
    email: 'ahilesh@vrmstructures.in',
  },
  {
    id: 'emp-acc-1',
    employeeId: 'VRM-014',
    firstName: 'Ajith',
    lastName: 'R',
    department: 'Accounts',
    designation: 'Accounts Executive',
    role: 'Employee',
    status: 'Active',
    accountStatus: 'ACTIVE',
    email: 'ajith@vrmstructures.in',
  },
  {
    id: 'emp-acc-2',
    employeeId: 'VRM-031',
    firstName: 'Kavitha',
    lastName: 'M',
    department: 'Accounts',
    designation: 'Senior Accountant',
    role: 'Employee',
    status: 'Active',
    accountStatus: 'ACTIVE',
    email: 'kavitha@vrmstructures.in',
  },
  {
    id: 'emp-sales-1',
    employeeId: 'VRM-002',
    firstName: 'Manoj Raj',
    lastName: 'Selvaraj',
    department: 'SALES',
    designation: 'BDE-Manager',
    role: 'Employee',
    status: 'Active',
    accountStatus: 'ACTIVE',
    email: 'manoj@vrmstructures.in',
  },
  {
    id: 'emp-sales-2',
    employeeId: 'VRM-009',
    firstName: 'Sanjay',
    lastName: 'Kumar',
    department: 'SALES',
    designation: 'BDE(Sales)',
    role: 'Employee',
    status: 'Active',
    accountStatus: 'ACTIVE',
    email: 'sanjay@vrmstructures.in',
  },
  {
    id: 'emp-hr-1',
    employeeId: 'VRM-010',
    firstName: 'Pavithra',
    lastName: 'Ravi',
    department: 'HR',
    designation: 'HR Manager',
    role: 'HR Manager',
    status: 'Active',
    accountStatus: 'ACTIVE',
    email: 'pavithra@vrmstructures.in',
  },
];

test('Employee role sees department employees in Assign Task and selects via Search Bar (no dropdown)', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 840 });
  const token = 'vrm_session_' + Buffer.from(JSON.stringify(EMPLOYEE_USER)).toString('base64');

  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('vrm_auth_token', token);
    localStorage.setItem('vrm_hrms_token', token);
    localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
    sessionStorage.setItem('vrm_active_module', 'tasks');
  }, { token, user: EMPLOYEE_USER });

  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/v1/auth/me')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, user: EMPLOYEE_USER }) });
      return;
    }
    if (url.includes('/api/v1/employees/assignable-directory')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: ASSIGNABLE_DIRECTORY }) });
      return;
    }
    // Simulate exact production RBAC: /api/v1/employees returns ONLY self for Employee role!
    if (url.includes('/api/v1/employees')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [
            {
              id: EMPLOYEE_USER.id,
              employee_id: EMPLOYEE_USER.employeeId,
              employeeId: EMPLOYEE_USER.employeeId,
              first_name: 'Ahilesh',
              last_name: 'K',
              email: EMPLOYEE_USER.email,
              department: EMPLOYEE_USER.department,
              designation: EMPLOYEE_USER.designation,
              role: 'Employee',
              status: 'Active',
              company_id: 'company-a',
            },
          ],
        }),
      });
      return;
    }
    if (url.includes('/api/v1/departments') || url.includes('/api/v1/data/departments')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(DEPARTMENTS) });
      return;
    }
    if (url.includes('/api/v1/data/company_settings')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ setting_key: 'departments_data', setting_val: DEPARTMENTS }]),
      });
      return;
    }
    if (url.includes('/api/v1/data/')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
  });

  await page.route('**/rest/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('departments')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(DEPARTMENTS) });
      return;
    }
    if (url.includes('company_settings')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ setting_key: 'departments_data', setting_val: DEPARTMENTS }]),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.hrms-layout')).toBeVisible({ timeout: 20000 });

  // Open Assign Task modal
  const assignTaskBtn = page.getByRole('button', { name: /Assign Task|New Task/i }).first();
  await expect(assignTaskBtn).toBeVisible({ timeout: 15000 });
  await assignTaskBtn.click();

  const form = page.locator('#assign-task-clean-form');
  await expect(form).toBeVisible({ timeout: 10000 });

  // Confirm Assigned By is Ahilesh K (Employee)
  await expect(form.locator('input[disabled]').first()).toHaveValue('Ahilesh K (Employee)');

  // Select Department = Accounts
  const deptSelect = form.getByTestId('task-department-select');
  await deptSelect.selectOption('Accounts');

  // Verify Responsible Person uses a Search Bar combobox (NOT a native <select>!)
  const respSearch = form.getByTestId('task-responsible-search-input');
  await expect(respSearch).toBeVisible();
  await expect(form.locator('select')).toHaveCount(2); // ONLY Department + Priority

  // Click Responsible Person Search Bar and verify Accounts employees appear (NO "No employees in Accounts"!)
  await respSearch.click();
  const results = form.getByTestId('task-responsible-search-results');
  await expect(results).toBeVisible();
  await expect(results).toContainText('Ajith R');
  await expect(results).toContainText('VRM-014');
  await expect(results).toContainText('Kavitha M');
  // Must NOT show self (Ahilesh K) or CEO (Velmurugan M) or SALES employees when Accounts is selected
  await expect(results).not.toContainText('Ahilesh K');
  await expect(results).not.toContainText('Velmurugan M');
  await expect(results).not.toContainText('Manoj Raj Selvaraj');

  const artifactDir = 'C:/Users/ahile/.gemini/antigravity/brain/e633932c-698a-41cd-aa42-77304f1f7385';
  await page.screenshot({ path: path.join(artifactDir, 'assign-task-employee-search.png') });

  // Search by name inside Accounts and select Kavitha M
  await respSearch.fill('Kavitha');
  await expect(results).toContainText('Kavitha M');
  await expect(results).not.toContainText('Ajith R');
  await results.getByRole('option', { name: /Kavitha M/ }).click();

  await expect(results).toBeHidden();
  await expect(respSearch).toHaveValue(/Kavitha M/);
  await expect(form).toContainText('Kavitha M');

  // Switch Department to SALES and search by employee ID (VRM-009 -> Sanjay Kumar)
  await deptSelect.selectOption('SALES');
  await respSearch.click();
  await respSearch.fill('VRM-009');
  await expect(results).toContainText('Sanjay Kumar');
  await expect(results).not.toContainText('Manoj Raj Selvaraj');
  await page.screenshot({ path: path.join(artifactDir, 'assign-task-sales-search.png') });
  await respSearch.press('Enter');
  await expect(respSearch).toHaveValue(/Sanjay Kumar/);
});
