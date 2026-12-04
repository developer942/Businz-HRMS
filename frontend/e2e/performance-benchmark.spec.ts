import { expect, test, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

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

const DEPARTMENTS = [
  'Production',
  'FLOOR',
  'Dispatch',
  'Dispatch Loading',
  'Sales',
  'HR',
  'Accounts',
  'Engineering',
];

function buildRealisticDataset() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const maxDay = Math.max(1, Math.min(now.getDate(), 28));
  const empCount = 250;

  const departments = DEPARTMENTS.map((name, idx) => ({
    id: `dept-${idx + 1}`,
    name,
    code: name.slice(0, 4).toUpperCase(),
  }));

  const shifts = [
    {
      id: 'shift-gen',
      shift_name: 'General Shift',
      shiftName: 'General Shift',
      start_time: '09:00 AM',
      startTime: '09:00 AM',
      end_time: '06:00 PM',
      endTime: '06:00 PM',
      working_hours: 9,
      workingHours: 9,
      grace_period_mins: 15,
      gracePeriodMins: 15,
      break_duration_mins: 45,
      breakDurationMins: 45,
    },
  ];

  const employees: any[] = [];
  for (let i = 1; i <= empCount; i++) {
    const code = `VRM-${String(i).padStart(3, '0')}`;
    const dept = DEPARTMENTS[i % DEPARTMENTS.length];
    const first = i === 1 ? 'Velmurugan' : `Employee${i}`;
    const last = i === 1 ? 'M' : `${dept.replace(/\s+/g, '')}Staff`;
    employees.push({
      id: i === 1 ? CEO_USER.id : `emp-uuid-${i}`,
      employee_id: code,
      employeeId: code,
      first_name: first,
      last_name: last,
      firstName: first,
      lastName: last,
      email: i === 1 ? CEO_USER.email : `emp${i}@vrmstructures.in`,
      phone: `98765${String(10000 + i).slice(-5)}`,
      department: dept,
      department_id: `dept-${(i % DEPARTMENTS.length) + 1}`,
      designation: i === 1 ? 'CEO' : i % 10 === 0 ? 'Team Lead' : 'Associate',
      role: i === 1 ? 'Super Admin' : 'Employee',
      status: i % 25 === 0 ? 'Inactive' : 'Active',
      joining_date: '2024-01-15',
      joiningDate: '2024-01-15',
      work_shift: 'General Shift (09:00 AM - 06:00 PM)',
      workShift: 'General Shift (09:00 AM - 06:00 PM)',
      reporting_manager: i === 1 ? '' : 'Velmurugan M',
      basic_salary: 12000 + (i % 8) * 1500,
      basicSalary: 12000 + (i % 8) * 1500,
      company_id: 'company-a',
      salary_details: {
        monthlyCtc: 25000 + (i % 10) * 2000,
        grossSalary: 25000 + (i % 10) * 2000,
        basicSalary: 12000 + (i % 8) * 1500,
      },
      salaryDetails: {
        monthlyCtc: 25000 + (i % 10) * 2000,
        grossSalary: 25000 + (i % 10) * 2000,
        basicSalary: 12000 + (i % 8) * 1500,
      },
      profile_data: {
        currentAddress: `${i} Industrial Estate, Chennai`,
        permanentAddress: `${i} Industrial Estate, Chennai`,
        emergencyContactName: `Contact ${i}`,
        emergencyContactPhone: `91234${String(10000 + i).slice(-5)}`,
        bankName: 'HDFC Bank',
        accountNumber: `501000${String(100000 + i)}`,
        ifscCode: 'HDFC0000123',
      },
    });
  }

  // Generate ~5,500 attendance records (250 employees x 22 days across current & prior month)
  const attendance: any[] = [];
  const prevMonthDate = new Date(yyyy, now.getMonth() - 1, 1);
  const prevY = prevMonthDate.getFullYear();
  const prevM = String(prevMonthDate.getMonth() + 1).padStart(2, '0');
  const dates: string[] = [];
  for (let d = 1; d <= maxDay; d++) {
    dates.push(`${yyyy}-${mm}-${String(d).padStart(2, '0')}`);
  }
  const extraDaysNeeded = Math.max(0, 22 - dates.length);
  for (let d = 28; d > 28 - extraDaysNeeded && d >= 1; d--) {
    dates.push(`${prevY}-${prevM}-${String(d).padStart(2, '0')}`);
  }

  let attSeq = 1;
  for (const emp of employees) {
    if (emp.employeeId === 'VRM-001') continue;
    for (let di = 0; di < dates.length; di++) {
      const dateIso = dates[di];
      const isLate = (attSeq + di) % 9 === 0;
      const isOt = (attSeq + di) % 5 === 0;
      attendance.push({
        id: `att-${attSeq++}`,
        employee_id: emp.id,
        employees: {
          employee_id: emp.employeeId,
          first_name: emp.firstName,
          last_name: emp.lastName,
        },
        date: dateIso,
        shift_date: dateIso,
        check_in: isLate ? '09:35 AM' : '09:00 AM',
        check_out: isOt ? '08:45 PM' : '06:05 PM',
        working_hours: isOt ? 11.75 : 9.08,
        ot_hours: isOt ? 2.75 : 0,
        status: isLate ? 'Late' : 'Present',
        late_status: isLate ? 'Late (<30m)' : 'On Time',
        method: 'Face Recognition',
      });
    }
  }

  const leaves: any[] = [];
  for (let i = 1; i <= 200; i++) {
    const emp = employees[(i % (empCount - 1)) + 1];
    leaves.push({
      id: `lv-${i}`,
      employee_id: emp.id,
      employeeId: emp.employeeId,
      employee_name: `${emp.firstName} ${emp.lastName}`,
      department: emp.department,
      leave_type: i % 3 === 0 ? 'Sick Leave' : 'Casual Leave',
      start_date: dates[0],
      end_date: dates[0],
      days_count: 1,
      reason: 'Personal',
      status: i % 4 === 0 ? 'Pending' : 'Approved',
    });
  }

  const payrollRecords: any[] = [];
  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const monthName = monthNames[now.getMonth()];
  for (let i = 2; i <= 151; i++) {
    const emp = employees[i - 1];
    payrollRecords.push({
      id: `pay-${i}`,
      employee_id: emp.id,
      employeeId: emp.employeeId,
      employee_name: `${emp.firstName} ${emp.lastName}`,
      department: emp.department,
      month: monthName,
      year: yyyy,
      basic_salary: emp.basicSalary,
      gross_salary: emp.salaryDetails.monthlyCtc,
      net_salary: emp.salaryDetails.monthlyCtc - 1800,
      total_deductions: 1800,
      status: 'Draft',
    });
  }

  const companySettings = [
    {
      setting_key: 'overtime_policy_data',
      setting_val: {
        id: 'OTP-001',
        enabled: true,
        wageBase: 'GROSS',
        divisorMode: 'CALENDAR_DAYS',
        defaultDailyPaidHours: 9,
        otEligibleAfterMinutes: 570,
        roundOtToNearest30Mins: false,
        defaultMultiplier: '1x Salary',
        regularMultiplier: 1,
        effectiveFrom: '2026-01-01',
        version: 2,
      },
    },
    {
      setting_key: 'department_ot_policies_data',
      setting_val: DEPARTMENTS.map((dept, idx) => ({
        id: `DOT-${idx + 1}`,
        department: dept,
        otAllowed: idx < 4,
        standardShiftHours: 9,
        otEligibleAfterMinutes: 570,
        roundOtToNearest30Mins: false,
        effectiveFrom: '2026-01-01',
      })),
    },
  ];

  return {
    departments,
    shifts,
    employees,
    attendance,
    leaves,
    payrollRecords,
    companySettings,
    targetDate: dates[0],
  };
}

async function setupRoutes(page: Page, dataset: ReturnType<typeof buildRealisticDataset>, user = CEO_USER) {
  const apiHits: string[] = [];
  const token = 'vrm_session_' + Buffer.from(JSON.stringify(user)).toString('base64');

  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('vrm_auth_token', token);
      localStorage.setItem('vrm_hrms_token', token);
      localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
      sessionStorage.setItem('vrm_active_module', 'dashboard');
    },
    { token, user }
  );

  const respondRest = async (route: any) => {
    const url = route.request().url();
    apiHits.push(`${route.request().method()} ${new URL(url).pathname}`);
    if (url.includes('/company_settings')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(dataset.companySettings) });
      return;
    }
    if (url.includes('/departments')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(dataset.departments) });
      return;
    }
    if (url.includes('/shifts')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(dataset.shifts) });
      return;
    }
    if (url.includes('/employees')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(dataset.employees) });
      return;
    }
    if (url.includes('/attendance')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(dataset.attendance) });
      return;
    }
    if (url.includes('/leave_requests') || url.includes('/leaves')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(dataset.leaves) });
      return;
    }
    if (url.includes('/payroll_records')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(dataset.payrollRecords) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  };

  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    apiHits.push(`${route.request().method()} ${new URL(url).pathname}`);
    if (url.includes('/api/v1/auth/me')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, user }) });
      return;
    }
    if (url.includes('/api/v1/employees')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: dataset.employees }) });
      return;
    }
    if (url.includes('/api/v1/attendance')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: dataset.attendance }) });
      return;
    }
    if (url.includes('/api/v1/leaves')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: dataset.leaves }) });
      return;
    }
    if (url.includes('/api/v1/departments')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: dataset.departments }) });
      return;
    }
    if (url.includes('/api/v1/shifts')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: dataset.shifts }) });
      return;
    }
    if (url.includes('/api/v1/payroll')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: dataset.payrollRecords }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
  });

  await page.route('**/api/v1/data/**', respondRest);
  await page.route('**/rest/v1/**', respondRest);
  return apiHits;
}

/**
 * Measures real typing-to-screen latency inside the browser page for every keystroke
 * (dispatching native input updates and awaiting requestAnimationFrame paint).
 */
async function measureKeystrokeLatencies(page: Page, inputSelector: string, text: string) {
  return await page.evaluate(
    async ({ selector, text }) => {
      const input = document.querySelector(selector) as HTMLInputElement | null;
      if (!input) throw new Error(`Input not found: ${selector}`);
      input.focus();

      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      const perKeyMs: number[] = [];
      let current = input.value || '';

      for (const ch of text) {
        current += ch;
        const t0 = performance.now();
        nativeSetter?.call(input, current);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        );
        const t1 = performance.now();
        perKeyMs.push(Number((t1 - t0).toFixed(1)));
      }

      const avg = Number((perKeyMs.reduce((a, b) => a + b, 0) / perKeyMs.length).toFixed(1));
      const max = Number(Math.max(...perKeyMs).toFixed(1));
      return { perKeyMs, avg, max };
    },
    { selector: inputSelector, text }
  );
}

async function measureInputValueChange(page: Page, inputSelector: string, nextValue: string) {
  return await page.evaluate(
    async ({ selector, nextValue }) => {
      const input = document.querySelector(selector) as HTMLInputElement | null;
      if (!input) throw new Error(`Input not found: ${selector}`);
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      const t0 = performance.now();
      nativeSetter?.call(input, nextValue);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
      return Number((performance.now() - t0).toFixed(1));
    },
    { selector: inputSelector, nextValue }
  );
}

test('Production Build Performance Benchmark (250 Employees, ~5,500 Attendance Records)', async ({ page }) => {
  const dataset = buildRealisticDataset();
  const apiHits = await setupRoutes(page, dataset);
  const metrics: Record<string, any> = {
    dataset: {
      employees: dataset.employees.length,
      attendanceRecords: dataset.attendance.length,
      leaves: dataset.leaves.length,
      payrollRecords: dataset.payrollRecords.length,
    },
  };

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.hrms-layout')).toBeVisible({ timeout: 20000 });
  // Wait for initial cloud sync hydration to populate employees & attendance
  await page.waitForTimeout(1500);

  // Pin sidebar open so nav items are consistently clickable (also test hover before pinning)
  const sidebarEl = page.locator('aside.hrms-sidebar');
  await expect(sidebarEl).toBeVisible();
  const hoverStart = await page.evaluate(() => performance.now());
  await sidebarEl.hover();
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  metrics.sidebarHoverMs = Number(((await page.evaluate(() => performance.now())) - hoverStart).toFixed(1));

  // Helper to click a sidebar nav item and measure BOTH click-to-feedback AND click-to-usable-content
  const measureSidebarNav = async (label: string, usableSelector: string) => {
    const hitsBefore = apiHits.length;
    await sidebarEl.hover();
    const navItem = sidebarEl.locator('.nav-item', { hasText: label }).first();
    await expect(navItem).toBeVisible({ timeout: 10000 });

    const feedbackMs = await page.evaluate(
      async ({ labelText }) => {
        const items = Array.from(document.querySelectorAll('aside.hrms-sidebar .nav-item'));
        const target = items.find((el) => el.textContent?.includes(labelText)) as HTMLElement | undefined;
        if (!target) throw new Error(`Sidebar item not found: ${labelText}`);
        const t0 = performance.now();
        target.click();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        return Number((performance.now() - t0).toFixed(1));
      },
      { labelText: label }
    );

    const tAfterFeedback = await page.evaluate(() => performance.now());
    await expect(page.locator(usableSelector).first()).toBeVisible({ timeout: 20000 });
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    const usableMs = Number(
      (feedbackMs + ((await page.evaluate(() => performance.now())) - tAfterFeedback)).toFixed(1)
    );
    const hitsDelta = apiHits.length - hitsBefore;
    return { clickToFeedbackMs: feedbackMs, clickToUsableMs: usableMs, networkRequests: hitsDelta };
  };

  // =========================================================================
  // 1. SIDEBAR NAVIGATION: Dashboard -> Employee Directory
  // =========================================================================
  const empSearchSel = 'input[placeholder*="Search by Employee ID"]';
  metrics.navToEmployeeDirectory = await measureSidebarNav('Employee Directory', empSearchSel);
  // Ensure dataset is hydrated in table (250 employees)
  await expect(page.getByText('Employee2', { exact: false }).first()).toBeVisible({ timeout: 15000 });

  // =========================================================================
  // 2. EMPLOYEE DIRECTORY SEARCH (Rapid typing, cross-page match, backspace, paste, clear)
  // =========================================================================
  const empApiBefore = apiHits.length;
  const empType = await measureKeystrokeLatencies(page, empSearchSel, 'VRM-245');
  const tEmpResultStart = await page.evaluate(() => performance.now());
  await expect(page.locator('tbody').getByText('Employee245', { exact: false }).first()).toBeVisible({ timeout: 10000 });
  const empSearchToResultsMs = Number(
    (empType.perKeyMs[empType.perKeyMs.length - 1] + ((await page.evaluate(() => performance.now())) - tEmpResultStart)).toFixed(1)
  );

  // Backspace 1 char -> VRM-24 (matches VRM-240..249)
  const empBackspaceMs = await measureInputValueChange(page, empSearchSel, 'VRM-24');
  // Paste "Production"
  const empPasteMs = await measureInputValueChange(page, empSearchSel, 'Production');
  await expect(page.locator('tbody').getByText('Production', { exact: false }).first()).toBeVisible({ timeout: 5000 });
  // Clear -> immediately restores full list (Employee2 back on page 1)
  const tEmpClearStart = await page.evaluate(() => performance.now());
  const empClearPaintMs = await measureInputValueChange(page, empSearchSel, '');
  await expect(page.locator('tbody').getByText('Employee2', { exact: false }).first()).toBeVisible({ timeout: 5000 });
  const empClearRestoreMs = Number(((await page.evaluate(() => performance.now())) - tEmpClearStart).toFixed(1));

  metrics.employeeDirectorySearch = {
    typingToScreenAvgMs: empType.avg,
    typingToScreenMaxMs: empType.max,
    searchToResultsMs: empSearchToResultsMs,
    backspacePaintMs: empBackspaceMs,
    pastePaintMs: empPasteMs,
    clearPaintMs: empClearPaintMs,
    clearRestoreMs: empClearRestoreMs,
    apiCallsDuringSearch: apiHits.length - empApiBefore,
  };

  // =========================================================================
  // 3. OPENING AN EMPLOYEE RECORD (Click Employee Row -> EmployeeProfile)
  // =========================================================================
  const empProfileFeedbackMs = await page.evaluate(async () => {
    const row = Array.from(document.querySelectorAll('tbody tr')).find((tr) =>
      tr.textContent?.includes('Employee2')
    ) as HTMLElement | undefined;
    if (!row) throw new Error('Employee2 row not found');
    const viewBtn = (row.querySelector('button[aria-label="View Profile"]') as HTMLElement) || row;
    const t0 = performance.now();
    viewBtn.click();
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    return Number((performance.now() - t0).toFixed(1));
  });
  const tProfUsableStart = await page.evaluate(() => performance.now());
  await expect(page.locator('.employee-profile-banner')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('.employee-profile-banner').getByText('Employee2', { exact: false })).toBeVisible();
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const empProfileUsableMs = Number(
    (empProfileFeedbackMs + ((await page.evaluate(() => performance.now())) - tProfUsableStart)).toFixed(1)
  );
  metrics.openEmployeeRecord = {
    clickToFeedbackMs: empProfileFeedbackMs,
    clickToUsableMs: empProfileUsableMs,
  };

  // Close profile cleanly via Escape
  await page.keyboard.press('Escape');
  await expect(page.locator('.employee-profile-banner')).toBeHidden({ timeout: 5000 });

  // =========================================================================
  // 4. SIDEBAR NAVIGATION: Employee Directory -> Attendance Report (Muster Roll)
  // =========================================================================
  const attReportSearchSel = 'input[placeholder="Search employee, ID, or dept..."]';
  metrics.navToAttendanceReport = await measureSidebarNav('Attendance Report', attReportSearchSel);
  await page.waitForTimeout(300);

  // =========================================================================
  // 5. ATTENDANCE REPORT SEARCH (Muster Roll + Report Views)
  // =========================================================================
  const attRepApiBefore = apiHits.length;
  const attRepType = await measureKeystrokeLatencies(page, attReportSearchSel, 'Employee245');
  const tAttRepResStart = await page.evaluate(() => performance.now());
  await expect(page.getByText('Employee245', { exact: false }).first()).toBeVisible({ timeout: 10000 });
  const attRepSearchToResultsMs = Number(
    (attRepType.perKeyMs[attRepType.perKeyMs.length - 1] + ((await page.evaluate(() => performance.now())) - tAttRepResStart)).toFixed(1)
  );
  const tAttRepClearStart = await page.evaluate(() => performance.now());
  const attRepClearPaintMs = await measureInputValueChange(page, attReportSearchSel, '');
  await expect(page.getByText('Employee2', { exact: false }).first()).toBeVisible({ timeout: 10000 });
  const attRepClearRestoreMs = Number(((await page.evaluate(() => performance.now())) - tAttRepClearStart).toFixed(1));

  metrics.attendanceReportSearch = {
    typingToScreenAvgMs: attRepType.avg,
    typingToScreenMaxMs: attRepType.max,
    searchToResultsMs: attRepSearchToResultsMs,
    clearPaintMs: attRepClearPaintMs,
    clearRestoreMs: attRepClearRestoreMs,
    apiCallsDuringSearch: apiHits.length - attRepApiBefore,
  };

  // =========================================================================
  // 6. SIDEBAR NAVIGATION: Attendance Report -> Attendance Log (FaceAttendance log mode)
  // =========================================================================
  const attLogSearchSel = 'input[placeholder="Search employee name, ID, or department..."]';
  metrics.navToAttendanceLog = await measureSidebarNav('Attendance Log', attLogSearchSel);
  await page.waitForTimeout(300);

  // =========================================================================
  // 7. ATTENDANCE LOG SEARCH (5,500 records across 250 employees)
  // =========================================================================
  const attLogApiBefore = apiHits.length;
  const attLogType = await measureKeystrokeLatencies(page, attLogSearchSel, 'Employee245');
  const tAttLogResStart = await page.evaluate(() => performance.now());
  await expect(page.getByTestId('attendance-log-records-list').getByText('Employee245', { exact: false }).first()).toBeVisible({ timeout: 10000 });
  const attLogSearchToResultsMs = Number(
    (attLogType.perKeyMs[attLogType.perKeyMs.length - 1] + ((await page.evaluate(() => performance.now())) - tAttLogResStart)).toFixed(1)
  );
  const tAttLogClearStart = await page.evaluate(() => performance.now());
  const attLogClearPaintMs = await measureInputValueChange(page, attLogSearchSel, '');
  await expect(page.getByTestId('attendance-log-records-list').getByText('Employee2', { exact: false }).first()).toBeVisible({ timeout: 10000 });
  const attLogClearRestoreMs = Number(((await page.evaluate(() => performance.now())) - tAttLogClearStart).toFixed(1));

  metrics.attendanceLogSearch = {
    typingToScreenAvgMs: attLogType.avg,
    typingToScreenMaxMs: attLogType.max,
    searchToResultsMs: attLogSearchToResultsMs,
    clearPaintMs: attLogClearPaintMs,
    clearRestoreMs: attLogClearRestoreMs,
    apiCallsDuringSearch: apiHits.length - attLogApiBefore,
  };

  // =========================================================================
  // 8. MORE SIDEBAR SWITCHES: Payroll -> Settings -> Dashboard (Rapid switch test)
  // =========================================================================
  metrics.navToPayroll = await measureSidebarNav('Payroll', 'input[placeholder*="Search"]');
  metrics.navToSettings = await measureSidebarNav('Settings', 'h1');
  metrics.navToDashboard = await measureSidebarNav('Dashboard', '.hrms-content');

  // Rapid consecutive switching test (Employees -> Attendance Report -> Payroll -> Dashboard)
  const rapidStart = await page.evaluate(() => performance.now());
  for (const label of ['Employee Directory', 'Attendance Report', 'Payroll', 'Dashboard']) {
    await page.evaluate(
      ({ labelText }) => {
        const items = Array.from(document.querySelectorAll('aside.hrms-sidebar .nav-item'));
        const target = items.find((el) => el.textContent?.includes(labelText)) as HTMLElement | undefined;
        target?.click();
      },
      { labelText: label }
    );
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
  }
  const rapidTotalMs = Number(((await page.evaluate(() => performance.now())) - rapidStart).toFixed(1));
  metrics.rapidFourPageSwitchTotalMs = rapidTotalMs;
  metrics.totalNetworkRequestsSession = apiHits.length;

  const outFile = process.env.PERF_OUT_FILE || path.join(process.cwd(), 'test-results', 'perf-metrics.json');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(metrics, null, 2), 'utf8');
  console.log('\n=== PERFORMANCE BENCHMARK RESULTS ===\n' + JSON.stringify(metrics, null, 2));
});

test('Search debounce, stale-response cancellation, cross-page search & role-permission isolation', async ({ page }) => {
  const dataset = buildRealisticDataset();
  await setupRoutes(page, dataset, CEO_USER);

  // Mock server-backed Contact Card Scanner search with deliberate out-of-order delay on stale queries
  const customerRequests: string[] = [];
  const allContacts = [
    { id: 'c-1', customerId: 'CUST-001', customerName: 'Arun Kumar', companyName: 'Apex Energy', contactNumber: '+919876500001', email: 'arun@apex.in', collectedByName: 'Velmurugan M', collectedDate: '2026-12-01', consentStatus: 'Opted-In' },
    { id: 'c-2', customerId: 'CUST-002', customerName: 'Solar Master', companyName: 'SunGrid Power', contactNumber: '+919876500002', email: 'solar@sungrid.in', collectedByName: 'Velmurugan M', collectedDate: '2026-12-01', consentStatus: 'Unknown' },
    { id: 'c-3', customerId: 'CUST-003', customerName: 'Meena Devi', companyName: 'Metro Infra', contactNumber: '+919876500003', email: 'meena@metro.in', collectedByName: 'Velmurugan M', collectedDate: '2026-12-01', consentStatus: 'Opted-In' },
  ];

  await page.route('**/api/v1/customers**', async (route) => {
    const url = new URL(route.request().url());
    const search = (url.searchParams.get('search') || '').trim();
    customerRequests.push(search);

    if (search.toLowerCase() === 'solar') {
      // Deliberately slower response for search so clearing before it returns tests stale cancellation
      await new Promise((r) => setTimeout(r, 450));
      const matched = allContacts.filter((c) => c.customerName.toLowerCase().includes('solar'));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { customers: matched, total: matched.length, page: 1, pageSize: 10, totalPages: 1 } }),
      });
      return;
    }

    const matched = search
      ? allContacts.filter((c) => c.customerName.toLowerCase().includes(search.toLowerCase()) || c.companyName.toLowerCase().includes(search.toLowerCase()))
      : allContacts;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { customers: matched, total: matched.length, page: 1, pageSize: 10, totalPages: 1 } }),
    });
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.hrms-layout')).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(1000);

  // 1. Cross-page search on Employee Directory (VRM-249 is on page 25 of 25!)
  await page.evaluate(() => (window as any).__setModule('employees'));
  const empSearch = page.locator('input[placeholder*="Search by Employee ID"]').first();
  await expect(empSearch).toBeVisible({ timeout: 10000 });
  await empSearch.fill('VRM-249');
  await expect(page.locator('tbody').getByText('Employee249', { exact: false }).first()).toBeVisible({ timeout: 5000 });
  await empSearch.fill('');
  await expect(page.locator('tbody').getByText('Employee2', { exact: false }).first()).toBeVisible({ timeout: 5000 });

  // 2. Server-backed search debounce (250ms) + stale cancellation on clear in Contact Card Scanner
  await page.evaluate(() => (window as any).__setModule('customer_data'));
  const custSearch = page.locator('input[placeholder*="Search by Name"]').first();
  await expect(custSearch).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Arun Kumar').first()).toBeVisible({ timeout: 10000 });

  const reqsBeforeTyping = customerRequests.length;
  // Type "Solar" rapidly (15ms/keystroke) -> must debounce and NOT fire 5 separate API requests!
  await custSearch.click();
  await custSearch.pressSequentially('Solar', { delay: 15 });
  // Wait just enough for the 250ms debounce to fire the "Solar" request (which takes 450ms on server)
  await page.waitForTimeout(320);
  const reqsDuringRapidType = customerRequests.slice(reqsBeforeTyping);
  expect(reqsDuringRapidType.length).toBeLessThanOrEqual(1);

  // Immediately clear BEFORE the slow "Solar" response resolves -> stale response must be ignored/aborted
  await custSearch.fill('');
  await page.waitForTimeout(600);
  // All 3 unfiltered contacts must remain visible (NOT overwritten by stale "Solar" response!)
  await expect(page.getByText('Arun Kumar').first()).toBeVisible({ timeout: 5000 });
  await expect(page.getByText('Meena Devi').first()).toBeVisible({ timeout: 5000 });
});

test('Role-permission isolation during search and navigation (Employee role)', async ({ page }) => {
  const dataset = buildRealisticDataset();
  const EMP_USER = {
    id: 'emp-uuid-10',
    name: 'Employee10 DispatchStaff',
    email: 'emp10@vrmstructures.in',
    role: 'Employee',
    employeeId: 'VRM-010',
    department: 'Dispatch',
    designation: 'Associate',
    company_id: 'company-a',
    companyId: 'company-a',
  };
  await setupRoutes(page, dataset, EMP_USER);

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.hrms-layout')).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(1000);

  // Standard Employee must NOT see Employee Directory or Attendance Report in sidebar
  const sidebar = page.locator('aside.hrms-sidebar');
  await sidebar.hover();
  await expect(sidebar.locator('.nav-item', { hasText: 'Employee Directory' })).toHaveCount(0);
  await expect(sidebar.locator('.nav-item', { hasText: 'Attendance Report' })).toHaveCount(0);

  // In Attendance Log, Employee only sees their own logs and cannot search/view other employees (Employee245)
  await page.evaluate(() => (window as any).__setModule('attendance_log'));
  await page.waitForTimeout(600);
  await expect(page.getByText('Employee245', { exact: false })).toHaveCount(0);
});
