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
      bank_name: 'HDFC Bank',
      account_number: '50100123456789',
      ifsc_code: 'HDFC0001234',
      bank_details: { bankName: 'HDFC Bank', accountNumber: '50100123456789', ifscCode: 'HDFC0001234' },
      bankDetails: { bankName: 'HDFC Bank', accountNumber: '50100123456789', ifscCode: 'HDFC0001234' },
    },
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
      salary_details: { monthlyCtc: 15000, panNumber: 'ABCDE1234F' },
      salaryDetails: { monthlyCtc: 15000, panNumber: 'ABCDE1234F' },
      bank_name: 'State Bank of India',
      account_number: '1233153000006279',
      ifsc_code: 'SBIN0002063',
      bank_details: { bankName: 'State Bank of India', accountNumber: '1233153000006279', ifscCode: 'SBIN0002063' },
      bankDetails: { bankName: 'State Bank of India', accountNumber: '1233153000006279', ifscCode: 'SBIN0002063' },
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
          id: `PAY-${currentYear}-VRM-003`,
          employeeId: 'VRM-003',
          employeeName: 'Kaleeshwari Perumal',
          department: 'Production',
          designation: 'Machine operator',
          month: currentMonth,
          year: currentYear,
          calendarDays: 30,
          workingDays: 24,
          presentDays: 24,
          paidWeekOffDays: 5,
          paidHolidayDays: 1,
          paidLeaveDays: 0,
          lopDays: 0,
          totalPaidDays: 30,
          basicSalary: 6000,
          hra: 5250,
          da: 3000,
          conveyance: 750,
          grossSalary: 15000,
          epfDeduction: 1170,
          esiDeduction: 112.5,
          professionalTax: 0,
          lateAttendanceDeduction: 0,
          advanceDeduction: 0,
          totalDeductions: 1282.5,
          netSalary: 13717.5,
          withPf: true,
          status: 'Processed',
          earningsBreakdown: [
            { name: 'BASIC SALARY', category: 'EARNING', amount: 6000 },
            { name: 'House Rent Allowance', category: 'EARNING', amount: 5250 },
            { name: 'Dearness Allowance', category: 'EARNING', amount: 3000 },
            { name: 'Conveyance', category: 'EARNING', amount: 750 },
          ],
          deductionsBreakdown: [
            { name: "Employees' Provident Fund", category: 'DEDUCTION', amount: 1170 },
            { name: 'ESIC Contribution', category: 'DEDUCTION', amount: 112.5 },
          ],
        },
      ],
    },
    {
      setting_key: 'overtime_policy_data',
      updated_at: '2026-12-02T10:00:00Z',
      setting_val: {
        id: 'OTP-001',
        enabled: true,
        policyName: 'Standard Corporate Overtime Policy',
        rateMethod: 'Daily Salary Based',
        divisorMode: 'CALENDAR_DAYS',
        wageBase: 'GROSS',
        defaultDailyPaidHours: 9,
        defaultMultiplier: '1x Salary',
        regularMultiplier: 1,
        effectiveFrom: '2026-01-01',
      },
    },
    {
      setting_key: 'department_ot_policies_data',
      updated_at: '2026-12-02T10:00:00Z',
      setting_val: [
        {
          id: 'DOT-HR',
          department: 'HR',
          otAllowed: false,
          effectiveFrom: '2026-01-01',
          defaultMultiplier: '1x Salary',
          standardShiftHours: 9,
        },
        {
          id: 'DOT-PROD',
          department: 'Production',
          otAllowed: true,
          effectiveFrom: '2026-01-01',
          defaultMultiplier: '1x Salary',
          standardShiftHours: 9,
        },
      ],
    },
  ];

  const mPad = String(now.getMonth() + 1).padStart(2, '0');
  const mockAttendance = [
    // Non-OT-eligible HR employee with 11h working hours -> MUST still show '—' for OT in Excel!
    {
      id: 'att-010-1',
      employee_id: 'emp-010',
      employees: { employee_id: 'VRM-010', first_name: 'Pavithra', last_name: 'Ravi' },
      date: `${currentYear}-${mPad}-02`,
      shift_date: `${currentYear}-${mPad}-02`,
      check_in: `${currentYear}-${mPad}-02T04:00:00.000Z`,
      check_out: `${currentYear}-${mPad}-02T15:00:00.000Z`,
      working_hours: 11,
      status: 'Present',
      late_status: 'On Time',
      method: 'Face Scan',
    },
    // OT-eligible Production employee with 11h working hours (2h OT) -> MUST show '2h 00m' & calculated OT Amount!
    {
      id: 'att-003-1',
      employee_id: 'emp-003',
      employees: { employee_id: 'VRM-003', first_name: 'Kaleeshwari', last_name: 'Perumal' },
      date: `${currentYear}-${mPad}-02`,
      shift_date: `${currentYear}-${mPad}-02`,
      check_in: `${currentYear}-${mPad}-02T04:00:00.000Z`,
      check_out: `${currentYear}-${mPad}-02T15:00:00.000Z`,
      working_hours: 11,
      status: 'Present',
      late_status: 'On Time',
      method: 'Face Scan',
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
    if (url.includes('/attendance_records')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(mockAttendance),
      });
      return;
    }
    if (url.includes('/payroll_records')) {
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
            id: `PAY-${currentYear}-VRM-003`,
            employee_id: 'emp-003',
            employee: { employee_id: 'VRM-003' },
            payroll_month: `${currentYear}-${mPad}-01`,
            basic_salary: 6000,
            allowances: 9000,
            gross_salary: 15000,
            tax_deduction: 1282.5,
            leave_deduction: 0,
            working_days: 24,
            present_days: 24,
            paid_leaves: 0,
            unpaid_leaves: 0,
            net_salary: 13717.5,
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

  // Standalone "Download Excel" header button and inline "Excel" toolbar button must be removed
  await expect(page.getByTestId('payroll-download-excel-btn')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Excel$/ })).toHaveCount(0);

  // Download Excel cleanly via the ExportDropdown menu
  const exportTrigger = page.getByRole('button', { name: 'Download' });
  await expect(exportTrigger).toBeVisible();
  await expect(exportTrigger).toBeEnabled();
  await exportTrigger.click();

  const excelMenuItem = page.getByRole('button', { name: /Download Excel/i });
  await expect(excelMenuItem).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    excelMenuItem.click(),
  ]);

  expect(download.suggestedFilename()).toBe(`Payroll_Register_${currentMonth}_${currentYear}.xlsx`);
  const filePath = await download.path();
  expect(filePath).toBeTruthy();

  const buf = fs.readFileSync(filePath!);
  // Genuine OpenXML ZIP (.xlsx) signature
  expect(buf[0]).toBe(0x50);
  expect(buf[1]).toBe(0x4b);

  // Verify raw OpenXML styling inside the uncompressed .xlsx ZIP:
  // teal header (#0E7490), grid borders (#D8E2EC), currency/text number formats, alignments, and frozen header row!
  const rawXmlText = buf.toString('utf8');
  expect(rawXmlText).toContain('FF0E7490');
  expect(rawXmlText).toContain('FFD8E2EC');
  expect(rawXmlText).toContain('FFECFEFF');
  expect(rawXmlText).toContain('horizontal="center"');
  expect(rawXmlText).toContain('horizontal="right"');
  expect(rawXmlText).toContain('numFmtId="4"');
  expect(rawXmlText).toContain('numFmtId="49"');
  expect(rawXmlText).toContain('<pane ySplit="1"');

  const wb = XLSX.read(buf, { type: 'buffer' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const headerMatrix = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 });
  expect(headerMatrix[0]).toEqual([
    'Employee Name',
    'Bank Name',
    'Account Number',
    'IFSC Code',
    'Employee CTC',
    'Overall Working Days',
    'Present Days',
    'Absent Days',
    'Week Off',
    'Holiday',
    'Paid Leave',
    'Salary Days',
    'OT Total Time',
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

  const expectedMonthDays = new Date(currentYear, now.getMonth() + 1, 0).getDate();

  // Non-OT-eligible employee (HR): Bank details populated, Overall Working Days = full month calendar days, OT MUST be '—'
  const pavithra = rows.find((r) => r['Employee Name'] === 'Pavithra Ravi');
  expect(pavithra, `Downloaded rows: ${JSON.stringify(rows, null, 2)}`).toBeDefined();
  expect(pavithra!['Bank Name']).toBe('HDFC Bank');
  expect(String(pavithra!['Account Number'])).toBe('50100123456789');
  expect(pavithra!['IFSC Code']).toBe('HDFC0001234');
  expect(pavithra!['Employee CTC']).toBe(35000);
  expect(Number(pavithra!['Overall Working Days'])).toBe(expectedMonthDays);
  expect(Number(pavithra!['Salary Days'])).toBe(
    Number(pavithra!['Present Days']) + Number(pavithra!['Week Off']) + Number(pavithra!['Holiday']) + Number(pavithra!['Paid Leave'])
  );
  expect(pavithra!['OT Total Time']).toBe('—');
  expect(pavithra!['OT Amount']).toBe('—');
  expect(Number(pavithra!['Gross'])).toBeGreaterThan(0);
  expect(Math.round((Number(pavithra!['Gross']) - Number(pavithra!['Total Overall Ded'])) * 100) / 100)
    .toBe(Math.round(Number(pavithra!['Net Salary']) * 100) / 100);

  // OT-eligible employee (Production): Bank details populated, 16-digit account preserved as exact text, OT Total Time & Amount populated!
  const kaleeshwari = rows.find((r) => r['Employee Name'] === 'Kaleeshwari Perumal');
  expect(kaleeshwari).toBeDefined();
  expect(kaleeshwari!['Bank Name']).toBe('State Bank of India');
  expect(String(kaleeshwari!['Account Number'])).toBe('1233153000006279');
  expect(kaleeshwari!['IFSC Code']).toBe('SBIN0002063');
  expect(kaleeshwari!['Employee CTC']).toBe(15000);
  expect(Number(kaleeshwari!['Overall Working Days'])).toBe(expectedMonthDays);
  expect(Number(kaleeshwari!['Salary Days'])).toBe(
    Number(kaleeshwari!['Present Days']) + Number(kaleeshwari!['Week Off']) + Number(kaleeshwari!['Holiday']) + Number(kaleeshwari!['Paid Leave'])
  );
  expect(kaleeshwari!['OT Total Time']).toBe('2h 00m');
  expect(Number(kaleeshwari!['OT Amount'])).toBeGreaterThan(0);
  expect(Number(kaleeshwari!['Gross'])).toBeGreaterThan(0);
  expect(Math.round((Number(kaleeshwari!['Gross']) - Number(kaleeshwari!['Total Overall Ded'])) * 100) / 100)
    .toBe(Math.round(Number(kaleeshwari!['Net Salary']) * 100) / 100);

  const totalRow = rows.find((r) => String(r['Employee Name'] || '').startsWith('TOTAL'));
  expect(totalRow).toBeDefined();
  expect(totalRow!['Employee Name']).toBe('TOTAL (2 Employees)');
  expect(totalRow!['Employee CTC']).toBe(50000);
  expect(totalRow!['OT Total Time']).toBe('2h 00m');
  expect(Number(totalRow!['OT Amount'])).toBe(Number(kaleeshwari!['OT Amount']));
  expect(Math.round((Number(pavithra!['Gross']) + Number(kaleeshwari!['Gross'])) * 100) / 100)
    .toBe(Math.round(Number(totalRow!['Gross']) * 100) / 100);
  expect(Math.round((Number(pavithra!['Total Overall Ded']) + Number(kaleeshwari!['Total Overall Ded'])) * 100) / 100)
    .toBe(Math.round(Number(totalRow!['Total Overall Ded']) * 100) / 100);
  expect(Math.round((Number(pavithra!['Net Salary']) + Number(kaleeshwari!['Net Salary'])) * 100) / 100)
    .toBe(Math.round(Number(totalRow!['Net Salary']) * 100) / 100);

  expect(pageErrors).toEqual([]);
});
