import { expect, test } from '@playwright/test';

const MOCK_ADMIN_USER = {
  id: '11111111-1111-4111-8111-111111111101',
  name: 'HR Admin',
  email: 'hr@businz.com',
  role: 'Super Admin',
  employeeId: 'EMP-000',
  department: 'Management',
  designation: 'CEO',
  companyId: 'company-a',
};

function buildMockEmployees() {
  const list = [
    {
      id: '22222222-2222-4222-8222-222222222201',
      employeeId: 'EMP-101',
      firstName: 'Arun',
      lastName: 'Kumar',
      email: 'arun.kumar@businz.com',
      phone: '9876543210',
      dob: '1994-06-15',
      gender: 'Male',
      department: 'Engineering',
      designation: 'Software Engineer',
      joiningDate: '2024-04-01',
      employmentType: 'Permanent',
      workLocation: 'Chennai HQ',
      status: 'Active',
      accountStatus: 'ACTIVE',
      basicSalary: 24000,
      workShift: 'General Shift',
      attendanceMethod: 'Face Scan',
      gpsAllowed: true,
      rowVersion: 1,
      currentAddress: { line1: '12 Anna Nagar', city: 'Chennai', state: 'Tamil Nadu', country: 'India', pincode: '600040' },
      bankDetails: { bankName: 'HDFC Bank', accountNumber: '112233445566', ifscCode: 'HDFC0001234', branch: 'Anna Nagar' },
      salaryDetails: { monthlyCtc: 60000, basicSalary: 24000, hra: 12000, da: 6000, conveyance: 2000, withPf: true, panNumber: 'ABCDE1234F', uanNumber: '100200300401' },
      educationalDetails: { highestQualification: 'B.E / B.Tech', degreeName: 'B.E CSE', specialization: 'Computer Science', university: 'Anna University', yearOfPassing: '2016', gradePercentage: '84' },
    },
    {
      id: '22222222-2222-4222-8222-222222222202',
      employeeId: 'EMP-102',
      firstName: 'Divya',
      lastName: 'Menon',
      email: 'divya.menon@businz.com',
      phone: '9123456789',
      dob: '1993-02-20',
      gender: 'Female',
      department: 'Operations',
      designation: 'Operations Lead',
      joiningDate: '2023-08-10',
      employmentType: 'Full-Time',
      workLocation: 'Chennai HQ',
      status: 'On Leave',
      accountStatus: 'ACTIVE',
      basicSalary: 30000,
      workShift: 'General Shift',
      attendanceMethod: 'Face Scan',
      gpsAllowed: true,
      rowVersion: 1,
    },
    {
      id: '22222222-2222-4222-8222-222222222203',
      employeeId: 'EMP-103',
      firstName: 'Suresh',
      lastName: 'Former',
      email: 'suresh.former@businz.com',
      phone: '9000011111',
      dob: '1991-01-12',
      gender: 'Male',
      department: 'Sales',
      designation: 'Sales Executive',
      joiningDate: '2022-01-10',
      employmentType: 'Full-Time',
      workLocation: 'Coimbatore Branch',
      status: 'Inactive',
      accountStatus: 'DEACTIVATED',
      basicSalary: 18000,
      workShift: 'General Shift',
      attendanceMethod: 'Face Scan',
      gpsAllowed: true,
      rowVersion: 2,
    },
  ];

  // Add 9 more employees (total = 12) to verify [5, 10] pagination cleanly
  for (let i = 4; i <= 12; i++) {
    const code = `EMP-${String(100 + i).padStart(3, '0')}`;
    list.push({
      id: `22222222-2222-4222-8222-2222222222${String(i).padStart(2, '0')}`,
      employeeId: code,
      firstName: `Staff${i}`,
      lastName: 'Member',
      email: `staff${i}@businz.com`,
      phone: `98000000${String(i).padStart(2, '0')}`,
      dob: '1995-05-05',
      gender: i % 2 === 0 ? 'Female' : 'Male',
      department: i % 2 === 0 ? 'Engineering' : 'Operations',
      designation: 'Associate',
      joiningDate: '2025-01-15',
      employmentType: 'Full-Time',
      workLocation: 'Chennai HQ',
      status: 'Active',
      accountStatus: 'ACTIVE',
      basicSalary: 20000,
      workShift: 'General Shift',
      attendanceMethod: 'Face Scan',
      gpsAllowed: true,
      rowVersion: 1,
    });
  }
  return list;
}

test.describe('Test O — BUSINZ HRMS Employee Directory End-to-End Integrity (Desktop & Mobile)', () => {
  test('Desktop (1440x900): pagination, filters, decoupled password security, profile save, audit history, and soft-deactivation', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    let mockEmployees = buildMockEmployees();
    const capturedSyncPayloads: any[] = [];
    let failNextEmployeeFetch = false;

    const token = 'vrm_session_' + Buffer.from(JSON.stringify(MOCK_ADMIN_USER)).toString('base64');
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem('vrm_auth_token', token);
      localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
    }, { token, user: MOCK_ADMIN_USER });

    // Catch-all stub for unrelated background API calls so Vite proxy stays clean
    await page.route('**/api/v1/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      });
    });

    await page.route('**/api/v1/data/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    });

    await page.route('**/rest/v1/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    });

    // Route backend employee endpoints deterministically (registered last = highest priority in Playwright)
    await page.route('**/api/v1/employees**', async (route) => {
      const url = route.request().url();
      const method = route.request().method();

      if (url.includes('/audit-history') && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: [
              {
                id: 'aud-2',
                action: 'UPDATE',
                performedBy: 'hr@businz.com',
                changedFields: ['designation', 'phone'],
                operationResult: 'SUCCESS',
                timestamp: '2026-11-30T09:15:00.000Z',
                source: 'PROFILE',
              },
              {
                id: 'aud-1',
                action: 'CREATE',
                performedBy: 'hr@businz.com',
                changedFields: ['firstName', 'email', 'department'],
                operationResult: 'SUCCESS',
                timestamp: '2026-11-01T08:00:00.000Z',
                source: 'PROFILE',
              },
            ],
          }),
        });
        return;
      }

      if (url.includes('/profile-sync') && method === 'PUT') {
        const body = route.request().postDataJSON();
        capturedSyncPayloads.push(body);
        const idx = mockEmployees.findIndex(e => url.includes(e.id) || url.includes(e.employeeId));
        if (idx >= 0) {
          mockEmployees[idx] = {
            ...mockEmployees[idx],
            ...(body.designation ? { designation: body.designation } : {}),
            ...(body.phone ? { phone: body.phone } : {}),
            rowVersion: (mockEmployees[idx].rowVersion || 1) + 1,
          };
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ success: true, data: mockEmployees[idx] }),
          });
          return;
        }
      }

      if (method === 'GET' && !url.includes('/audit-history') && !url.includes('/integrity/')) {
        if (failNextEmployeeFetch) {
          failNextEmployeeFetch = false;
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ success: false, message: 'PostgreSQL pool temporarily unavailable' }),
          });
          return;
        }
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

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Open Employee Directory from sidebar
    const sidebar = page.locator('aside.hrms-sidebar');
    await expect(sidebar).toBeVisible({ timeout: 15000 });
    await sidebar.hover();
    const navItem = sidebar.locator('a').filter({ hasText: /Employee Directory/i }).first();
    await expect(navItem).toBeVisible({ timeout: 10000 });
    await navItem.click();

    const table = page.locator('table.hrms-table');

    // 1. Verify all 12 employees loaded & standardized [5, 10] pagination footer renders
    await expect(table.getByText('Arun Kumar')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/Showing\s+1\s+to\s+10\s+of\s+12\s+entries/i)).toBeVisible();
    const pageSizeSelect = page.locator('#standard-page-size-select');
    await expect(pageSizeSelect).toBeVisible();
    const sizeOptions = await pageSizeSelect.locator('option').allTextContents();
    expect(sizeOptions).toEqual(['5', '10']);

    // Switch to page 2 -> see remaining 2 entries
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(page.getByText(/Showing\s+11\s+to\s+12\s+of\s+12\s+entries/i)).toBeVisible();
    await page.getByRole('button', { name: 'First page' }).click();

    // 2. Verify Status filters include On Leave and Inactive (no disappearing employees!)
    const desktopFilters = page.locator('.employee-desktop-filters-card');
    const statusSelect = desktopFilters.locator('select').nth(3);
    await statusSelect.selectOption('Inactive');
    await expect(table.getByText('Suresh Former')).toBeVisible();
    await statusSelect.selectOption('On Leave');
    await expect(table.getByText('Divya Menon')).toBeVisible();
    await statusSelect.selectOption('All');

    // 3. Full-name search works cleanly
    const searchInput = page.locator('#employee-search-input');
    await searchInput.fill('Arun Kumar');
    await expect(table.getByText('Arun Kumar')).toBeVisible();
    await expect(table.getByText('Divya Menon')).toHaveCount(0);
    await searchInput.fill('');

    // 4. Open Arun Kumar's profile -> verify ZERO plaintext password exposure, Show/Hide/Copy password removed, Reset Password present
    const arunRow = table.locator('tbody tr', { hasText: 'Arun Kumar' }).first();
    await arunRow.getByRole('button', { name: 'View Profile' }).click();
    await expect(page.getByText('Encrypted (bcrypt) — Protected')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#btn-reset-portal-password')).toBeVisible();
    await expect(page.getByTitle('Copy Password')).toHaveCount(0);
    await expect(page.getByTitle('View password')).toHaveCount(0);
    await expect(page.locator('input[type="password"]')).toHaveCount(0);

    // 5. Open Section 10 Admin-Only Change History & Audit Log
    await page.locator('#btn-toggle-audit-history').click();
    await expect(page.locator('[data-testid="employee-audit-history-section"]')).toContainText('hr@businz.com');
    await expect(page.locator('[data-testid="employee-audit-history-section"]')).toContainText('CREATE');
    await expect(page.locator('[data-testid="employee-audit-history-section"]')).toContainText('UPDATE');

    // 6. Edit Arun Kumar's profile -> verify NO password/portalPassword sent in payload and NO input[type="password"] appears in edit mode
    await page.getByRole('button', { name: /Edit Profile/i }).click();
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
    await page.getByRole('button', { name: /Save Changes/i }).first().click();
    await expect(page.getByText(/Employee profile updated successfully/i)).toBeVisible({ timeout: 10000 });
    expect(capturedSyncPayloads.length).toBeGreaterThanOrEqual(1);
    expect(capturedSyncPayloads[0].password).toBeUndefined();
    expect(capturedSyncPayloads[0].portalPassword).toBeUndefined();

    // Close Arun Kumar's profile & verify Divya Menon is isolated
    await page.locator('.employee-profile-overlay button').filter({ has: page.locator('svg.lucide-x') }).first().click();
    const divyaRow = table.locator('tbody tr', { hasText: 'Divya Menon' }).first();
    await divyaRow.getByRole('button', { name: 'View Profile' }).click();
    await expect(page.locator('.employee-profile-banner')).toContainText('Divya Menon');
    await expect(page.locator('.employee-profile-banner')).not.toContainText('Arun Kumar');
    await page.locator('.employee-profile-overlay button').filter({ has: page.locator('svg.lucide-x') }).first().click();

    // 7. Verify Deactivate modal describes Safe Soft-Deactivation (never permanent physical deletion)
    await arunRow.getByRole('button', { name: 'Deactivate Employee' }).click();
    await expect(page.getByText(/Safe Soft-Deactivation/i)).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();

    expect(pageErrors, `Desktop page runtime errors:\n${pageErrors.join('\n')}`).toEqual([]);
  });

  test('Mobile (390x844): responsive Employee Directory cards, filter drawer statuses, zero horizontal overflow', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    const mockEmployees = buildMockEmployees();
    const token = 'vrm_session_' + Buffer.from(JSON.stringify(MOCK_ADMIN_USER)).toString('base64');
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem('vrm_auth_token', token);
      localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
    }, { token, user: MOCK_ADMIN_USER });

    await page.route('**/api/v1/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
    });
    await page.route('**/api/v1/data/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.route('**/rest/v1/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.route('**/api/v1/employees**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: mockEmployees }),
      });
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    // Navigate via mobile bottom/drawer navigation or direct menu trigger
    const menuBtn = page.locator('button[aria-label*="menu" i], button.mobile-menu-btn, .mobile-header-menu-btn').first();
    if (await menuBtn.isVisible({ timeout: 4000 }).catch(() => false)) {
      await menuBtn.click();
    }
    const navLink = page.locator('a, button').filter({ hasText: /Employee Directory|Employees/i }).first();
    if (await navLink.isVisible({ timeout: 5000 }).catch(() => false)) {
      await navLink.click();
    }

    // Verify mobile cards render cleanly & mobile filter drawer supports Active, On Leave, and Inactive statuses
    const mobileCards = page.locator('.employee-mobile-card');
    await expect(mobileCards.first()).toBeVisible({ timeout: 10000 });
    await page.locator('.employee-mobile-filter-btn').click();
    const drawer = page.locator('.employee-mobile-filters-drawer');
    await expect(drawer).toBeVisible();
    const mobileStatusOptions = await drawer.locator('select').nth(3).locator('option').allTextContents();
    expect(mobileStatusOptions).toEqual(['All Statuses', 'Active', 'On Leave', 'Inactive']);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(2);
    expect(pageErrors, `Mobile page runtime errors:\n${pageErrors.join('\n')}`).toEqual([]);
  });
});
