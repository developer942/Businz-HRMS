import { expect, test, type Page } from '@playwright/test';

const ARTIFACT_DIR =
  'C:/Users/ahile/.gemini/antigravity/brain/e633932c-698a-41cd-aa42-77304f1f7385/scratch';

const HR_USER = {
  id: 'emp-uuid-hr',
  name: 'Pavithra R',
  email: 'hr@businz.com',
  role: 'HR Manager',
  employeeId: 'VRM-028',
  department: 'HR',
  designation: 'HR Manager',
  company_id: 'company-a',
  companyId: 'company-a',
};

const MOCK_SHIFTS = [
  {
    id: 'shift-10am',
    shift_name: 'General Shift (10:00 AM - 07:00 PM)',
    start_time: '10:00:00',
    end_time: '19:00:00',
    break_duration_mins: 60,
    working_hours: 9,
    grace_period_mins: 40,
    color: '#0E7490',
    assignments: [],
  },
];

const MOCK_LEAVE_POLICIES = [
  {
    id: 'pol-standard',
    policyName: 'Standard Staff Leave Policy',
    status: 'Active',
    applicableEmployees: 'ALL',
    applicableDepartments: 'ALL',
    applicableDesignations: 'ALL',
    applicableEmploymentType: 'ALL',
    applicableGender: 'ALL',
    allowCarryForward: false,
    maxCarryForwardDays: 0,
    allowEncashment: false,
    maxEncashableDays: 0,
    minBalanceForEncashment: 0,
    leaveTypes: [
      { id: 'lt-el', name: 'Earned Leave (EL)', quotaPerYear: 1, isPaid: true },
      { id: 'lt-sl', name: 'Sick Leave (SL)', quotaPerYear: 1, isPaid: true },
      { id: 'lt-ul', name: 'Unpaid Leave (LWP)', quotaPerYear: 12, isPaid: false },
    ],
  },
];

const MOCK_EMPLOYEES = [
  {
    id: 'emp-uuid-041',
    employee_id: 'VRM-041',
    employeeId: 'VRM-041',
    first_name: 'Keerthana',
    last_name: 'K',
    firstName: 'Keerthana',
    lastName: 'K',
    email: 'keerthana@businz.com',
    department: 'Operations',
    designation: 'Coordinator',
    role: 'Employee',
    status: 'Active',
    joining_date: '2026-01-10',
    joiningDate: '2026-01-10',
    work_shift: 'General Shift (10:00 AM - 07:00 PM)',
    workShift: 'General Shift (10:00 AM - 07:00 PM)',
    company_id: 'company-a',
  },
  {
    id: 'emp-uuid-047',
    employee_id: 'VRM-047',
    employeeId: 'VRM-047',
    first_name: 'Sherlin',
    last_name: 'R',
    firstName: 'Sherlin',
    lastName: 'R',
    email: 'sherlin@businz.com',
    department: 'Sales',
    designation: 'Executive',
    role: 'Employee',
    status: 'Active',
    // Month-end joiner (Nov 30, 2026)
    joining_date: '2026-11-30',
    joiningDate: '2026-11-30',
    work_shift: 'General Shift (10:00 AM - 07:00 PM)',
    workShift: 'General Shift (10:00 AM - 07:00 PM)',
    company_id: 'company-a',
  },
];

const MOCK_ATTENDANCE_INITIAL = [
  // VRM-041 present on Nov 20 with both punches (we'll mark Missed Out / Missed In here)
  {
    id: '11111111-1111-1111-1111-111111111141',
    employee_id: 'emp-uuid-041',
    date: '2026-11-20',
    shift_date: '2026-11-20',
    check_in: '2026-11-20T05:51:00.000Z', // 11:21 AM IST
    check_out: '2026-11-20T13:30:00.000Z', // 07:00 PM IST
    working_hours: 7.65,
    status: 'Present',
    late_status: 'Late',
    method: 'Face Scan',
    employees: { employee_id: 'VRM-041', first_name: 'Keerthana', last_name: 'K' },
  },
  // VRM-047 present on her joining day Nov 30
  {
    id: '11111111-1111-1111-1111-111111111147',
    employee_id: 'emp-uuid-047',
    date: '2026-11-30',
    shift_date: '2026-11-30',
    check_in: '2026-11-30T04:30:00.000Z', // 10:00 AM IST
    check_out: '2026-11-30T13:30:00.000Z', // 07:00 PM IST
    working_hours: 9,
    status: 'Present',
    late_status: 'On Time',
    method: 'Face Scan',
    employees: { employee_id: 'VRM-047', first_name: 'Sherlin', last_name: 'R' },
  },
];

async function setupMusterRollMocks(page: Page) {
  const token = 'vrm_session_' + Buffer.from(JSON.stringify(HR_USER)).toString('base64');
  const correctionPayloads: any[] = [];
  const insertedLeaves: any[] = [];
  const attendanceStore = [...MOCK_ATTENDANCE_INITIAL];

  await page.addInitScript(({ token, user }: any) => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('vrm_auth_token', token);
    localStorage.setItem('vrm_hrms_token', token);
    localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
    sessionStorage.setItem('vrm_active_module', 'reports');
  }, { token, user: HR_USER });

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
      body: JSON.stringify({ success: true, data: HR_USER }),
    });
  });

  await page.route('**/api/v1/employees**', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: MOCK_EMPLOYEES }),
    });
  });

  await page.route('**/api/v1/attendance/correct**', async route => {
    const body = route.request().postDataJSON();
    correctionPayloads.push(body);
    const recId = `aaaaaaaa-aaaa-aaaa-aaaa-${String(correctionPayloads.length).padStart(12, '0')}`;
    const dbStatus =
      body.status === 'Missed Punch-In' || body.status === 'Missed Punch-Out' || body.status === 'Missing Punch' || body.status === 'MU'
        ? 'Missing Punch'
        : body.status === 'Paid Leave'
          ? 'On Leave'
          : body.status === 'Unpaid Leave'
            ? 'Absent'
            : body.status;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          record: {
            id: recId,
            employee_id: body.employeeId,
            date: body.date,
            status: dbStatus,
            check_in: body.checkIn || null,
            check_out: body.checkOut || null,
            working_hours: body.workingHours ?? 0,
          },
          audit: { reason: body.reason },
        },
      }),
    });
  });

  await page.route('**/rest/v1/**', async route => {
    const url = route.request().url();
    const method = route.request().method();

    if (url.includes('/employees')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_EMPLOYEES) });
      return;
    }
    if (url.includes('/shifts')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_SHIFTS) });
      return;
    }
    if (url.includes('/attendance_records')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(attendanceStore) });
      return;
    }
    if (url.includes('/leave_requests')) {
      if (method === 'POST') {
        const body = route.request().postDataJSON();
        const saved = { ...body, id: `bbbbbbbb-bbbb-bbbb-bbbb-${String(insertedLeaves.length + 1).padStart(12, '0')}` };
        insertedLeaves.push(saved);
        await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([saved]) });
        return;
      }
      if (method === 'PATCH' || method === 'DELETE') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(insertedLeaves) });
      return;
    }
    if (url.includes('/company_settings')) {
      if (method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            { setting_key: 'master_leave_policies_data', setting_val: MOCK_LEAVE_POLICIES },
            { setting_key: 'holiday_policies_data', setting_val: [{ id: 'hol-1', date: '2026-11-10', name: 'Festival Holiday' }] },
          ]),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  return { correctionPayloads, insertedLeaves };
}

async function openMusterRoll(page: Page) {
  await page.clock.install({ time: new Date('2026-11-30T11:30:00+05:30') });
  await page.goto('/', { waitUntil: 'domcontentloaded' });

  // Muster Roll is active by default inside AttendanceReportsView — wait for VRM-041 matrix cell
  await expect(page.getByTestId('muster-cell-VRM-041-2026-11-20')).toBeVisible({ timeout: 25000 });
}

test.describe('Muster Roll 4 Fixes — E2E Verification', () => {
  test('All 4 requirements: Missed In/Out, Paid Leave Balance Deduction, Pre-joining Month-End Joiner & Holiday->Absent Override', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { correctionPayloads } = await setupMusterRollMocks(page);
    await openMusterRoll(page);

    // =========================================================================
    // CASE 1: Missed Out & Missed In checkboxes inside Muster Roll Edit Modal
    // =========================================================================
    const cellNov20 = page.getByTestId('muster-cell-VRM-041-2026-11-20');
    await expect(cellNov20).toHaveText('P');
    await cellNov20.click();

    const modal = page.getByTestId('muster-roll-cell-modal');
    await expect(modal).toBeVisible();
    await expect(modal.getByTestId('muster-roll-punch-timings')).toBeVisible();
    await expect(modal.getByText(/Shift: 10:00 AM – 07:00 PM · Grace: 40 min/)).toBeVisible();

    // Check Missed Out -> Check-Out becomes "Missed / None" and status becomes MU
    const missedOutCb = modal.getByTestId('muster-roll-missed-out-checkbox');
    const missedInCb = modal.getByTestId('muster-roll-missed-in-checkbox');
    await missedOutCb.check();
    await expect(modal.getByTestId('muster-roll-checkout-input')).toHaveValue('Missed / None');
    await expect(modal.getByTestId('muster-roll-status-select')).toHaveValue('MU');

    await page.screenshot({ path: `${ARTIFACT_DIR}/e2e-muster-1-missed-out-modal.png` });

    await modal.getByTestId('muster-roll-save-btn').click();
    await expect(modal).toBeHidden();
    await expect(cellNov20).toHaveText('MU');

    // Verify backend payload saved Missed Punch-Out (checkIn present, checkOut null)
    const missedOutPayload = correctionPayloads[correctionPayloads.length - 1];
    expect(missedOutPayload.status).toBe('Missed Punch-Out');
    expect(missedOutPayload.checkIn).toBe('11:21 AM');
    expect(missedOutPayload.checkOut).toBeNull();

    // Now re-open Nov 20, uncheck Missed Out, check Missed In -> verify Missed In persists cleanly!
    await cellNov20.click();
    await expect(modal).toBeVisible();
    await expect(missedOutCb).toBeChecked();
    await expect(missedInCb).not.toBeChecked();

    await missedOutCb.uncheck();
    await missedInCb.check();
    await expect(modal.getByTestId('muster-roll-checkin-input')).toHaveValue('Missed / None');
    await expect(modal.getByTestId('muster-roll-checkout-input')).toHaveValue('07:00 PM');
    await modal.getByTestId('muster-roll-save-btn').click();
    await expect(modal).toBeHidden();
    await expect(cellNov20).toHaveText('MU');

    const missedInPayload = correctionPayloads[correctionPayloads.length - 1];
    expect(missedInPayload.status).toBe('Missed Punch-In');
    expect(missedInPayload.checkIn).toBeNull();
    expect(missedInPayload.checkOut).toBe('07:00 PM');

    // =========================================================================
    // CASE 2: Change LOP (A) -> Paid Leave (Earned Leave), deducting EL 1->0 while SL stays 1
    // =========================================================================
    const cellNov18 = page.getByTestId('muster-cell-VRM-041-2026-11-18');
    await expect(cellNov18).toHaveText('A');
    const plCountBefore = Number(await page.getByTestId('muster-summary-VRM-041-pl').textContent());
    const aCountBefore = Number(await page.getByTestId('muster-summary-VRM-041-a').textContent());

    await cellNov18.click();
    await expect(modal).toBeVisible();
    await modal.getByTestId('muster-roll-status-select').selectOption('PL');
    await expect(modal.getByTestId('muster-roll-paid-leave-panel')).toBeVisible();

    // Verify both Earned Leave (1 left) and Sick Leave (1 left) are displayed
    await expect(modal.getByTestId('paid-leave-balance-el')).toHaveText('1 left');
    await expect(modal.getByTestId('paid-leave-balance-sl')).toHaveText('1 left');
    await modal.getByTestId('paid-leave-option-el').click();
    await expect(modal.getByText(/After save: 1 → 0 remaining/)).toBeVisible();

    await page.screenshot({ path: `${ARTIFACT_DIR}/e2e-muster-2-paid-leave-modal.png` });

    await modal.getByTestId('muster-roll-save-btn').click();
    await expect(modal).toBeHidden();

    // Verify grid cell updated to PL and summary counters updated
    await expect(cellNov18).toHaveText('PL');
    expect(Number(await page.getByTestId('muster-summary-VRM-041-pl').textContent())).toBe(plCountBefore + 1);
    expect(Number(await page.getByTestId('muster-summary-VRM-041-a').textContent())).toBe(aCountBefore - 1);

    // Open another LOP cell (Nov 19) -> verify Earned Leave is now 0 left and Sick Leave is STILL 1 left!
    const cellNov19 = page.getByTestId('muster-cell-VRM-041-2026-11-19');
    await cellNov19.click();
    await modal.getByTestId('muster-roll-status-select').selectOption('PL');
    await expect(modal.getByTestId('paid-leave-balance-el')).toHaveText('0 left');
    await expect(modal.getByTestId('paid-leave-balance-sl')).toHaveText('1 left');

    // Trying to pick Earned Leave (0 balance) and save must block with insufficient balance error
    await modal.getByTestId('paid-leave-option-el').click();
    await modal.getByTestId('muster-roll-save-btn').click();
    await expect(modal.getByTestId('muster-roll-validation-error')).toContainText(/Insufficient Earned Leave/i);
    await modal.getByRole('button', { name: 'Cancel' }).click();
    await expect(modal).toBeHidden();

    // =========================================================================
    // CASE 3: Mid/Month-End Joiner (VRM-047, joined 30/11/2026) — NO empty '-' cells:
    // Holidays/Sundays auto-fill as 'H', working days auto-fill as 'A', and HR can manually edit to 'P'
    // =========================================================================
    const preJoinWeekday = page.getByTestId('muster-cell-VRM-047-2026-11-25');
    const preJoinSunday = page.getByTestId('muster-cell-VRM-047-2026-11-22');
    const preJoinHoliday = page.getByTestId('muster-cell-VRM-047-2026-11-10');
    const joinDay = page.getByTestId('muster-cell-VRM-047-2026-11-30');

    // Before joining date: Holidays/Sundays show 'H', unmarked working days show 'A' (NO empty '-'!)
    await expect(preJoinWeekday).toHaveText('A');
    await expect(preJoinSunday).toHaveText('H');
    await expect(preJoinHoliday).toHaveText('H');
    await expect(joinDay).toHaveText('P');
    await expect(page.getByTestId('muster-summary-VRM-047-h')).toHaveText('6');
    await expect(page.getByTestId('muster-summary-VRM-047-a')).toHaveText('23');
    await expect(page.getByTestId('muster-summary-VRM-047-p')).toHaveText('1');

    // Click pre-joining working day Nov 25 (currently 'A') -> manually change to 'P - Present'
    await preJoinWeekday.click();
    await expect(modal).toBeVisible();
    await expect(modal.getByTestId('muster-roll-prejoining-banner')).toContainText('30/11/2026');
    await expect(modal.getByTestId('muster-roll-status-select')).toHaveValue('A');
    await modal.getByTestId('muster-roll-status-select').selectOption('P');
    await modal.getByTestId('muster-roll-save-btn').click();
    await expect(modal).toBeHidden();

    // Verify pre-joining cell changed from 'A' to 'P' cleanly!
    await expect(preJoinWeekday).toHaveText('P');
    await expect(page.getByTestId('muster-summary-VRM-047-p')).toHaveText('2');
    await expect(page.getByTestId('muster-summary-VRM-047-a')).toHaveText('22');

    // =========================================================================
    // CASE 4: Manual Holiday (H) -> Absent (A) Override Stays Absent (A)
    // =========================================================================
    const holidayCell = page.getByTestId('muster-cell-VRM-041-2026-11-15'); // Sunday (H)
    const publicHolCell = page.getByTestId('muster-cell-VRM-041-2026-11-10'); // Company Holiday (H)
    await expect(holidayCell).toHaveText('H');
    await expect(publicHolCell).toHaveText('H');
    const hBefore = Number(await page.getByTestId('muster-summary-VRM-041-h').textContent());
    const aBeforeHol = Number(await page.getByTestId('muster-summary-VRM-041-a').textContent());

    await publicHolCell.click();
    await expect(modal).toBeVisible();
    await modal.getByTestId('muster-roll-status-select').selectOption('A');
    await modal.getByTestId('muster-roll-save-btn').click();
    await expect(modal).toBeHidden();

    // Public holiday cell MUST now stay 'A' (Absent / LOP), H decremented by 1, A/LOP incremented by 1
    await expect(publicHolCell).toHaveText('A');
    expect(Number(await page.getByTestId('muster-summary-VRM-041-h').textContent())).toBe(hBefore - 1);
    expect(Number(await page.getByTestId('muster-summary-VRM-041-a').textContent())).toBe(aBeforeHol + 1);

    await page.screenshot({ path: `${ARTIFACT_DIR}/e2e-muster-3-grid-verified.png` });
  });
});
