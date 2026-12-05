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

const SHIFTS_FIXTURE = [
  { id: 'shift-1', companyId: 'company-a', shiftName: '9:30 TO 6:30 Shift', startTime: '09:30', endTime: '18:30', workingHours: 9, breakDurationMins: 45, color: '#0E7490' },
  { id: 'shift-2', companyId: 'company-a', shiftName: "9:30-6'o Clock", startTime: '09:30', endTime: '18:00', workingHours: 8.5, breakDurationMins: 45, color: '#0284C7' },
  { id: 'shift-3', companyId: 'company-a', shiftName: "10'o Clock Shift", startTime: '10:00', endTime: '19:00', workingHours: 9, breakDurationMins: 45, color: '#0D9488' },
  { id: 'shift-4', companyId: 'company-a', shiftName: "9'o Clock Shift", startTime: '09:00', endTime: '18:00', workingHours: 9, breakDurationMins: 45, color: '#2563EB' },
  { id: 'shift-5', companyId: 'company-a', shiftName: '10:30 To 07:30', startTime: '10:30', endTime: '19:30', workingHours: 9, breakDurationMins: 45, color: '#0891B2' },
];

const ASSIGNMENT_SUMMARY_FIXTURE = [
  {
    shiftId: 'shift-1',
    shiftName: '9:30 TO 6:30 Shift',
    count: 20,
    employees: Array.from({ length: 20 }, (_, i) => ({
      id: `emp-1-${i}`,
      employeeId: `VRM-${String(i + 10).padStart(3, '0')}`,
      name: ['Ahilesh K', 'Parasakthi M', 'Vijay E', 'Karthik R'][i % 4],
      department: 'Production',
    })),
  },
  {
    shiftId: 'shift-2',
    shiftName: "9:30-6'o Clock",
    count: 1,
    employees: [{ id: 'emp-2-1', employeeId: 'VRM-031', name: 'Suresh P', department: 'Accounts' }],
  },
  {
    shiftId: 'shift-3',
    shiftName: "10'o Clock Shift",
    count: 8,
    employees: Array.from({ length: 8 }, (_, i) => ({
      id: `emp-3-${i}`,
      employeeId: `VRM-${String(i + 40).padStart(3, '0')}`,
      name: ['Jawahirulla M', 'Deepak S', 'Arun V'][i % 3],
      department: 'Sales',
    })),
  },
  {
    shiftId: 'shift-4',
    shiftName: "9'o Clock Shift",
    count: 5,
    employees: Array.from({ length: 5 }, (_, i) => ({
      id: `emp-4-${i}`,
      employeeId: `VRM-${String(i + 50).padStart(3, '0')}`,
      name: ['Ramesh K', 'Naveen B', 'Priya D'][i % 3],
      department: 'Operations',
    })),
  },
  {
    shiftId: 'shift-5',
    shiftName: '10:30 To 07:30',
    count: 3,
    employees: Array.from({ length: 3 }, (_, i) => ({
      id: `emp-5-${i}`,
      employeeId: `VRM-${String(i + 60).padStart(3, '0')}`,
      name: ['Manoj T', 'Divya R', 'Sathish M'][i % 3],
      department: 'Support',
    })),
  },
];

test('Shift Management renders clean card grid, no rostered summary bar, and centered swap empty state', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  const token = 'vrm_session_' + Buffer.from(JSON.stringify(CEO_USER)).toString('base64');
  await page.addInitScript(
    ({ token, user, shifts }) => {
      localStorage.setItem('vrm_auth_token', token);
      localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
      localStorage.setItem('vrm_hrms_shifts_company-a', JSON.stringify(shifts));
    },
    { token, user: CEO_USER, shifts: SHIFTS_FIXTURE }
  );

  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/shifts/assignment-summary')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: ASSIGNMENT_SUMMARY_FIXTURE }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });

  await page.route('**/rest/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/rest/v1/shifts')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          SHIFTS_FIXTURE.map(s => ({
            id: s.id,
            company_id: s.companyId,
            shift_name: s.shiftName,
            start_time: s.startTime,
            end_time: s.endTime,
            working_hours: s.workingHours,
            break_duration_mins: s.breakDurationMins,
            color: s.color,
            assignments: [],
          }))
        ),
      });
      return;
    }
    if (url.includes('/rest/v1/company_settings')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { setting_key: 'shifts_data', setting_val: SHIFTS_FIXTURE },
          { setting_key: 'shift_requests_data', setting_val: [] },
        ]),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    });
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });

  const sidebar = page.locator('aside.hrms-sidebar');
  await expect(sidebar).toBeVisible({ timeout: 15000 });
  await sidebar.hover();
  const shiftNav = sidebar.locator('a').filter({ hasText: /Shift Management/i }).first();
  await expect(shiftNav).toBeVisible({ timeout: 10000 });
  await shiftNav.click();
  await page.mouse.move(700, 300);
  await page.waitForTimeout(400);

  await expect(page.getByRole('heading', { name: 'Shift Management', level: 1 })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Active Workforce Rostered:')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Bulk Change Shift/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /Add Shift/i })).toBeVisible();

  const shiftCards = page.locator('.shift-schedule-card');
  await expect(shiftCards).toHaveCount(5, { timeout: 10000 });

  // Verify the Shift Swap Requests empty state icon is horizontally centered within the card
  const swapCard = page.locator('.shift-swap-card').last();
  await expect(swapCard).toBeVisible();
  const emptyIcon = swapCard.locator('.shift-empty-icon-ring');
  await expect(emptyIcon).toBeVisible();
  const cardBox = await swapCard.boundingBox();
  const iconBox = await emptyIcon.boundingBox();
  expect(cardBox && iconBox).toBeTruthy();
  if (cardBox && iconBox) {
    const cardCenter = cardBox.x + cardBox.width / 2;
    const iconCenter = iconBox.x + iconBox.width / 2;
    expect(Math.abs(cardCenter - iconCenter)).toBeLessThan(8);
  }

  await page.screenshot({
    path: 'C:/Users/ahile/.gemini/antigravity/brain/e633932c-698a-41cd-aa42-77304f1f7385/shift-management-clean.png',
    fullPage: true,
  });
});
