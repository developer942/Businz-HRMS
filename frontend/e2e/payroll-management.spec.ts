import { expect, test } from '@playwright/test';

const CEO_USER = {
  id: '11111111-1111-4111-8111-111111111101',
  name: 'Velmurugan M',
  email: 'ceo@vrmstructures.in',
  role: 'Super Admin',
  employeeId: 'VRM-001',
  department: 'Management',
  designation: 'CEO',
  company_id: 'company-a',
  companyId: 'company-a',
};

const PAYROLL_FIXTURE = [
  {
    id: 'PAY-2026-12-VRM-045',
    companyId: 'company-a',
    employeeId: 'VRM-045',
    employeeName: 'Mumtazsulthana A',
    department: 'Production Head',
    designation: 'Lead',
    month: 'December',
    year: 2026,
    basicSalary: 12833,
    hra: 11229,
    da: 6417,
    conveyance: 1604,
    allowances: 19250,
    withPf: false,
    overtimeHours: 0,
    overtimeAmount: 0,
    epfDeduction: 0,
    esiDeduction: 0,
    professionalTax: 0,
    workingDays: 23,
    presentDays: 22.5,
    paidWeekOffDays: 4,
    paidHolidayDays: 1,
    paidLeaveDays: 0,
    lopDays: 0.5,
    totalPaidDays: 27.5,
    calendarDays: 30,
    netSalary: 32083,
    status: 'Processed',
  },
  {
    id: 'PAY-2026-12-VRM-026',
    companyId: 'company-a',
    employeeId: 'VRM-026',
    employeeName: 'Annamalaiyar AR',
    department: 'DEVELOPER',
    designation: 'Engineer',
    month: 'December',
    year: 2026,
    basicSalary: 11200,
    hra: 9800,
    da: 5600,
    conveyance: 1400,
    allowances: 16800,
    withPf: true,
    overtimeHours: 4.5,
    overtimeAmount: 720,
    overtimeRate: 160,
    epfDeduction: 1800,
    esiDeduction: 184,
    professionalTax: 200,
    workingDays: 24,
    presentDays: 24,
    paidWeekOffDays: 5,
    paidHolidayDays: 1,
    paidLeaveDays: 0,
    lopDays: 0,
    totalPaidDays: 30,
    calendarDays: 30,
    netSalary: 26536,
    status: 'Processed',
  },
  {
    id: 'PAY-2026-12-VRM-003',
    companyId: 'company-a',
    employeeId: 'VRM-003',
    employeeName: 'Kaleeshwari Perumal',
    department: 'Production',
    designation: 'Operator',
    month: 'December',
    year: 2026,
    basicSalary: 6000,
    hra: 5250,
    da: 3000,
    conveyance: 750,
    allowances: 9000,
    withPf: true,
    overtimeHours: 0,
    overtimeAmount: 0,
    epfDeduction: 1080,
    esiDeduction: 202.5,
    professionalTax: 0,
    workingDays: 24,
    presentDays: 24,
    paidWeekOffDays: 5,
    paidHolidayDays: 1,
    paidLeaveDays: 0,
    lopDays: 0,
    totalPaidDays: 30,
    calendarDays: 30,
    netSalary: 13717.5,
    status: 'Paid',
  },
];

test('Payroll Management removes Recalculate button, shows Auto-synced pill, and renders clean aligned table', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  const token = 'vrm_session_' + Buffer.from(JSON.stringify(CEO_USER)).toString('base64');
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('vrm_auth_token', token);
      localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
    },
    { token, user: CEO_USER }
  );

  const mockEmployees = PAYROLL_FIXTURE.map(p => ({
    id: `uuid-${p.employeeId}`,
    company_id: p.companyId,
    employee_id: p.employeeId,
    first_name: p.employeeName.split(' ')[0],
    last_name: p.employeeName.split(' ').slice(1).join(' '),
    department: p.department,
    designation: p.designation,
    status: 'Active',
    employment_status: 'Active',
    with_pf: p.withPf,
    basic_salary: p.basicSalary,
    salary_details: {
      basic: p.basicSalary,
      hra: p.hra,
      da: p.da,
      conveyance: p.conveyance,
      grossSalary: p.basicSalary + p.allowances,
      withPf: p.withPf,
    },
  }));

  const mockPayrollRows = PAYROLL_FIXTURE.map(p => ({
    id: p.id,
    company_id: p.companyId,
    employee_id: `uuid-${p.employeeId}`,
    payroll_month: '2026-12-01',
    basic_salary: p.basicSalary,
    allowances: p.allowances,
    hra: p.hra,
    da: p.da,
    conveyance: p.conveyance,
    tax_deduction: p.epfDeduction + p.esiDeduction + p.professionalTax,
    net_salary: p.netSalary,
    working_days: p.workingDays,
    present_days: p.presentDays,
    status: p.status,
  }));

  const mockSettings = [
    { setting_key: 'payroll_records_data', setting_val: PAYROLL_FIXTURE },
    {
      setting_key: 'payroll_settings_config',
      setting_val: {
        salaryComponents: [
          { id: 'c-basic', name: 'BASIC SALARY', type: 'EARNING', calculationMethod: 'PERCENTAGE', defaultValue: 40, active: true },
          { id: 'c-hra', name: 'House Rent Allowance', type: 'EARNING', calculationMethod: 'PERCENTAGE', defaultValue: 35, active: true },
          { id: 'c-da', name: 'Dearness Allowance', type: 'EARNING', calculationMethod: 'PERCENTAGE', defaultValue: 20, active: true },
          { id: 'c-conv', name: 'Conveyance', type: 'EARNING', calculationMethod: 'PERCENTAGE', defaultValue: 5, active: true },
        ],
      },
    },
  ];

  const handleDataTableRoute = async (route: any) => {
    const url = route.request().url();
    if (url.includes('company_settings')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockSettings) });
      return;
    }
    if (url.includes('/payroll_records')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockPayrollRows) });
      return;
    }
    if (url.includes('/employees')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockEmployees) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  };

  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/v1/data/')) {
      return handleDataTableRoute(route);
    }
    if (url.includes('/api/v1/employees')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: mockEmployees }),
      });
      return;
    }
    if (url.includes('/payroll/records')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: PAYROLL_FIXTURE }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });

  await page.route('**/rest/v1/**', handleDataTableRoute);

  await page.goto('/', { waitUntil: 'domcontentloaded' });

  const sidebar = page.locator('aside.hrms-sidebar');
  await expect(sidebar).toBeVisible({ timeout: 15000 });
  await sidebar.hover();
  const payrollNav = sidebar.locator('a').filter({ hasText: /^Payroll$/i }).first();
  await expect(payrollNav).toBeVisible({ timeout: 10000 });
  await payrollNav.click();
  await page.mouse.move(700, 300);
  await page.waitForTimeout(400);

  await expect(page.getByRole('heading', { name: 'Payroll Management', level: 1 })).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole('button', { name: /Recalculate \/ Revise Payroll/i })).toHaveCount(0);

  // Trigger batch processing if not already hydrated from local/mock DB
  const processBtn = page.getByRole('button', { name: /Process .* Batch/i });
  if (await page.locator('.payroll-clean-table tbody tr td', { hasText: /No payslip records/i }).count()) {
    await processBtn.click();
  }

  await expect(page.getByText(/Auto-synced with attendance/i)).toBeVisible({ timeout: 10000 });
  await expect(page.locator('.payroll-clean-table tbody tr')).toHaveCount(3, { timeout: 10000 });

  await page.screenshot({
    path: 'C:/Users/ahile/.gemini/antigravity/brain/e633932c-698a-41cd-aa42-77304f1f7385/payroll-management-clean.png',
    fullPage: true,
  });
});
