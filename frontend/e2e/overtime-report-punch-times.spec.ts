import { expect, test } from '@playwright/test';
import * as fs from 'fs';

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

test('Attendance Reports > Overtime Hours shows Punch In and Punch Out times in table and exports', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const todayIso = `${yyyy}-${mm}-${String(Math.max(1, Math.min(now.getDate(), 28))).padStart(2, '0')}`;

  const token = 'vrm_session_' + Buffer.from(JSON.stringify(CEO_USER)).toString('base64');
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('vrm_auth_token', token);
      localStorage.setItem('vrm_hrms_token', token);
      localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
      sessionStorage.setItem('vrm_active_module', 'reports');
    },
    { token, user: CEO_USER }
  );

  const mockEmployees = [
    {
      id: 'emp-003',
      employee_id: 'VRM-003',
      employeeId: 'VRM-003',
      first_name: 'Kaleeshwari',
      last_name: 'Perumal',
      firstName: 'Kaleeshwari',
      lastName: 'Perumal',
      department: 'Production',
      designation: 'Machine operator',
      joining_date: '2024-01-27',
      joiningDate: '2024-01-27',
      basic_salary: 6000,
      basicSalary: 6000,
      status: 'Active',
      company_id: 'company-a',
      salary_details: { monthlyCtc: 15000 },
      salaryDetails: { monthlyCtc: 15000 },
    },
  ];

  const mockAttendance = [
    {
      id: 'att-ot-1',
      employee_id: 'emp-003',
      employees: { employee_id: 'VRM-003', first_name: 'Kaleeshwari', last_name: 'Perumal' },
      date: todayIso,
      shift_date: todayIso,
      check_in: '09:05 AM',
      check_out: '07:24 PM',
      working_hours: 10.32,
      status: 'Present',
      late_status: 'On Time',
      method: 'Face Recognition',
    },
  ];

  const mockCompanySettings = [
    {
      setting_key: 'department_ot_policies_data',
      setting_val: [
        { id: 'DOT-PROD', department: 'Production', otAllowed: true, standardShiftHours: 9, effectiveFrom: '2026-01-01' },
      ],
    },
  ];

  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/company_settings')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockCompanySettings) });
      return;
    }
    if (url.includes('/api/v1/employees')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: mockEmployees }),
      });
      return;
    }
    if (url.includes('/api/v1/attendance')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: mockAttendance }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });

  const handleDataRoute = async (route: any) => {
    const url = route.request().url();
    if (url.includes('/company_settings')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockCompanySettings) });
      return;
    }
    if (url.includes('/employees')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockEmployees) });
      return;
    }
    if (url.includes('/attendance')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockAttendance) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  };

  await page.route('**/api/v1/data/**', handleDataRoute);
  await page.route('**/rest/v1/**', handleDataRoute);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });

  // Switch to Overtime Hours report card
  const otCard = page.getByText('Calculated overtime list');
  await expect(otCard).toBeVisible({ timeout: 15000 });
  await otCard.click();

  const table = page.getByTestId('overtime-report-table');
  await expect(table).toBeVisible({ timeout: 10000 });

  // Verify exact column headers include Punch In and Punch Out right after Date
  const headers = await table.locator('thead th').allInnerTexts();
  expect(headers).toEqual([
    '#',
    'Employee',
    'Date',
    'Punch In',
    'Punch Out',
    'Standard Hours',
    'Total Hours',
    'OT Logged',
    'Multiplier',
    'OT Amount',
  ]);

  // Verify row renders Kaleeshwari Perumal's Punch In & Punch Out times cleanly
  const firstRow = table.locator('tbody tr').first();
  await expect(firstRow).toContainText('Kaleeshwari Perumal');
  await expect(firstRow).toContainText('09:05 AM');
  await expect(firstRow).toContainText('07:24 PM');

  // Verify summary row colSpan aligns OT Logged + OT Amount properly
  const summaryRow = table.locator('tbody tr').last();
  await expect(summaryRow).toContainText('TOTAL OVERTIME SUMMARY');
  expect(await summaryRow.locator('td').first().getAttribute('colspan')).toBe('7');

  // Verify CSV export includes Punch In and Punch Out columns & values
  const downloadBtn = page.getByRole('button', { name: 'Download' }).first();
  await downloadBtn.click();
  const csvOption = page.getByRole('button', { name: /Download CSV/i });
  await expect(csvOption).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    csvOption.click(),
  ]);
  const csvPath = await download.path();
  expect(csvPath).toBeTruthy();
  const csvText = fs.readFileSync(csvPath!, 'utf8');
  expect(csvText).toContain('Punch In');
  expect(csvText).toContain('Punch Out');
  expect(csvText).toContain('09:05 AM');
  expect(csvText).toContain('07:24 PM');

  expect(pageErrors).toEqual([]);
});
