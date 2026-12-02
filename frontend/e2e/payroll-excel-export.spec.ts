import { expect, test } from '@playwright/test';
import * as fs from 'fs';
import * as XLSX from 'xlsx';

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

test('Payroll Management downloads complete Excel (.xlsx) workbook with Late Deduction and TOTAL row', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  const now = new Date();
  const currentMonth = now.toLocaleString('en-US', { month: 'long' });
  const currentYear = now.getFullYear();

  const token = 'vrm_session_' + Buffer.from(JSON.stringify(CEO_USER)).toString('base64');
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('vrm_auth_token', token);
      localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
    },
    { token, user: CEO_USER }
  );

  const mockEmployees = [
    {
      id: 'emp-010',
      employee_id: 'VRM-010',
      employeeId: 'VRM-010',
      first_name: 'Pavithra',
      last_name: 'Ravi',
      firstName: 'Pavithra',
      lastName: 'Ravi',
      department: 'HR',
      designation: 'HR Manager',
      joining_date: '2025-07-09',
      joiningDate: '2025-07-09',
      basic_salary: 14000,
      basicSalary: 14000,
      status: 'Active',
      company_id: 'company-a',
      salary_details: { monthlyCtc: 35000, panNumber: 'DXRPP2414N' },
      salaryDetails: { monthlyCtc: 35000, panNumber: 'DXRPP2414N' },
      bank_details: { accountNumber: '123456789' },
      bankDetails: { accountNumber: '123456789' },
    },
    {
      id: 'emp-027',
      employee_id: 'VRM-027',
      employeeId: 'VRM-027',
      first_name: 'Ahilesh',
      last_name: 'K',
      firstName: 'Ahilesh',
      lastName: 'K',
      department: 'DEVELOPER',
      designation: 'JUNIOR',
      joining_date: '2026-08-01',
      joiningDate: '2026-08-01',
      basic_salary: 7200,
      basicSalary: 7200,
      status: 'Active',
      company_id: 'company-a',
      salary_details: { monthlyCtc: 18000, panNumber: 'OZIPK5680M' },
      salaryDetails: { monthlyCtc: 18000, panNumber: 'OZIPK5680M' },
      bank_details: { accountNumber: '1233153000006279' },
      bankDetails: { accountNumber: '1233153000006279' },
    },
  ];

  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/v1/employees')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: mockEmployees }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });

  const mockSettings = [
    {
      setting_key: 'payroll_settings_config',
      updated_at: '2026-12-02T10:00:00Z',
      setting_val: {
        components: [
          { id: 'c-basic', name: 'BASIC SALARY', code: 'BASIC', type: 'EARNING', calculationMethod: 'PERCENTAGE', percentageBase: 'CTC', defaultValue: 40, isActive: true, eligibility: 'ALL' },
          { id: 'c-hra', name: 'House Rent Allowance', code: 'HRA', type: 'EARNING', calculationMethod: 'PERCENTAGE', percentageBase: 'CTC', defaultValue: 35, isActive: true, eligibility: 'ALL' },
          { id: 'c-da', name: 'Dearness Allowance', code: 'DA', type: 'EARNING', calculationMethod: 'PERCENTAGE', percentageBase: 'CTC', defaultValue: 20, isActive: true, eligibility: 'ALL' },
          { id: 'c-conv', name: 'Conveyance', code: 'CONV', type: 'EARNING', calculationMethod: 'PERCENTAGE', percentageBase: 'CTC', defaultValue: 5, isActive: true, eligibility: 'ALL' },
        ],
      },
    },
    {
      setting_key: 'payroll_records_data',
      updated_at: '2026-12-02T10:00:00Z',
      setting_val: [
        {
          id: `PAY-${currentYear}-VRM-010`,
          employeeId: 'VRM-010',
          employeeName: 'Pavithra Ravi',
          department: 'HR',
          designation: 'HR Manager',
          month: currentMonth,
          year: currentYear,
          calendarDays: 30,
          workingDays: 24,
          presentDays: 20,
          paidWeekOffDays: 5,
          paidHolidayDays: 1,
          paidLeaveDays: 1,
          lopDays: 3,
          totalPaidDays: 27,
          basicSalary: 12708,
          hra: 11119,
          da: 6354,
          conveyance: 1589,
          grossSalary: 31770,
          epfDeduction: 2478.12,
          esiDeduction: 0,
          professionalTax: 0,
          lateAttendanceDeduction: 471,
          advanceDeduction: 0,
          totalDeductions: 2949.12,
          netSalary: 28820.88,
          withPf: true,
          status: 'Processed',
          earningsBreakdown: [
            { name: 'BASIC SALARY', category: 'EARNING', amount: 12708 },
            { name: 'House Rent Allowance', category: 'EARNING', amount: 11119 },
            { name: 'Dearness Allowance', category: 'EARNING', amount: 6354 },
            { name: 'Conveyance', category: 'EARNING', amount: 1589 },
          ],
          deductionsBreakdown: [
            { name: "Employees' Provident Fund", category: 'DEDUCTION', amount: 2478.12 },
            { name: 'Late Attendance Deduction', category: 'DEDUCTION', amount: 471 },
          ],
        },
        {
          id: `PAY-${currentYear}-VRM-027`,
          employeeId: 'VRM-027',
          employeeName: 'Ahilesh K',
          department: 'DEVELOPER',
          designation: 'JUNIOR',
          month: currentMonth,
          year: currentYear,
          calendarDays: 30,
          workingDays: 24,
          presentDays: 22.5,
          paidWeekOffDays: 5,
          paidHolidayDays: 1,
          paidLeaveDays: 1,
          lopDays: 0.5,
          totalPaidDays: 29.5,
          basicSalary: 7080,
          hra: 6195,
          da: 3540,
          conveyance: 885,
          grossSalary: 17700,
          epfDeduction: 0,
          esiDeduction: 0,
          professionalTax: 0,
          lateAttendanceDeduction: 0,
          advanceDeduction: 0,
          totalDeductions: 0,
          netSalary: 17700,
          withPf: false,
          status: 'Processed',
          earningsBreakdown: [
            { name: 'BASIC SALARY', category: 'EARNING', amount: 7080 },
            { name: 'House Rent Allowance', category: 'EARNING', amount: 6195 },
            { name: 'Dearness Allowance', category: 'EARNING', amount: 3540 },
            { name: 'Conveyance', category: 'EARNING', amount: 885 },
          ],
          deductionsBreakdown: [],
        },
      ],
    },
  ];

  const handleDataRoute = async (route: any) => {
    const url = route.request().url();
    if (url.includes('/company_settings')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(mockSettings),
      });
      return;
    }
    if (url.includes('/payroll_records')) {
      const mPad = String(now.getMonth() + 1).padStart(2, '0');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: `PAY-${currentYear}-VRM-010`,
            employee_id: 'emp-010',
            employee: { employee_id: 'VRM-010' },
            payroll_month: `${currentYear}-${mPad}-01`,
            basic_salary: 12708,
            allowances: 19062,
            gross_salary: 31770,
            tax_deduction: 2478.12,
            leave_deduction: 471,
            working_days: 24,
            present_days: 20,
            paid_leaves: 1,
            unpaid_leaves: 3,
            net_salary: 28820.88,
            status: 'Processed',
          },
          {
            id: `PAY-${currentYear}-VRM-027`,
            employee_id: 'emp-027',
            employee: { employee_id: 'VRM-027' },
            payroll_month: `${currentYear}-${mPad}-01`,
            basic_salary: 7080,
            allowances: 10620,
            gross_salary: 17700,
            tax_deduction: 0,
            leave_deduction: 0,
            working_days: 24,
            present_days: 22.5,
            paid_leaves: 1,
            unpaid_leaves: 0.5,
            net_salary: 17700,
            status: 'Processed',
          },
        ]),
      });
      return;
    }
    if (url.includes('/employees')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(mockEmployees),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  };

  await page.route('**/api/v1/data/**', handleDataRoute);
  await page.route('**/rest/v1/**', handleDataRoute);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const sidebar = page.locator('aside.hrms-sidebar');
  await expect(sidebar).toBeVisible({ timeout: 15000 });
  await sidebar.hover();

  const payrollNav = sidebar.locator('a').filter({ hasText: /^Payroll/i }).first();
  await expect(payrollNav).toBeVisible({ timeout: 10000 });
  await payrollNav.click();

  await expect(page.getByRole('heading', { name: /Payroll Management/i })).toBeVisible({ timeout: 10000 });
  const excelBtn = page.getByTestId('payroll-download-excel-btn');
  await expect(excelBtn).toBeVisible();
  await expect(excelBtn).toBeEnabled();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    excelBtn.click(),
  ]);

  expect(download.suggestedFilename()).toBe(`Payroll_Register_${currentMonth}_${currentYear}.xlsx`);
  const filePath = await download.path();
  expect(filePath).toBeTruthy();

  const buf = fs.readFileSync(filePath!);
  // Genuine OpenXML ZIP (.xlsx) signature
  expect(buf[0]).toBe(0x50);
  expect(buf[1]).toBe(0x4b);

  const wb = XLSX.read(buf, { type: 'buffer' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const headerMatrix = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 });
  expect(headerMatrix[0]).toEqual([
    'Employee Name',
    'Employee CTC',
    'Overall Working Days',
    'Present Days',
    'Absent Days',
    'Holiday',
    'Paid Leave',
    'OT Hrs',
    'OT Amount',
    'Basic',
    'DA',
    'Conv',
    'HRA',
    'Gross',
    'ESIC',
    'PF',
    'Late Ded',
    'Salary Advance / EMI',
    'Total Overall Ded',
    'Net Salary',
  ]);

  const rows = XLSX.utils.sheet_to_json<Record<string, any>>(sheet);
  expect(rows).toHaveLength(3); // 2 employees + 1 TOTAL row

  const pavithra = rows.find((r) => r['Employee Name'] === 'Pavithra Ravi');
  expect(pavithra, `Downloaded rows: ${JSON.stringify(rows, null, 2)}`).toBeDefined();
  expect(pavithra!['Employee CTC']).toBe(35000);
  expect(Number(pavithra!['Basic'])).toBeGreaterThan(0);
  expect(Number(pavithra!['DA'])).toBeGreaterThan(0);
  expect(Number(pavithra!['Conv'])).toBeGreaterThan(0);
  expect(Number(pavithra!['HRA'])).toBeGreaterThan(0);
  expect(Number(pavithra!['Gross'])).toBeGreaterThan(0);
  expect(pavithra!).toHaveProperty('ESIC');
  expect(pavithra!).toHaveProperty('PF');
  expect(pavithra!).toHaveProperty('Late Ded');
  expect(pavithra!).toHaveProperty('Salary Advance / EMI');
  expect(Math.round((Number(pavithra!['Gross']) - Number(pavithra!['Total Overall Ded'])) * 100) / 100)
    .toBe(Math.round(Number(pavithra!['Net Salary']) * 100) / 100);

  const ahilesh = rows.find((r) => r['Employee Name'] === 'Ahilesh K');
  expect(ahilesh).toBeDefined();
  expect(ahilesh!['Employee CTC']).toBe(18000);
  expect(Number(ahilesh!['Gross'])).toBeGreaterThan(0);
  expect(Math.round((Number(ahilesh!['Gross']) - Number(ahilesh!['Total Overall Ded'])) * 100) / 100)
    .toBe(Math.round(Number(ahilesh!['Net Salary']) * 100) / 100);

  const totalRow = rows.find((r) => String(r['Employee Name'] || '').startsWith('TOTAL'));
  expect(totalRow).toBeDefined();
  expect(totalRow!['Employee Name']).toBe('TOTAL (2 Employees)');
  expect(totalRow!['Employee CTC']).toBe(53000);
  expect(Math.round((Number(pavithra!['Gross']) + Number(ahilesh!['Gross'])) * 100) / 100)
    .toBe(Math.round(Number(totalRow!['Gross']) * 100) / 100);
  expect(Math.round((Number(pavithra!['Total Overall Ded']) + Number(ahilesh!['Total Overall Ded'])) * 100) / 100)
    .toBe(Math.round(Number(totalRow!['Total Overall Ded']) * 100) / 100);
  expect(Math.round((Number(pavithra!['Net Salary']) + Number(ahilesh!['Net Salary'])) * 100) / 100)
    .toBe(Math.round(Number(totalRow!['Net Salary']) * 100) / 100);

  expect(pageErrors).toEqual([]);
});
