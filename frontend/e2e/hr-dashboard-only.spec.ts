import { expect, test, type Page } from '@playwright/test';

const today = new Date();
const pad2 = (n: number) => String(n).padStart(2, '0');
const todayIso = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
const bday1Day = Math.min(28, today.getDate() + 1);
const bday2Day = Math.max(1, today.getDate() - 1);
const bday1Iso = `1995-${pad2(today.getMonth() + 1)}-${pad2(bday1Day)}`;
const bday2Iso = `1993-${pad2(today.getMonth() + 1)}-${pad2(bday2Day)}`;

const MOCK_EMPLOYEES = [
  {
    id: 'emp-uuid-001',
    employee_id: 'VRM-001',
    employeeId: 'VRM-001',
    first_name: 'Velmurugan',
    last_name: 'M',
    firstName: 'Velmurugan',
    lastName: 'M',
    email: 'ceo@businz.com',
    department: 'Management',
    designation: 'CEO',
    role: 'Super Admin',
    status: 'Active',
    company_id: 'company-a',
  },
  {
    id: 'emp-uuid-002',
    employee_id: 'EMP-006',
    employeeId: 'EMP-006',
    first_name: 'Pavithra',
    last_name: 'R',
    firstName: 'Pavithra',
    lastName: 'R',
    email: 'hr@businz.com',
    department: 'HR',
    designation: 'HR Manager',
    role: 'HR Manager',
    status: 'Active',
    company_id: 'company-a',
  },
  {
    id: 'emp-uuid-003',
    employee_id: 'EMP-011',
    employeeId: 'EMP-011',
    first_name: 'Arun Boopathi',
    last_name: 'M',
    firstName: 'Arun Boopathi',
    lastName: 'M',
    email: 'arun@businz.com',
    department: 'Engineering',
    designation: 'Senior Engineer',
    role: 'Employee',
    dob: bday1Iso,
    status: 'Active',
    company_id: 'company-a',
  },
  {
    id: 'emp-uuid-004',
    employee_id: 'EMP-012',
    employeeId: 'EMP-012',
    first_name: 'Manoj Raj',
    last_name: 'Selvaraj',
    firstName: 'Manoj Raj',
    lastName: 'Selvaraj',
    email: 'manoj@businz.com',
    department: 'Operations',
    designation: 'Operations Lead',
    role: 'Employee',
    dob: bday2Iso,
    status: 'Active',
    company_id: 'company-a',
  },
  {
    id: 'emp-uuid-005',
    employee_id: 'EMP-013',
    employeeId: 'EMP-013',
    first_name: 'Shinodh',
    last_name: 'G kurup',
    firstName: 'Shinodh',
    lastName: 'G kurup',
    email: 'shinodh@businz.com',
    department: 'Sales',
    designation: 'Sales Lead',
    role: 'Employee',
    status: 'Active',
    company_id: 'company-a',
  },
  {
    id: 'emp-uuid-006',
    employee_id: 'EMP-014',
    employeeId: 'EMP-014',
    first_name: 'Vijay',
    last_name: 'F',
    firstName: 'Vijay',
    lastName: 'F',
    email: 'vijay@businz.com',
    department: 'Accounts',
    designation: 'Accounts Executive',
    role: 'Finance Manager',
    status: 'Active',
    company_id: 'company-a',
  },
  {
    id: 'emp-uuid-007',
    employee_id: 'EMP-015',
    employeeId: 'EMP-015',
    first_name: 'Dhanasekar',
    last_name: 'J',
    firstName: 'Dhanasekar',
    lastName: 'J',
    email: 'dhana@businz.com',
    department: 'Marketing',
    designation: 'Growth Specialist',
    role: 'Employee',
    status: 'Active',
    company_id: 'company-a',
  },
];

const MOCK_ATTENDANCE = [
  {
    id: 'att-1',
    employee_id: 'EMP-006',
    date: todayIso,
    shift_date: todayIso,
    check_in: '09:15 AM',
    check_out: '',
    working_hours: 0,
    status: 'Present',
    late_status: 'On Time',
    method: 'Face Scan',
    employees: { employee_id: 'EMP-006', first_name: 'Pavithra', last_name: 'R' },
  },
  {
    id: 'att-2',
    employee_id: 'EMP-011',
    date: todayIso,
    shift_date: todayIso,
    check_in: '09:20 AM',
    check_out: '',
    working_hours: 0,
    status: 'Present',
    late_status: 'On Time',
    method: 'Face Scan',
    employees: { employee_id: 'EMP-011', first_name: 'Arun Boopathi', last_name: 'M' },
  },
  {
    id: 'att-3',
    employee_id: 'EMP-012',
    date: todayIso,
    shift_date: todayIso,
    check_in: '10:05 AM',
    check_out: '',
    working_hours: 0,
    status: 'Late',
    late_status: 'Late (>30m)',
    method: 'Face Scan',
    employees: { employee_id: 'EMP-012', first_name: 'Manoj Raj', last_name: 'Selvaraj' },
  },
  {
    id: 'att-4',
    employee_id: 'EMP-013',
    date: todayIso,
    shift_date: todayIso,
    check_in: '09:10 AM',
    check_out: '03:00 PM',
    working_hours: 5.8,
    status: 'Present',
    late_status: 'On Time',
    method: 'Face Scan',
    employees: { employee_id: 'EMP-013', first_name: 'Shinodh', last_name: 'G kurup' },
  },
];

const MOCK_TASKS = [
  {
    id: 'task-1',
    title: 'Expo work',
    description: 'Coordinate exhibition booth materials',
    priority: 'Urgent',
    due_date: '2026-11-21',
    overall_status: 'IN_PROGRESS',
    department: 'Sales',
    assigned_by: 'Velmurugan M',
    task_data: {
      assignees: [{ employeeId: 'EMP-013', employeeName: 'Shinodh G kurup', individualStatus: 'In Progress', progressPercentage: 30 }],
    },
  },
  {
    id: 'task-2',
    title: 'Collect stock area invoice',
    description: 'Follow up with warehouse vendor',
    priority: 'High',
    due_date: '2026-11-19',
    overall_status: 'IN_PROGRESS',
    department: 'Accounts',
    assigned_by: 'Velmurugan M',
    task_data: {
      assignees: [{ employeeId: 'EMP-014', employeeName: 'Vijay F', individualStatus: 'In Progress', progressPercentage: 40 }],
    },
  },
  {
    id: 'task-3',
    title: 'Pipeline list',
    description: 'Finalize Q4 enterprise prospects',
    priority: 'High',
    due_date: '2026-11-19',
    overall_status: 'IN_PROGRESS',
    department: 'Marketing',
    assigned_by: 'Velmurugan M',
    task_data: {
      assignees: [{ employeeId: 'EMP-015', employeeName: 'Dhanasekar J', individualStatus: 'In Progress', progressPercentage: 50 }],
    },
  },
  {
    id: 'task-4',
    title: 'HRMS CORRECTIONS',
    description: 'Audit shift roster records',
    priority: 'High',
    due_date: '2026-11-17',
    overall_status: 'IN_PROGRESS',
    department: 'Engineering',
    assigned_by: 'Velmurugan M',
    task_data: {
      assignees: [{ employeeId: 'EMP-011', employeeName: 'Arun Boopathi M', individualStatus: 'In Progress', progressPercentage: 60 }],
    },
  },
];

async function setupDashboardMocks(page: Page, user: Record<string, any>) {
  const token = 'vrm_session_' + Buffer.from(JSON.stringify(user)).toString('base64');
  await page.addInitScript(({ token, user }: any) => {
    localStorage.clear();
    localStorage.setItem('vrm_auth_token', token);
    localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
    localStorage.setItem('vrm_active_module', 'dashboard');
  }, { token, user });

  await page.route('**/api/v1/**', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });

  await page.route('**/api/v1/auth/me**', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: user }),
    });
  });

  await page.route('**/api/v1/employees**', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: MOCK_EMPLOYEES }),
    });
  });

  await page.route('**/rest/v1/**', async route => {
    const url = route.request().url();
    if (url.includes('/employees')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_EMPLOYEES) });
      return;
    }
    if (url.includes('/attendance_records')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_ATTENDANCE) });
      return;
    }
    if (url.includes('/enterprise_tasks')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_TASKS) });
      return;
    }
    if (url.includes('/leave_requests')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
}

test.describe('HR Dashboard Isolation — Matches Reference Image Without Altering CEO, Employee, or Accounts', () => {
  test('1. HR Manager sees dedicated 5-KPI + 4-Card HR Dashboard matching reference screenshot', async ({ page }) => {
    const hrUser = {
      id: 'emp-uuid-002',
      name: 'Pavithra R',
      email: 'hr@businz.com',
      role: 'HR Manager',
      employeeId: 'EMP-006',
      department: 'HR',
      designation: 'HR Manager',
      company_id: 'company-a',
      companyId: 'company-a',
    };

    await page.setViewportSize({ width: 1440, height: 900 });
    await setupDashboardMocks(page, hrUser);
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    const hrView = page.getByTestId('hr-dashboard-view');
    await expect(hrView).toBeVisible({ timeout: 20000 });

    // Must NOT render CEO Dashboard or Employee Dashboard KPIs
    await expect(page.locator('.ceo-dashboard-page-wrapper')).toHaveCount(0);
    await expect(page.getByTestId('desktop-kpi-today-status')).toHaveCount(0);

    // Welcome Banner: Greeting + Filter + View Reports, NO Face Scan button
    await expect(hrView.getByRole('heading', { name: /Welcome back, Pavithra R!/i })).toBeVisible();
    await expect(hrView.getByRole('button', { name: 'Filter Attendance' })).toBeVisible();
    await expect(hrView.getByRole('button', { name: 'View Reports' })).toBeVisible();
    await expect(hrView.getByRole('button', { name: /Face Scan/i })).toHaveCount(0);

    // Row 1: All 5 KPI Cards on one single horizontal row
    for (const label of ['TOTAL STAFF', 'PRESENT TODAY', 'ABSENT TODAY', 'EARLY PUNCH OUT', 'MISSED PUNCH']) {
      await expect(hrView.getByText(label, { exact: true }).first()).toBeVisible();
    }
    const kpiCards = hrView.locator('.kpi-grid.compact .kpi-card');
    await expect(kpiCards).toHaveCount(5);
    const kpiYs = await kpiCards.evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().y)));
    expect(Math.max(...kpiYs) - Math.min(...kpiYs)).toBeLessThanOrEqual(4);

    // Row 2: All 4 Widget Cards on one single horizontal 4-column row
    const widgetGrid = hrView.locator('.hr-dashboard-widget-grid');
    const widgetCards = widgetGrid.locator(':scope > .dashboard-widget-card');
    await expect(widgetCards).toHaveCount(4);
    const widgetYs = await widgetCards.evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().y)));
    expect(Math.max(...widgetYs) - Math.min(...widgetYs)).toBeLessThanOrEqual(4);

    // Card 1: ATTENDANCE BY STATUS
    await expect(widgetGrid.getByText('ATTENDANCE BY STATUS')).toBeVisible();
    await expect(widgetGrid.getByText(/TOTAL STAFF/i).first()).toBeVisible();

    // Card 2: PENDING LEAVES (0)
    await expect(widgetGrid.getByText(/Pending Leaves \(0\)/i)).toBeVisible();
    await expect(widgetGrid.getByText('No pending leave approvals')).toBeVisible();
    await expect(widgetGrid.getByRole('button', { name: /Leave Management/i })).toBeVisible();

    // Card 3: TASKS DUE SOON (4) with Assigned: ... (not My Tasks)
    await expect(widgetGrid.getByText(/Tasks Due Soon \(4\)/i)).toBeVisible();
    await expect(widgetGrid.getByText('Expo work')).toBeVisible();
    await expect(widgetGrid.getByText(/Assigned: Shinodh G kurup/i)).toBeVisible();

    // Card 4: CELEBRATIONS with birthdays this week
    await expect(widgetGrid.getByText('Celebrations', { exact: false }).first()).toBeVisible();
    await expect(widgetGrid.getByText(/2 This Week/i)).toBeVisible();
    await expect(widgetGrid.getByText('Arun Boopathi M', { exact: true })).toBeVisible();

    await page.screenshot({ path: 'e2e/screenshots/hr-dashboard-desktop.png', fullPage: true });

    // Also verify 4-column single-row alignment at 1280x800 laptop viewport
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(200);
    const widgetYs1280 = await widgetCards.evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().y)));
    expect(Math.max(...widgetYs1280) - Math.min(...widgetYs1280)).toBeLessThanOrEqual(4);
  });

  test('2. CEO Dashboard stays 100% unchanged (renders CeoDashboardView)', async ({ page }) => {
    const ceoUser = {
      id: 'emp-uuid-001',
      name: 'Velmurugan M',
      email: 'ceo@businz.com',
      role: 'Super Admin',
      employeeId: 'VRM-001',
      department: 'Management',
      designation: 'CEO',
      company_id: 'company-a',
      companyId: 'company-a',
    };

    await page.setViewportSize({ width: 1440, height: 900 });
    await setupDashboardMocks(page, ceoUser);
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    await expect(page.locator('.ceo-dashboard-page-wrapper')).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('hr-dashboard-view')).toHaveCount(0);
    await expect(page.getByText('Over Due Task')).toBeVisible();
  });

  test('3. Employee Dashboard stays 100% unchanged', async ({ page }) => {
    const employeeUser = {
      id: 'emp-uuid-003',
      name: 'Arun Boopathi M',
      email: 'arun@businz.com',
      role: 'Employee',
      employeeId: 'EMP-011',
      department: 'Engineering',
      designation: 'Senior Engineer',
      company_id: 'company-a',
      companyId: 'company-a',
    };

    await page.setViewportSize({ width: 1440, height: 900 });
    await setupDashboardMocks(page, employeeUser);
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    const empView = page.getByTestId('employee-dashboard-view');
    await expect(empView).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('hr-dashboard-view')).toHaveCount(0);
    await expect(page.locator('.ceo-dashboard-page-wrapper')).toHaveCount(0);
    await expect(empView.getByTestId('desktop-kpi-today-status')).toBeVisible();
    await expect(empView.getByText('UPCOMING HOLIDAYS', { exact: true })).toBeVisible();
    await expect(empView.getByText(/My Tasks \(/i)).toBeVisible();
    await expect(empView.getByRole('button', { name: /Face Scan/i })).toBeVisible();
  });

  test('4. Accounts Dashboard stays 100% unchanged', async ({ page }) => {
    const accountsUser = {
      id: 'emp-uuid-006',
      name: 'Vijay F',
      email: 'vijay@businz.com',
      role: 'Finance Manager',
      employeeId: 'EMP-014',
      department: 'Accounts',
      designation: 'Accounts Executive',
      company_id: 'company-a',
      companyId: 'company-a',
    };

    await page.setViewportSize({ width: 1440, height: 900 });
    await setupDashboardMocks(page, accountsUser);
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    const accountsView = page.getByTestId('employee-dashboard-view');
    await expect(accountsView).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('hr-dashboard-view')).toHaveCount(0);
    await expect(page.locator('.ceo-dashboard-page-wrapper')).toHaveCount(0);
    await expect(accountsView.getByTestId('desktop-kpi-today-status')).toBeVisible();
    await expect(accountsView.getByText('UPCOMING HOLIDAYS', { exact: true })).toBeVisible();
    await expect(accountsView.getByText(/My Tasks \(/i)).toBeVisible();
    await expect(accountsView.getByRole('button', { name: /Face Scan/i })).toBeVisible();
  });

  test('5. HR staff with HR Admin / HR department also gets the HR Dashboard', async ({ page }) => {
    const hrExecUser = {
      id: 'emp-uuid-009',
      name: 'Divya HR',
      email: 'hr-exec@businz.com',
      role: 'HR Admin',
      employeeId: 'EMP-008',
      department: 'Human Resources',
      designation: 'HR Executive',
      company_id: 'company-a',
      companyId: 'company-a',
    };

    await page.setViewportSize({ width: 1440, height: 900 });
    await setupDashboardMocks(page, hrExecUser);
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    const hrView = page.getByTestId('hr-dashboard-view');
    await expect(hrView).toBeVisible({ timeout: 20000 });
    await expect(page.locator('.ceo-dashboard-page-wrapper')).toHaveCount(0);
    await expect(hrView.getByText('ATTENDANCE BY STATUS')).toBeVisible();
    await expect(hrView.getByText(/Tasks Due Soon \(/i)).toBeVisible();
  });
});
