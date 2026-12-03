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

const TINY_CARD_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function buildContacts() {
  return [
    {
      id: 'cust-017',
      companyId: 'company-a',
      customerId: 'CUST-2026-0017',
      customerName: 'Suresh',
      companyName: 'SUNLIGHT BATTERY SERVICE',
      designation: 'Proprietor',
      contactNumber: '+917299966499',
      email: '',
      address: 'Chennai',
      visitingCardUrl: TINY_CARD_PNG,
      collectedByName: 'Dhanasekar J',
      collectedDate: '2026-12-02',
      consentStatus: 'Unknown',
    },
    {
      id: 'cust-016',
      companyId: 'company-a',
      customerId: 'CUST-2026-0016',
      customerName: 'Abdul kareem',
      companyName: 'GLOBAL VISION SOLAR',
      designation: 'Sales and Marketing Manager',
      contactNumber: '+918189999997',
      email: 'info@globalvisionsolar.com',
      address: 'Chennai',
      visitingCardUrl: TINY_CARD_PNG,
      collectedByName: 'Dhanasekar J',
      collectedDate: '2026-12-02',
      consentStatus: 'Unknown',
    },
    {
      id: 'cust-015',
      companyId: 'company-a',
      customerId: 'CUST-2026-0015',
      customerName: 'MURALI',
      companyName: 'POLARIS power solutions',
      designation: 'Product Manager',
      contactNumber: '+919884098801',
      email: 'murali.3g@gmail.com',
      address: 'Chennai',
      visitingCardUrl: TINY_CARD_PNG,
      collectedByName: 'Chagam Prashanth Reddy',
      collectedDate: '2026-12-01',
      consentStatus: 'Unknown',
    },
    {
      id: 'cust-010',
      companyId: 'company-a',
      customerId: 'CUST-2026-0010',
      customerName: 'S. Sundar',
      companyName: 'Magic Power Systems',
      designation: 'Director',
      contactNumber: '+918148690926',
      email: '',
      address: 'Coimbatore',
      visitingCardUrl: TINY_CARD_PNG,
      collectedByName: 'Chagam Prashanth Reddy',
      collectedDate: '2026-12-01',
      consentStatus: 'Unknown',
    },
  ];
}

test.describe('Contact Card Scanner — Single & Bulk Delete', () => {
  test('deletes a single row via row Delete button and multiple rows via Floating Action Bar Delete', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    let contacts = buildContacts();
    const deleteCalls: string[] = [];
    const bulkDeletePayloads: string[][] = [];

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
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    });

    await page.route('**/rest/v1/**', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    });

    await page.route('**/api/v1/whatsapp/config**', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { isConfigured: true, phoneNumberId: '123456', wabaId: '987654' },
        }),
      });
    });

    await page.route('**/api/v1/customers**', async route => {
      const method = route.request().method();
      const url = new URL(route.request().url());

      if (method === 'POST' && url.pathname.endsWith('/customers/bulk-delete')) {
        const payload = route.request().postDataJSON() as { ids: string[] };
        const ids = payload?.ids || [];
        bulkDeletePayloads.push(ids);
        const idSet = new Set(ids);
        const before = contacts.length;
        contacts = contacts.filter(c => !idSet.has(c.id) && !idSet.has(c.customerId));
        const deletedCount = before - contacts.length;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { deletedCount, deletedIds: ids },
            message: `${deletedCount} contacts deleted successfully`,
          }),
        });
        return;
      }

      if (method === 'DELETE') {
        const targetId = decodeURIComponent(url.pathname.split('/').pop() || '');
        deleteCalls.push(targetId);
        const match = contacts.find(c => c.id === targetId || c.customerId === targetId);
        contacts = contacts.filter(c => c.id !== targetId && c.customerId !== targetId);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { deleted: true, id: match?.id || targetId, customerId: match?.customerId },
            message: 'Contact deleted successfully',
          }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            customers: contacts,
            total: contacts.length,
            page: 1,
            pageSize: 10,
            totalPages: 1,
          },
        }),
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    const sidebar = page.locator('aside.hrms-sidebar');
    await expect(sidebar).toBeVisible({ timeout: 15000 });
    await sidebar.hover();
    const navBtn = sidebar.locator('a, button').filter({ hasText: /Contact Card Scanner/i }).first();
    await expect(navBtn).toBeVisible({ timeout: 10000 });
    await navBtn.click();
    await page.mouse.move(720, 450);

    await expect(page.getByRole('heading', { name: 'Contact Card Scanner' })).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('contact-records-table')).toBeVisible();

    // Confirm all 4 rows rendered and Delete buttons are visible
    await expect(page.getByTestId('contact-row-CUST-2026-0017')).toBeVisible();
    await expect(page.getByText('4 Contacts')).toBeVisible();
    const firstDeleteBtn = page.getByTestId('contact-row-delete-CUST-2026-0017');
    await expect(firstDeleteBtn).toBeVisible();

    // 1) Click Delete on Suresh -> Cancel keeps the record intact
    await firstDeleteBtn.click();
    const confirmModal = page.getByTestId('contact-delete-confirm-modal');
    await expect(confirmModal).toBeVisible();
    await expect(confirmModal).toContainText('Suresh');
    await page.getByTestId('contact-delete-cancel-btn').click();
    await expect(confirmModal).toBeHidden();
    await expect(page.getByTestId('contact-row-CUST-2026-0017')).toBeVisible();
    expect(deleteCalls).toHaveLength(0);

    // 2) Click Delete on Suresh -> Confirm deletes row via DELETE /api/v1/customers/cust-017
    await firstDeleteBtn.click();
    await expect(confirmModal).toBeVisible();
    await page.getByTestId('contact-delete-confirm-btn').click();
    await expect(confirmModal).toBeHidden();

    expect(deleteCalls).toEqual(['cust-017']);
    await expect(page.getByTestId('contact-feedback-banner')).toContainText('Deleted contact "Suresh" successfully.');
    await expect(page.getByText('3 Contacts')).toBeVisible();
    await expect(page.getByTestId('contact-row-delete-CUST-2026-0017')).toHaveCount(0);

    // 3) Select two rows (Abdul kareem & MURALI) -> Bulk Delete via Floating Action Bar
    const rowCheckboxes = page.locator('table.customer-records-table tbody input[type="checkbox"]');
    await rowCheckboxes.nth(0).check();
    await rowCheckboxes.nth(1).check();

    const fab = page.getByTestId('contact-floating-bar');
    await expect(fab).toBeVisible();
    await expect(fab).toContainText('2 Selected');
    await expect(page.getByTestId('contact-fab-delete')).toBeVisible();

    await page.getByTestId('contact-fab-delete').click();
    await expect(confirmModal).toBeVisible();
    await expect(confirmModal).toContainText('Delete 2 Contacts?');
    await expect(confirmModal).toContainText('Abdul kareem');
    await expect(confirmModal).toContainText('MURALI');

    await page.getByTestId('contact-delete-confirm-btn').click();
    await expect(confirmModal).toBeHidden();

    expect(bulkDeletePayloads).toEqual([['cust-016', 'cust-015']]);
    await expect(page.getByTestId('contact-feedback-banner')).toContainText('Deleted 2 contacts successfully.');
    await expect(page.getByText('1 Contact')).toBeVisible();
    await expect(fab).toBeHidden();
    await expect(page.getByTestId('contact-row-CUST-2026-0010')).toBeVisible();

    expect(pageErrors).toEqual([]);
  });
});
