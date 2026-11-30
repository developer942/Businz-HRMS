import { expect, test } from '@playwright/test';

const MOCK_CEO_USER = {
  id: '11111111-1111-4111-8111-111111111101',
  name: 'Velmurugan M',
  email: 'ceo@businz.com',
  role: 'Super Admin',
  employeeId: 'VRM-001',
  department: 'Management',
  designation: 'CEO',
  company_id: 'company-a',
  companyId: 'company-a',
};

const MOCK_TEMPLATES = [
  {
    id: 'tmpl-1',
    companyId: 'company-a',
    name: 'monthly_staff_update',
    category: 'UTILITY',
    language: 'en',
    status: 'APPROVED',
    bodyText: 'Hello {{1}}, please review the latest update from {{2}}.',
    bodyExampleValues: ['Ahilesh K', 'Businz'],
  },
];

const MOCK_CONTACTS = [
  {
    id: 'emp-1',
    companyId: 'company-a',
    name: 'Ahilesh K',
    phone: '+919876543201',
    phoneNormalized: '919876543201',
    companyName: 'Businz Technologies',
    designation: 'Junior Developer',
    category: 'Employees',
    sourceType: 'EMPLOYEE_SYNC',
    consentStatus: 'Opted In',
    createdAt: '2026-11-20T09:00:00Z',
    updatedAt: '2026-11-20T09:00:00Z',
  },
  {
    id: 'emp-2',
    companyId: 'company-a',
    name: 'Divya Menon',
    phone: '+919876543202',
    phoneNormalized: '919876543202',
    companyName: 'Businz Technologies',
    designation: 'Operations Lead',
    category: 'Employees',
    sourceType: 'EMPLOYEE_SYNC',
    consentStatus: 'Opted In',
    createdAt: '2026-11-21T09:00:00Z',
    updatedAt: '2026-11-21T09:00:00Z',
  },
  {
    id: 'emp-3',
    companyId: 'company-a',
    name: 'Annamalaiyar AR',
    phone: '+919876543203',
    phoneNormalized: '919876543203',
    companyName: 'Businz Technologies',
    designation: 'Senior Developer',
    category: 'Employees',
    sourceType: 'EMPLOYEE_SYNC',
    consentStatus: 'Opted In',
    createdAt: '2026-11-22T09:00:00Z',
    updatedAt: '2026-11-22T09:00:00Z',
  },
  {
    id: 'emp-4',
    companyId: 'company-a',
    name: 'Karthik Unconsented',
    phone: '+919876543204',
    phoneNormalized: '919876543204',
    companyName: 'Businz Technologies',
    designation: 'Intern',
    category: 'Employees',
    sourceType: 'EMPLOYEE_SYNC',
    consentStatus: 'Unknown',
    createdAt: '2026-11-22T09:00:00Z',
    updatedAt: '2026-11-22T09:00:00Z',
  },
  {
    id: 'cust-1',
    companyId: 'company-a',
    name: 'N. Dharmarajan',
    phone: '+919385810372',
    phoneNormalized: '919385810372',
    companyName: 'SVSAP Green Energy',
    designation: 'Director',
    category: 'Customers',
    sourceType: 'CARD_SCANNER',
    consentStatus: 'Opted In',
    createdAt: '2026-11-30T09:00:00Z',
    updatedAt: '2026-11-30T09:00:00Z',
  },
];

test.describe('WhatsApp CRM New Broadcast Campaign — Audience Segment, Person Picker & Select All', () => {
  test('Desktop (1440x900): Employees Only filter, Deselect All, pick specific persons, Select All, and strictly dispatch to selected recipients', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));
    page.on('dialog', dialog => dialog.accept());

    const createdBroadcasts: any[] = [];
    const sentMessages: any[] = [];

    const token = 'vrm_session_' + Buffer.from(JSON.stringify(MOCK_CEO_USER)).toString('base64');
    await page.addInitScript(({ token, user }: any) => {
      localStorage.setItem('vrm_auth_token', token);
      localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
    }, { token, user: MOCK_CEO_USER });

    await page.route('**/api/v1/**', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      });
    });
    await page.route('**/api/v1/data/**', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.route('**/rest/v1/**', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });

    await page.route('**/api/v1/crm/health**', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { connected: true, verifiedName: 'BUSINZ' } }),
      });
    });

    await page.route('**/api/v1/crm/templates**', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: MOCK_TEMPLATES }),
      });
    });

    await page.route('**/api/v1/crm/contacts**', async route => {
      const reqUrl = new URL(route.request().url());
      const category = reqUrl.searchParams.get('category') || '';
      const filtered = category
        ? MOCK_CONTACTS.filter(c => c.category === category)
        : MOCK_CONTACTS;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: filtered, total: filtered.length }),
      });
    });

    await page.route('**/api/v1/crm/broadcasts**', async route => {
      const method = route.request().method();
      if (method === 'POST') {
        const body = route.request().postDataJSON();
        const record = { id: 'bc-101', ...body, createdAt: new Date().toISOString() };
        createdBroadcasts.push(record);
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: record }),
        });
        return;
      }
      if (method === 'PATCH') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { id: 'bc-101', status: 'completed' } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: createdBroadcasts }),
      });
    });

    await page.route('**/api/v1/crm/messages/template**', async route => {
      const body = route.request().postDataJSON();
      sentMessages.push(body);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { id: `msg-${sentMessages.length}`, status: 'sent' } }),
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    // Navigate to WhatsApp CRM
    const sidebar = page.locator('aside.hrms-sidebar');
    await expect(sidebar).toBeVisible({ timeout: 15000 });
    await sidebar.hover();
    const waNav = sidebar.locator('a, button').filter({ hasText: /WhatsApp CRM/i }).first();
    await expect(waNav).toBeVisible({ timeout: 10000 });
    await waNav.click();
    await page.mouse.move(720, 450);

    // Switch to Broadcasts tab
    const broadcastsTab = page.getByRole('button', { name: /Broadcast/i }).first();
    await expect(broadcastsTab).toBeVisible({ timeout: 10000 });
    await broadcastsTab.click();

    // Open New Broadcast Campaign wizard -> Step 1 -> Step 2 -> Step 3
    await page.getByRole('button', { name: /New Broadcast Campaign/i }).click();
    await expect(page.getByText('Step 1 of 3: Select Approved Template')).toBeVisible();
    await page.getByRole('button', { name: /Next: Variables & Preview/i }).click();
    await expect(page.getByText('Step 2 of 3: Variables & Message Preview')).toBeVisible();
    await page.getByRole('button', { name: /Next: Target Audience/i }).click();

    // Verify Step 3: Default All Contacts -> 4 Opted In selected, 1 Excluded
    await expect(page.getByTestId('broadcast-recipient-picker')).toBeVisible();
    await expect(page.getByTestId('broadcast-selected-count')).toContainText('4');
    await expect(page.getByTestId('broadcast-eligible-count')).toContainText('4');
    await expect(page.getByTestId('broadcast-excluded-count')).toContainText('1');
    await expect(page.getByTestId('broadcast-recipient-row-cust-1')).toBeVisible();

    // Switch to Employees Only -> customer hidden, 3 opted-in employees selected, 1 excluded
    await page.getByTestId('broadcast-audience-select').selectOption('Employees');
    await expect(page.getByTestId('broadcast-selected-count')).toContainText('3');
    await expect(page.getByTestId('broadcast-eligible-count')).toContainText('3');
    await expect(page.getByTestId('broadcast-excluded-count')).toContainText('1');
    await expect(page.getByTestId('broadcast-recipient-row-cust-1')).toHaveCount(0);
    await expect(page.getByTestId('broadcast-recipient-row-emp-1')).toBeVisible();
    await expect(page.getByTestId('broadcast-recipient-row-emp-2')).toBeVisible();
    await expect(page.getByTestId('broadcast-recipient-row-emp-3')).toBeVisible();

    // Click Deselect All -> 0 selected & Send button disabled
    await page.getByTestId('broadcast-deselect-all-btn').click();
    await expect(page.getByTestId('broadcast-selected-count')).toContainText('0');
    await expect(page.getByTestId('broadcast-send-btn')).toBeDisabled();
    await expect(page.getByTestId('broadcast-send-btn')).toContainText('Send Broadcast (0)');

    // Search for "Divya" & select filtered
    await page.getByTestId('broadcast-recipient-search').fill('Divya');
    await expect(page.getByTestId('broadcast-recipient-row-emp-2')).toBeVisible();
    await expect(page.getByTestId('broadcast-recipient-row-emp-1')).toHaveCount(0);
    await page.getByTestId('broadcast-select-all-btn').click();
    await expect(page.getByTestId('broadcast-selected-count')).toContainText('1');

    // Clear search, also check Ahilesh K -> 2 specific employees selected!
    await page.getByTestId('broadcast-recipient-search').fill('');
    await page.getByTestId('broadcast-recipient-row-emp-1').click();
    await expect(page.getByTestId('broadcast-selected-count')).toContainText('2');
    await expect(page.getByTestId('broadcast-send-btn')).toBeEnabled();
    await expect(page.getByTestId('broadcast-send-btn')).toContainText('Send Broadcast (2)');

    // Capture visual verification screenshot of Step 3 modal
    await page.screenshot({
      path: 'e2e/screenshots/broadcast-audience-selector.png',
      fullPage: false,
    });

    // Test Select All button restores all 3 employees, then uncheck emp-3 back to 2 selected
    await page.getByTestId('broadcast-select-all-btn').click();
    await expect(page.getByTestId('broadcast-selected-count')).toContainText('3');
    await page.getByTestId('broadcast-recipient-row-emp-3').click();
    await expect(page.getByTestId('broadcast-selected-count')).toContainText('2');

    // Dispatch Broadcast -> MUST send ONLY to emp-1 and emp-2!
    await page.getByTestId('broadcast-send-btn').click();
    await expect(page.getByTestId('broadcast-recipient-picker')).toHaveCount(0, { timeout: 10000 });

    expect(createdBroadcasts.length).toBe(1);
    expect(createdBroadcasts[0].totalRecipients).toBe(2);
    expect(createdBroadcasts[0].audienceFilter.category).toBe('Employees');
    expect(createdBroadcasts[0].audienceFilter.selectionMode).toBe('selected');
    expect(createdBroadcasts[0].audienceFilter.contactIds.sort()).toEqual(['emp-1', 'emp-2']);

    expect(sentMessages.length).toBe(2);
    expect(sentMessages.map(m => m.contactId).sort()).toEqual(['emp-1', 'emp-2']);
    expect(pageErrors).toEqual([]);
  });
});
