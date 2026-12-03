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

test.describe('BUSINZ HRMS Overtime Policy — UI Save/Reload & Reports/Exports Acceptance', () => {
  test('Settings saves and reloads Paid Working Hours / Day, OT Eligible After, and Round OT to nearest 30m switch; Reports & CSV export match all 6 acceptance cases', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const ddNum = Math.max(2, Math.min(now.getDate(), 28));
    const todayIso = `${yyyy}-${mm}-${String(ddNum).padStart(2, '0')}`;
    const preEffectiveIso = `${yyyy}-${mm}-${String(ddNum - 1).padStart(2, '0')}`;

    // In-memory stateful mock DB for company_settings so page.reload() verifies true persistence
    const persistedSettings: Record<string, any> = {
      overtime_policy_data: {
        id: 'OTP-001',
        policyName: 'Company Overtime (OT) Policy',
        enabled: true,
        wageBase: 'GROSS',
        rateMethod: 'Daily Salary Based',
        divisorMode: 'CALENDAR_DAYS',
        defaultDailyPaidHours: 9,
        otEligibleAfterMinutes: 570,
        roundOtToNearest30Mins: false,
        defaultMultiplier: '1x Salary',
        rateType: '1x Salary',
        regularMultiplier: 1,
        effectiveFrom: todayIso,
        approvalRequired: true,
        version: 2,
      },
      department_ot_policies_data: [
        {
          id: 'DOT-PROD',
          department: 'Production',
          otAllowed: true,
          standardShiftHours: 9,
          otEligibleAfterMinutes: 570,
          roundOtToNearest30Mins: false,
          effectiveFrom: todayIso,
        },
        {
          id: 'DOT-SALES',
          department: 'Sales',
          otAllowed: false,
          standardShiftHours: 9,
          otEligibleAfterMinutes: 570,
          roundOtToNearest30Mins: false,
          effectiveFrom: todayIso,
        },
      ],
      employee_ot_policies_data: [],
    };

    const mockDepartments = [
      { id: 'dept-prod', name: 'Production', code: 'PROD' },
      { id: 'dept-sales', name: 'Sales', code: 'SALES' },
    ];

    const makeEmp = (idx: number, first: string, last: string, dept: string) => ({
      id: `emp-${idx}`,
      employee_id: `VRM-${String(idx).padStart(3, '0')}`,
      employeeId: `VRM-${String(idx).padStart(3, '0')}`,
      first_name: first,
      last_name: last,
      firstName: first,
      lastName: last,
      department: dept,
      designation: dept === 'Production' ? 'Operator' : 'Sales Executive',
      joining_date: '2024-01-01',
      joiningDate: '2024-01-01',
      basic_salary: 6000,
      basicSalary: 6000,
      status: 'Active',
      company_id: 'company-a',
      salary_details: { monthlyCtc: 15000, grossSalary: 15000 },
      salaryDetails: { monthlyCtc: 15000, grossSalary: 15000 },
    });

    const mockEmployees = [
      makeEmp(101, 'CaseOne', 'NineZeroOne', 'Production'),
      makeEmp(102, 'CaseTwo', 'NineThirty', 'Production'),
      makeEmp(103, 'CaseThree', 'NineThirtyOne', 'Production'),
      makeEmp(104, 'CaseFour', 'ElevenThirtyTwo', 'Production'),
      makeEmp(105, 'CaseFive', 'ElevenFortyFive', 'Production'),
      makeEmp(106, 'CaseSix', 'ElevenFiftyNine', 'Production'),
      makeEmp(107, 'SalesBlocked', 'User', 'Sales'),
      makeEmp(108, 'PreEffective', 'User', 'Production'),
    ];

    const makeAtt = (
      id: string,
      empIdx: number,
      first: string,
      last: string,
      dateIso: string,
      checkIn: string,
      checkOut: string,
      workingHours: number
    ) => ({
      id,
      employee_id: `emp-${empIdx}`,
      employees: {
        employee_id: `VRM-${String(empIdx).padStart(3, '0')}`,
        first_name: first,
        last_name: last,
      },
      date: dateIso,
      shift_date: dateIso,
      check_in: checkIn,
      check_out: checkOut,
      working_hours: workingHours,
      status: 'Present',
      late_status: 'On Time',
      method: 'Face Recognition',
    });

    // All 6 exact acceptance rows + 1 non-applicable department (Sales) + 1 pre-effective date row
    const mockAttendance = [
      makeAtt('att-101', 101, 'CaseOne', 'NineZeroOne', todayIso, '09:00 AM', '06:01 PM', 9.02),
      makeAtt('att-102', 102, 'CaseTwo', 'NineThirty', todayIso, '09:00 AM', '06:30 PM', 9.5),
      makeAtt('att-103', 103, 'CaseThree', 'NineThirtyOne', todayIso, '09:00 AM', '06:31 PM', 9.52),
      makeAtt('att-104', 104, 'CaseFour', 'ElevenThirtyTwo', todayIso, '09:00 AM', '08:32 PM', 11.53),
      makeAtt('att-105', 105, 'CaseFive', 'ElevenFortyFive', todayIso, '09:00 AM', '08:45 PM', 11.75),
      makeAtt('att-106', 106, 'CaseSix', 'ElevenFiftyNine', todayIso, '09:00 AM', '08:59 PM', 11.98),
      makeAtt('att-107', 107, 'SalesBlocked', 'User', todayIso, '09:00 AM', '09:00 PM', 12.0),
      makeAtt('att-108', 108, 'PreEffective', 'User', preEffectiveIso, '09:00 AM', '09:00 PM', 12.0),
    ];

    const token = 'vrm_session_' + Buffer.from(JSON.stringify(CEO_USER)).toString('base64');
    await page.addInitScript(
      ({ token, user }) => {
        localStorage.setItem('vrm_auth_token', token);
        localStorage.setItem('vrm_hrms_token', token);
        localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
        if (!sessionStorage.getItem('vrm_active_module')) {
          sessionStorage.setItem('vrm_active_module', 'settings');
        }
      },
      { token, user: CEO_USER }
    );

    const handleCompanySettings = async (route: any) => {
      const req = route.request();
      const method = req.method();
      if (method === 'POST' || method === 'PATCH' || method === 'PUT') {
        try {
          const body = req.postDataJSON();
          const rows = Array.isArray(body) ? body : [body];
          for (const item of rows) {
            if (item?.setting_key) {
              persistedSettings[item.setting_key] = item.setting_val;
            }
          }
        } catch {
          // ignore
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            Object.entries(persistedSettings).map(([setting_key, setting_val]) => ({ setting_key, setting_val }))
          ),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          Object.entries(persistedSettings).map(([setting_key, setting_val]) => ({ setting_key, setting_val }))
        ),
      });
    };

    await page.route('**/api/v1/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/company_settings')) {
        await handleCompanySettings(route);
        return;
      }
      if (url.includes('/departments')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockDepartments) });
        return;
      }
      if (url.includes('/employees')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: mockEmployees }) });
        return;
      }
      if (url.includes('/attendance')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: mockAttendance }) });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
    });

    const handleDataRoute = async (route: any) => {
      const url = route.request().url();
      if (url.includes('/company_settings')) {
        await handleCompanySettings(route);
        return;
      }
      if (url.includes('/departments')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockDepartments) });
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

    const openOvertimePolicySettings = async () => {
      const attTimeCard = page.getByRole('heading', { name: 'Attendance & Time' });
      await expect(attTimeCard).toBeVisible({ timeout: 15000 });
      await attTimeCard.click();
      const otRulesTab = page.getByRole('button', { name: /Overtime \(OT\) Rules/i });
      await expect(otRulesTab).toBeVisible({ timeout: 10000 });
      await otRulesTab.click();
    };

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    // 1. Open Settings -> Attendance & Time -> Overtime (OT) Rules
    await openOvertimePolicySettings();

    const editBtn = page.getByRole('button', { name: /Edit Policy|Create Policy/i }).first();
    await expect(editBtn).toBeVisible({ timeout: 10000 });
    await editBtn.click();

    // Verify separate fields: Paid Working Hours / Day, OT Eligible After (hrs + mins), and Round OT switch
    const paidInput = page.getByTestId('ot-paid-hours-input');
    const eligHoursInput = page.getByTestId('ot-eligible-after-hours-input');
    const eligMinsInput = page.getByTestId('ot-eligible-after-mins-input');
    const roundToggle = page.getByTestId('ot-round-30-toggle');

    await expect(paidInput).toBeVisible();
    await expect(eligHoursInput).toBeVisible();
    await expect(eligMinsInput).toBeVisible();
    await expect(roundToggle).toBeVisible();

    // Verify Calculation Preview and Advanced Settings are NOT squished/cut off inside the scrollable modal body
    const previewCard = page.getByTestId('ot-calculation-preview-card');
    const advancedCard = page.getByTestId('ot-advanced-settings-card');
    const previewBox = await previewCard.boundingBox();
    const advancedBox = await advancedCard.boundingBox();
    expect(previewBox?.height ?? 0).toBeGreaterThanOrEqual(170);
    expect(advancedBox?.height ?? 0).toBeGreaterThanOrEqual(36);
    await advancedCard.scrollIntoViewIfNeeded();
    await expect(previewCard).toBeVisible();
    await expect(advancedCard).toBeVisible();
    await page.screenshot({ path: 'e2e/screenshots/ot-policy-modal-scrolled.png' });
    await paidInput.scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'e2e/screenshots/ot-policy-modal-top.png' });

    await paidInput.fill('9');
    await eligHoursInput.fill('9');
    await eligMinsInput.fill('30');
    await expect(roundToggle).toHaveAttribute('aria-checked', 'false');

    // Save Policy with rounding OFF
    await page.getByRole('button', { name: /Save Policy/i }).click();
    await expect(page.getByTestId('saved-ot-paid-hours')).toContainText('9h / day');
    await expect(page.getByTestId('saved-ot-eligible-after')).toContainText('9h 30m');
    await expect(page.getByTestId('saved-ot-rounding-status')).toContainText('OFF (Exact Minutes)');

    // Reload page and confirm persistence of OFF state
    await page.reload({ waitUntil: 'domcontentloaded' });
    await openOvertimePolicySettings();
    await expect(page.getByTestId('saved-ot-paid-hours')).toContainText('9h / day', { timeout: 15000 });
    await expect(page.getByTestId('saved-ot-eligible-after')).toContainText('9h 30m');
    await expect(page.getByTestId('saved-ot-rounding-status')).toContainText('OFF (Exact Minutes)');

    // 2. Navigate to Attendance Reports > Overtime Hours and verify Rounding OFF results
    await page.evaluate(() => sessionStorage.setItem('vrm_active_module', 'reports'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText('Calculated overtime list').click({ timeout: 15000 });

    const table = page.getByTestId('overtime-report-table');
    await expect(table).toBeVisible({ timeout: 15000 });

    const offBodyText = await table.locator('tbody').innerText();
    // Excluded rows: 9h 01m, 9h 30m, Sales dept, PreEffective date
    expect(offBodyText).not.toContain('CaseOne');
    expect(offBodyText).not.toContain('CaseTwo');
    expect(offBodyText).not.toContain('SalesBlocked');
    expect(offBodyText).not.toContain('PreEffective');
    // Qualifying 4 rows must show exact Rounding OFF values
    expect(offBodyText).toContain('CaseThree');
    expect(offBodyText).toContain('+0h 31m');
    expect(offBodyText).toContain('CaseFour');
    expect(offBodyText).toContain('+2h 32m');
    expect(offBodyText).toContain('CaseFive');
    expect(offBodyText).toContain('+2h 45m');
    expect(offBodyText).toContain('CaseSix');
    expect(offBodyText).toContain('+2h 59m');
    // Total = 31 + 152 + 165 + 179 = 527m = 8h 47m
    expect(offBodyText).toContain('+8h 47m');

    // Verify CSV export matches Rounding OFF
    await page.getByRole('button', { name: 'Download' }).first().click();
    const [offDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Download CSV/i }).click(),
    ]);
    const offCsvPath = await offDownload.path();
    const offCsv = fs.readFileSync(offCsvPath!, 'utf8');
    expect(offCsv).toContain('+0h 31m');
    expect(offCsv).toContain('+2h 32m');
    expect(offCsv).toContain('+2h 45m');
    expect(offCsv).toContain('+2h 59m');
    expect(offCsv).not.toContain('CaseOne');
    expect(offCsv).not.toContain('CaseTwo');
    expect(offCsv).not.toContain('SalesBlocked');
    expect(offCsv).not.toContain('PreEffective');

    // 3. Toggle "Round OT to nearest 30 minutes" ON in Settings, save & reload
    await page.evaluate(() => sessionStorage.setItem('vrm_active_module', 'settings'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await openOvertimePolicySettings();
    await page.getByRole('button', { name: /Edit Policy|Create Policy/i }).first().click();

    await page.getByTestId('ot-round-30-toggle').click();
    await expect(page.getByTestId('ot-round-30-toggle')).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: /Save Policy/i }).click();
    await expect(page.getByTestId('saved-ot-rounding-status')).toContainText('ON (Midpoint Down)');

    // Reload and confirm ON persists in summary card AND reopened modal
    await page.reload({ waitUntil: 'domcontentloaded' });
    await openOvertimePolicySettings();
    await expect(page.getByTestId('saved-ot-rounding-status')).toContainText('ON (Midpoint Down)', { timeout: 15000 });
    await page.getByRole('button', { name: /Edit Policy|Create Policy/i }).first().click();
    await expect(page.getByTestId('ot-paid-hours-input')).toHaveValue('9');
    await expect(page.getByTestId('ot-eligible-after-hours-input')).toHaveValue('9');
    await expect(page.getByTestId('ot-eligible-after-mins-input')).toHaveValue('30');
    await expect(page.getByTestId('ot-round-30-toggle')).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: /Cancel/i }).click();

    // 4. Verify Attendance Reports > Overtime Hours & CSV export match Rounding ON
    await page.evaluate(() => sessionStorage.setItem('vrm_active_module', 'reports'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText('Calculated overtime list').click({ timeout: 15000 });

    const onTable = page.getByTestId('overtime-report-table');
    await expect(onTable).toBeVisible({ timeout: 15000 });
    const onBodyText = await onTable.locator('tbody').innerText();

    expect(onBodyText).not.toContain('CaseOne');
    expect(onBodyText).not.toContain('CaseTwo');
    expect(onBodyText).not.toContain('SalesBlocked');
    expect(onBodyText).not.toContain('PreEffective');
    expect(onBodyText).toContain('+0h 30m');
    expect(onBodyText).toContain('+2h 30m');
    expect(onBodyText).toContain('+3h 00m');
    expect(onBodyText).not.toContain('+2h 45m');
    // Total = 30 + 150 + 150 + 180 = 510m = 8h 30m
    expect(onBodyText).toContain('+8h 30m');

    await page.getByRole('button', { name: 'Download' }).first().click();
    const [onDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Download CSV/i }).click(),
    ]);
    const onCsvPath = await onDownload.path();
    const onCsv = fs.readFileSync(onCsvPath!, 'utf8');
    expect(onCsv).toContain('+0h 30m');
    expect(onCsv).toContain('+2h 30m');
    expect(onCsv).toContain('+3h 00m');
    expect(onCsv).not.toContain('+2h 45m');

    expect(pageErrors).toEqual([]);
  });
});
