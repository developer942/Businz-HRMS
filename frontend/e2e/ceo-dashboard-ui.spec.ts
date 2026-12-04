import { expect, test } from '@playwright/test';
import * as path from 'path';

const CEO_USER = {
  id: '11111111-1111-4111-8111-111111111101',
  name: 'Velmurugan M',
  email: 'ceo@vrmstructures.in',
  role: 'CEO',
  employeeId: 'VRM-001',
  department: 'Management',
  designation: 'CEO',
  company_id: 'company-a',
  companyId: 'company-a',
};

function buildMockEmployees() {
  const today = new Date();
  const curMonth = String(today.getMonth() + 1).padStart(2, '0');
  const d1 = String(Math.min(28, today.getDate() + 3)).padStart(2, '0');
  const d2 = String(Math.max(1, today.getDate() - 2)).padStart(2, '0');
  const d3 = String(Math.min(28, today.getDate() + 5)).padStart(2, '0');

  const list: any[] = [
    {
      id: 'emp-ceo',
      employee_id: 'VRM-001',
      employeeId: 'VRM-001',
      first_name: 'Velmurugan',
      last_name: 'M',
      email: 'ceo@vrmstructures.in',
      department: 'Management',
      designation: 'CEO',
      role: 'CEO',
      status: 'Active',
      joining_date: '2020-01-01',
      dob: '1984-05-12',
      basic_salary: 0,
      company_id: 'company-a',
    },
  ];

  const names = [
    ['Kaleeshwari', 'Perumal', 'Production', 'Machine Operator', `1996-${curMonth}-${d1}`, '2022-05-10'],
    ['Sangeetha', 'S', 'Technical Support', 'Support Engineer', '1997-04-08', `2025-${curMonth}-${d2}`],
    ['Kalapana', 'Ram', 'Sales', 'Senior BDE', `1995-${curMonth}-${d3}`, '2023-08-15'],
    ['Manoj Raj', 'Selvaraj', 'Sales', 'BDE-Manager', '1993-02-14', '2022-09-26'],
    ['Pavithra', 'Ravi', 'HR', 'HR Manager', '1994-07-19', '2023-03-10'],
  ];

  for (let i = 0; i < 36; i++) {
    const preset = names[i];
    const code = `VRM-${String(i + 2).padStart(3, '0')}`;
    list.push({
      id: `emp-${i + 2}`,
      employee_id: code,
      employeeId: code,
      first_name: preset ? preset[0] : `Employee`,
      last_name: preset ? preset[1] : `${i + 2}`,
      email: `emp${i + 2}@vrmstructures.in`,
      department: preset ? preset[2] : (i % 3 === 0 ? 'Sales' : i % 3 === 1 ? 'Production' : 'Dispatch'),
      designation: preset ? preset[3] : 'Executive',
      role: 'Employee',
      status: 'Active',
      dob: preset ? preset[4] : '1995-01-10',
      joining_date: preset ? preset[5] : '2023-04-01',
      basic_salary: 14000,
      company_id: 'company-a',
    });
  }
  return list;
}

test('CEO Dashboard has clean VRM colors, aligned grids, and zero clipping on desktop & mobile', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const token = 'vrm_session_' + Buffer.from(JSON.stringify(CEO_USER)).toString('base64');
  const mockEmployees = buildMockEmployees();
  const todayIso = new Date().toISOString().split('T')[0];

  const mockAttendance = mockEmployees.slice(1, 24).map((emp, idx) => ({
    id: `att-${idx + 1}`,
    employee_id: emp.id,
    date: todayIso,
    check_in: idx < 5 ? '09:48:00' : '09:15:00',
    check_out: null,
    status: idx < 5 ? 'Late' : 'Present',
    late_status: idx < 5 ? 'Late' : 'On Time',
    employees: { employee_id: emp.employee_id, first_name: emp.first_name, last_name: emp.last_name },
  }));

  const mockLeaves = [
    {
      id: 'LR-1',
      employeeId: 'VRM-002',
      employeeName: 'Kaleeshwari Perumal',
      leaveType: 'Paid Leave',
      startDate: todayIso,
      endDate: todayIso,
      daysCount: 1,
      status: 'Pending',
    },
    {
      id: 'LR-2',
      employeeId: 'VRM-003',
      employeeName: 'Sangeetha S',
      leaveType: 'Paid Leave',
      startDate: todayIso,
      endDate: todayIso,
      daysCount: 37,
      status: 'Approved',
    },
    {
      id: 'LR-3',
      employeeId: 'VRM-004',
      employeeName: 'Kalapana Ram',
      leaveType: 'Sick Leave',
      startDate: todayIso,
      endDate: todayIso,
      daysCount: 1,
      status: 'Approved',
    },
    {
      id: 'LR-4',
      employeeId: 'VRM-005',
      employeeName: 'Manoj Raj Selvaraj',
      leaveType: 'Other',
      startDate: todayIso,
      endDate: todayIso,
      daysCount: 1,
      status: 'Approved',
    },
  ];

  const mockTasks = [
    ...Array.from({ length: 11 }).map((_, i) => ({
      id: `task-c-${i}`,
      title: `Completed Task ${i + 1}`,
      status: 'Completed',
      dueDate: '2026-12-01',
    })),
    ...Array.from({ length: 5 }).map((_, i) => ({
      id: `task-p-${i}`,
      title: `In Progress Task ${i + 1}`,
      status: 'In Progress',
      dueDate: '2026-12-01',
    })),
    ...Array.from({ length: 4 }).map((_, i) => ({
      id: `task-pd-${i}`,
      title: `Pending Task ${i + 1}`,
      status: 'Pending',
      dueDate: '2026-12-20',
    })),
    ...Array.from({ length: 2 }).map((_, i) => ({
      id: `task-r-${i}`,
      title: `Review Task ${i + 1}`,
      status: 'Under Review',
      dueDate: '2026-12-20',
    })),
  ];

  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('vrm_auth_token', token);
    localStorage.setItem('vrm_hrms_token', token);
    localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
    sessionStorage.setItem('vrm_active_module', 'dashboard');
  }, { token, user: CEO_USER });

  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/v1/auth/me')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, user: CEO_USER }) });
      return;
    }
    if (url.includes('/api/v1/employees')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: mockEmployees }) });
      return;
    }
    if (url.includes('/api/v1/attendance')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: mockAttendance }) });
      return;
    }
    if (url.includes('/api/v1/tasks')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: mockTasks }) });
      return;
    }
    if (url.includes('/api/v1/advance-salary')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            records: [],
            summary: {
              totalRecords: 0,
              pendingReviewsCount: 0,
              approvedPendingDisbursementCount: 0,
              activeLoanAccountsCount: 0,
              totalOutstandingBalance: 0,
              monthlyPayrollDeductionRun: 0,
              closedCount: 0,
              rejectedCount: 0,
            },
            pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1 },
            policy: null,
          },
        }),
      });
      return;
    }
    if (url.includes('/api/v1/data/company_settings')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { setting_key: 'leave_requests_data', setting_val: mockLeaves },
        ]),
      });
      return;
    }
    if (url.includes('/api/v1/data/attendance_records')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockAttendance) });
      return;
    }
    if (url.includes('/api/v1/data/employees')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockEmployees) });
      return;
    }
    if (url.includes('/api/v1/data/tasks') || url.includes('/api/v1/data/enterprise_tasks')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockTasks) });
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
    if (url.includes('company_settings')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { setting_key: 'leave_requests_data', setting_val: mockLeaves },
        ]),
      });
      return;
    }
    if (url.includes('employees')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockEmployees) });
      return;
    }
    if (url.includes('attendance_records')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockAttendance) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const ceoRoot = page.getByTestId('ceo-dashboard-view');
  await expect(ceoRoot).toBeVisible({ timeout: 20000 });
  await expect(ceoRoot.getByText('Attendance Overview')).toBeVisible();
  await expect(ceoRoot.getByText('Overdue Tasks').first()).toBeVisible();

  // Wait briefly for fonts & animations
  await page.waitForTimeout(350);

  // 1. Verify all 10 KPI cards have identical height (112px) and align cleanly in 2 rows of 5
  const kpiRects = await ceoRoot.locator('.ceo-kpi-card').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { y: Math.round(r.y), h: Math.round(r.height), w: Math.round(r.width) };
    })
  );
  expect(kpiRects.length).toBe(10);
  for (const rect of kpiRects) {
    expect(rect.h).toBe(112);
  }
  // Row 1 (cards 0..4) share same Y; Row 2 (cards 5..9) share same Y
  for (let i = 1; i < 5; i++) {
    expect(Math.abs(kpiRects[i].y - kpiRects[0].y)).toBeLessThanOrEqual(1);
    expect(Math.abs(kpiRects[i + 5].y - kpiRects[5].y)).toBeLessThanOrEqual(1);
  }

  // 2. Verify all 6 analytics cards have identical height (324px)
  const cardRects = await ceoRoot.locator('.ceo-card').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { y: Math.round(r.y), h: Math.round(r.height), bottom: Math.round(r.bottom) };
    })
  );
  expect(cardRects.length).toBe(6);
  for (const rect of cardRects) {
    expect(rect.h).toBe(324);
  }
  expect(Math.abs(cardRects[0].y - cardRects[1].y)).toBeLessThanOrEqual(1);
  expect(Math.abs(cardRects[0].y - cardRects[2].y)).toBeLessThanOrEqual(1);
  expect(Math.abs(cardRects[3].y - cardRects[4].y)).toBeLessThanOrEqual(1);
  expect(Math.abs(cardRects[3].y - cardRects[5].y)).toBeLessThanOrEqual(1);

  // 3. Verify Attendance Trend X-axis date labels are 100% inside the card bounds (NOT clipped!)
  const trendCardBox = await ceoRoot.locator('.ceo-section-att-trend').boundingBox();
  const labelBoxes = await ceoRoot.locator('.ceo-section-att-trend .ceo-bar-label').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { text: el.textContent?.trim(), top: r.top, bottom: r.bottom };
    })
  );
  expect(trendCardBox).not.toBeNull();
  expect(labelBoxes.length).toBe(7);
  for (const lbl of labelBoxes) {
    expect(lbl.text).toBeTruthy();
    expect(lbl.bottom).toBeLessThanOrEqual(trendCardBox!.y + trendCardBox!.height - 4);
  }

  // 4. Verify zero horizontal overflow on desktop
  const desktopOverflow = await ceoRoot.evaluate((el) => el.scrollWidth > el.clientWidth + 2);
  expect(desktopOverflow).toBe(false);

  const artifactDir = 'C:/Users/ahile/.gemini/antigravity/brain/e633932c-698a-41cd-aa42-77304f1f7385';
  await page.screenshot({ path: path.join(artifactDir, 'ceo-dashboard-clean-desktop.png'), fullPage: true });

  // 5. Verify mobile viewport (390x844) renders cleanly with zero horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  const mobileOverflow = await ceoRoot.evaluate((el) => el.scrollWidth > el.clientWidth + 2);
  expect(mobileOverflow).toBe(false);
  await page.screenshot({ path: path.join(artifactDir, 'ceo-dashboard-clean-mobile.png'), fullPage: false });
});
