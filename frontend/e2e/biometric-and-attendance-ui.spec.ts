import { expect, test } from '@playwright/test';

const ARTIFACT_DIR =
  'C:/Users/ahile/.gemini/antigravity/brain/8b594c35-310c-40a7-afb9-4b6954a388bf';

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
  isGrandfathered: true,
  enabledModules: [
    'dashboard',
    'employees',
    'attendance',
    'attendance_log',
    'face_attendance',
    'settings',
    'biometric_adms',
  ],
};

const EMPLOYEES = [
  {
    id: '11111111-1111-4111-8111-111111111101',
    employee_id: 'VRM-001',
    employeeId: 'VRM-001',
    first_name: 'Velmurugan',
    last_name: 'M',
    name: 'Velmurugan M',
    department: 'General',
    designation: 'CEO',
    status: 'Active',
    attendance_method: 'Face Scan',
    attendanceMethod: 'Face Scan',
  },
  {
    id: '11111111-1111-4111-8111-111111111102',
    employee_id: 'VRM-002',
    employeeId: 'VRM-002',
    first_name: 'Manoj Raj',
    last_name: 'Selvaraj',
    name: 'Manoj Raj Selvaraj',
    department: 'SALES',
    designation: 'Executive',
    status: 'Active',
    attendance_method: 'Face Attendance',
    attendanceMethod: 'Face Attendance',
  },
  {
    id: '11111111-1111-4111-8111-111111111103',
    employee_id: 'VRM-003',
    employeeId: 'VRM-003',
    first_name: 'Kaleeshwari',
    last_name: 'Perumal',
    name: 'Kaleeshwari Perumal',
    department: 'Production',
    designation: 'Supervisor',
    status: 'Active',
    attendance_method: 'Flexible',
    attendanceMethod: 'Flexible',
  },
  {
    id: '11111111-1111-4111-8111-111111111104',
    employee_id: 'VRM-008',
    employeeId: 'VRM-008',
    first_name: 'JAWAHIRULLA',
    last_name: 'M',
    name: 'JAWAHIRULLA M',
    department: 'SALES',
    designation: 'Field Executive',
    status: 'Active',
    attendance_method: 'Tracking Field',
    attendanceMethod: 'Tracking Field',
  },
  {
    id: '11111111-1111-4111-8111-111111111105',
    employee_id: 'VRM-012',
    employeeId: 'VRM-012',
    first_name: 'Sangeetha',
    last_name: 'S',
    name: 'Sangeetha S',
    department: 'Accounts',
    designation: 'Accountant',
    status: 'Active',
    attendance_method: 'Biometric Fingerprint',
    attendanceMethod: 'Biometric Fingerprint',
  },
];

const ATTENDANCE_RECORDS = [
  {
    id: 'att-1',
    employee_id: '11111111-1111-4111-8111-111111111101',
    employeeId: 'VRM-001',
    employeeName: 'Velmurugan M',
    department: 'General',
    date: '2027-01-02',
    shift_date: '2027-01-02',
    check_in: '2027-01-02T04:00:00.000Z',
    check_out: '2027-01-02T13:00:00.000Z',
    checkIn: '09:30 AM',
    checkOut: '06:30 PM',
    status: 'Present',
    late_status: 'On Time',
    method: 'Face Attendance',
    attendance_method_used: 'Face Attendance',
    attendanceMethod: 'Face Attendance',
    punch_source: 'Mobile',
    punchSource: 'Mobile',
    working_hours: 9,
    workingHours: 9,
    employees: { employee_id: 'VRM-001', first_name: 'Velmurugan', last_name: 'M' },
  },
  {
    id: 'att-2',
    employee_id: '11111111-1111-4111-8111-111111111102',
    employeeId: 'VRM-002',
    employeeName: 'Manoj Raj Selvaraj',
    department: 'SALES',
    date: '2027-01-02',
    shift_date: '2027-01-02',
    check_in: '2027-01-02T03:45:00.000Z',
    check_out: '2027-01-02T12:50:00.000Z',
    checkIn: '09:15 AM',
    checkOut: '06:20 PM',
    status: 'Present',
    late_status: 'On Time',
    method: 'Biometric',
    attendance_method_used: 'Face Attendance',
    attendanceMethod: 'Face Attendance',
    punch_source: 'Biometric',
    punchSource: 'Biometric',
    working_hours: 9.08,
    workingHours: 9.08,
    employees: { employee_id: 'VRM-002', first_name: 'Manoj Raj', last_name: 'Selvaraj' },
  },
  {
    id: 'att-3',
    employee_id: '11111111-1111-4111-8111-111111111103',
    employeeId: 'VRM-003',
    employeeName: 'Kaleeshwari Perumal',
    department: 'Production',
    date: '2027-01-02',
    shift_date: '2027-01-02',
    check_in: '2027-01-02T04:10:00.000Z',
    check_out: '2027-01-02T13:15:00.000Z',
    checkIn: '09:40 AM',
    checkOut: '06:45 PM',
    status: 'Present',
    late_status: 'On Time',
    method: 'Flexible',
    attendance_method_used: 'Flexible',
    attendanceMethod: 'Flexible',
    punch_source: 'Mobile + Biometric',
    punchSource: 'Mobile + Biometric',
    working_hours: 9.08,
    workingHours: 9.08,
    employees: { employee_id: 'VRM-003', first_name: 'Kaleeshwari', last_name: 'Perumal' },
  },
  {
    id: 'att-4',
    employee_id: '11111111-1111-4111-8111-111111111104',
    employeeId: 'VRM-008',
    employeeName: 'JAWAHIRULLA M',
    department: 'SALES',
    date: '2027-01-02',
    shift_date: '2027-01-02',
    check_in: '2027-01-02T03:35:00.000Z',
    check_out: '2027-01-02T12:30:00.000Z',
    checkIn: '09:05 AM',
    checkOut: '06:00 PM',
    status: 'Present',
    late_status: 'On Time',
    method: 'Tracking Field',
    attendance_method_used: 'Tracking Field',
    attendanceMethod: 'Tracking Field',
    working_hours: 8.92,
    workingHours: 8.92,
    employees: { employee_id: 'VRM-008', first_name: 'JAWAHIRULLA', last_name: 'M' },
  },
  {
    id: 'att-5',
    employee_id: '11111111-1111-4111-8111-111111111105',
    employeeId: 'VRM-012',
    employeeName: 'Sangeetha S',
    department: 'Accounts',
    date: '2027-01-02',
    shift_date: '2027-01-02',
    check_in: '2027-01-02T03:30:00.000Z',
    check_out: null,
    checkIn: '09:00 AM',
    checkOut: '',
    status: 'Present',
    late_status: 'On Time',
    method: 'Biometric',
    attendance_method_used: 'Biometric Fingerprint',
    attendanceMethod: 'Biometric Fingerprint',
    punch_source: 'Biometric',
    punchSource: 'Biometric',
    working_hours: 0,
    workingHours: 0,
    employees: { employee_id: 'VRM-012', first_name: 'Sangeetha', last_name: 'S' },
  },
];

async function mockAllApis(page: import('@playwright/test').Page) {
  await page.route('**/rest/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('attendance_records')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(ATTENDANCE_RECORDS),
      });
    }
    if (url.includes('employees')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(EMPLOYEES),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    });
  });

  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();

    if (url.includes('/api/v1/auth/me')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: CEO_USER, user: CEO_USER }),
      });
    }

    if (url.includes('/workspace/entitlements')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            companyId: 'company-a',
            companyName: 'VRM Structures',
            isGrandfathered: true,
            planCode: 'enterprise',
            planName: 'Enterprise',
            accessAllowed: true,
            subscriptionStatus: 'active',
            inGracePeriod: false,
            daysRemaining: null,
            enabledModules: CEO_USER.enabledModules,
          },
        }),
      });
    }

    if (url.includes('/api/v1/data/')) {
      if (url.includes('attendance_records')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(ATTENDANCE_RECORDS),
        });
      }
      if (url.includes('employees')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(EMPLOYEES),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    }

    if (url.includes('/workspace/employees') || /\/api\/v1\/employees(\?|$)/.test(url)) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: EMPLOYEES }),
      });
    }

    if (url.includes('/workspace/settings')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: {} }),
      });
    }

    if (url.includes('/workspace/attendance')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: ATTENDANCE_RECORDS }),
      });
    }

    if (url.includes('/biometric-sync/overview')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            activeKey: null,
            settings: {
              syncStartDate: '2026-12-30',
              doubleTapGapMinutes: 2,
              isEnabled: true,
              lastSyncAt: '2027-01-02T10:28:00.000Z',
              lastSuccessAt: '2027-01-02T10:28:00.000Z',
              lastSourceType: 'adms',
              lastBatchReceived: 12,
              lastBatchInserted: 12,
              lastBatchDuplicates: 0,
              lastBatchUnmatched: 1,
              lastBatchReview: 0,
              lastBatchProtected: 41,
              lastError: null,
              lastErrorAt: null,
            },
            counts: {
              mappedEmployees: 25,
              totalActiveEmployees: 39,
              unmatchedPunches: 26,
              unmatchedCodes: 1,
              pendingReviews: 0,
              skippedProtected: 41,
              skippedBeforeStartDate: 0,
              totalProcessedPunches: 310,
            },
          },
        }),
      });
    }

    if (url.includes('/biometric-sync/adms/devices')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            devices: [
              {
                id: 'dev-1',
                serialNumber: 'UDP3263000256',
                deviceName: 'VRM OFFICE',
                deviceModel: 'eSSL AiFace Uranus',
                isEnabled: true,
                allowedIps: [],
                lastContactAt: '2027-01-02T10:33:00.000Z',
                lastPunchAt: '2027-01-02T10:28:00.000Z',
                lastIp: '49.204.130.12',
                lastStamp: '1234',
                lastError: null,
                lastErrorAt: null,
                clockWarningMessage: null,
                clockWarningAt: null,
                createdAt: '2026-12-30T08:00:00.000Z',
              },
            ],
            parseErrors: [],
            securityAlerts: [],
          },
        }),
      });
    }

    if (url.includes('/biometric-sync/mappings')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            employees: [
              {
                id: 'emp-1',
                employeeCode: 'VRM-001',
                fullName: 'Velmurugan M',
                department: 'General',
                designation: 'CEO',
                attendanceMethod: 'Face Scan',
                biometricCode: null,
                allowedPunchSource: 'BOTH',
                updatedAt: null,
              },
              {
                id: 'emp-2',
                employeeCode: 'VRM-002',
                fullName: 'Manoj Raj Selvaraj',
                department: 'SALES',
                designation: 'Executive',
                attendanceMethod: 'Face Attendance',
                biometricCode: '2',
                allowedPunchSource: 'BOTH',
                updatedAt: '2026-12-31T08:00:00.000Z',
              },
              {
                id: 'emp-3',
                employeeCode: 'VRM-003',
                fullName: 'Kaleeshwari Perumal',
                department: 'Production',
                designation: 'Supervisor',
                attendanceMethod: 'Face Attendance',
                biometricCode: '3',
                allowedPunchSource: 'BOTH',
                updatedAt: '2026-12-31T08:00:00.000Z',
              },
              {
                id: 'emp-4',
                employeeCode: 'VRM-008',
                fullName: 'JAWAHIRULLA M',
                department: 'SALES',
                designation: 'Field Executive',
                attendanceMethod: 'Tracking Field',
                biometricCode: null,
                allowedPunchSource: 'MOBILE_ONLY',
                updatedAt: null,
              },
            ],
            unmatchedCodes: [
              {
                biometricCode: '35',
                punchCount: 26,
                firstPunchAt: '2027-01-01T04:00:00.000Z',
                lastPunchAt: '2027-01-02T10:20:00.000Z',
                deviceId: 'dev-1',
              },
            ],
          },
        }),
      });
    }

    if (url.includes('/settings/biometrics/config')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { status: 'connected' } }),
      });
    }

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });
}

test.describe('Biometric Integration UI & Attendance Log Method Alignment', () => {
  test('renders clean Biometric ADMS modal (no duplicate Refresh, structured cards & mapping filters)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const token = 'vrm_session_' + Buffer.from(JSON.stringify(CEO_USER)).toString('base64');
    await page.addInitScript(
      ({ authToken, user }) => {
        localStorage.setItem('vrm_auth_token', authToken);
        localStorage.setItem('vrm_hrms_token', authToken);
        localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
        sessionStorage.setItem('vrm_active_module', 'settings');
      },
      { authToken: token, user: CEO_USER }
    );
    await mockAllApis(page);

    await page.goto('/');
    await page.getByText('Integrations', { exact: false }).first().click();

    // Open Biometric Attendance Hardware Gateway configure modal (exact card button)
    const bioHeading = page.getByRole('heading', { name: 'Biometric Attendance Hardware Gateway' });
    await expect(bioHeading).toBeVisible({ timeout: 10000 });
    const bioCard = bioHeading.locator('xpath=ancestor::*[.//button[normalize-space()="Configure"]][1]');
    await bioCard.getByRole('button', { name: 'Configure' }).click();

    await expect(page.getByText('Configure Biometric Attendance Hardware Gateway')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Registered ADMS Biometric Devices')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('VRM OFFICE')).toBeVisible();
    await expect(page.getByText('Sync Rules & Safeguards')).toBeVisible();

    // Confirm NO duplicate Refresh buttons inside the modal
    const modal = page.locator('div', { hasText: 'Configure Biometric Attendance Hardware Gateway' }).first();
    await expect(modal.getByRole('button', { name: 'Refresh' })).toHaveCount(1);

    await page.screenshot({ path: `${ARTIFACT_DIR}/biometric_adms_overview_after.png` });

    // Switch to Employee Mapping tab and verify All / Mapped / Unmapped filters
    await page.getByRole('button', { name: /Employee Mapping/i }).click();
    await expect(page.getByText('Unmatched Biometric Codes Waiting for Mapping (1)')).toBeVisible();
    await expect(page.getByRole('button', { name: 'All (4)', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mapped (2)', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Unmapped (2)', exact: true })).toBeVisible();

    await page.screenshot({ path: `${ARTIFACT_DIR}/biometric_adms_mapping_after.png` });

    // Test Unmapped filter hides already-mapped rows
    await page.getByRole('button', { name: 'Unmapped (2)', exact: true }).click();
    await expect(page.getByRole('table').getByText('Velmurugan M')).toBeVisible();
    await expect(page.getByRole('table').getByText('Manoj Raj Selvaraj')).toHaveCount(0);
  });

  test('renders cleanly aligned METHOD column in Attendance Log table', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const token = 'vrm_session_' + Buffer.from(JSON.stringify(CEO_USER)).toString('base64');
    await page.addInitScript(
      ({ authToken, user }) => {
        localStorage.setItem('vrm_auth_token', authToken);
        localStorage.setItem('vrm_hrms_token', authToken);
        localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
        sessionStorage.setItem('vrm_active_module', 'attendance_log');
      },
      { authToken: token, user: CEO_USER }
    );
    await mockAllApis(page);

    await page.goto('/');
    const table = page.locator('table.attendance-log-table');
    await expect(table).toBeVisible({ timeout: 15000 });

    const rows = table.locator('tbody tr[data-testid="attendance-log-record"]');
    expect(await rows.count()).toBeGreaterThanOrEqual(5);

    // Check METHOD header and Method cell left edge align tightly
    const methodTh = table.locator('thead th', { hasText: /^Method$/i });
    const firstMethodTd = rows.first().locator('td').nth(3);
    const thBox = await methodTh.boundingBox();
    const tdBox = await firstMethodTd.boundingBox();
    expect(thBox).not.toBeNull();
    expect(tdBox).not.toBeNull();
    expect(Math.abs((thBox?.x ?? 0) - (tdBox?.x ?? 0))).toBeLessThanOrEqual(1);

    // Confirm Method pills and clean borderless punch source lines are visible
    await expect(table.getByTestId('record-attendance-method').first()).toBeVisible();
    await expect(table.getByTestId('record-punch-source').first()).toBeVisible();

    await table.screenshot({ path: `${ARTIFACT_DIR}/attendance_log_method_after.png` });
  });
});
