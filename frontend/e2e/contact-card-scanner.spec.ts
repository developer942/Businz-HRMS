import { expect, test } from '@playwright/test';
import fs from 'fs';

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

function buildMockContacts() {
  const base = [
    {
      id: 'cust-007',
      companyId: 'company-a',
      customerId: 'CUST-2026-0007',
      customerName: 'N. Dharmarajan',
      companyName: 'SVSAP Green Energy (OPC) Pvt. Ltd',
      designation: 'Founder & Director',
      contactNumber: '+919385810372',
      email: 'svsap-green-energy@outlook.com',
      address: 'Chennai, Tamil Nadu',
      website: 'https://svsapgreen.in',
      visitingCardUrl: TINY_CARD_PNG,
      collectedByName: 'Velmurugan M',
      collectedDate: '2026-11-30',
      consentStatus: 'Unknown',
    },
    {
      id: 'cust-008',
      companyId: 'company-a',
      customerId: 'CUST-2026-0008',
      customerName: 'I. JAYAKUMAR',
      companyName: 'VOLBOOZTER ENGINEERING LLP',
      designation: 'Project Engineer',
      contactNumber: '+919597983414',
      email: 'gogreen@volboozter.com',
      address: 'Coimbatore, Tamil Nadu',
      visitingCardUrl: TINY_CARD_PNG,
      collectedByName: 'Velmurugan M',
      collectedDate: '2026-11-30',
      consentStatus: 'Opted In',
      lastMessageStatus: 'delivered',
    },
    {
      id: 'cust-009',
      companyId: 'company-a',
      customerId: 'CUST-2026-0009',
      customerName: 'S. REKSHAN RAJA',
      companyName: 'TRIPLES ENERGY',
      designation: 'BUSINESS DEVELOPMENT MANAGER',
      contactNumber: '+917338750574',
      email: 'solarcbe@triplesev.com',
      visitingCardUrl: TINY_CARD_PNG,
      collectedByName: 'Velmurugan M',
      collectedDate: '2026-11-30',
      consentStatus: 'Unknown',
    },
    {
      id: 'cust-006',
      companyId: 'company-a',
      customerId: 'CUST-2026-0006',
      customerName: 'Paramasivam K',
      companyName: 'VRM STRUCTURES INDIA PRIVATE LIMITED',
      designation: 'Chief Financial Officer',
      contactNumber: '+919841896008',
      email: 'operations@vrmstructures.in',
      visitingCardUrl: TINY_CARD_PNG,
      collectedByName: 'Ahilesh K',
      collectedDate: '2026-11-25',
      consentStatus: 'Not Opted In',
    },
  ];

  // Add 8 more contacts (total = 12) so pagination spans 2 pages (10 + 2)
  for (let i = 10; i <= 17; i++) {
    base.push({
      id: `cust-0${i}`,
      companyId: 'company-a',
      customerId: `CUST-2026-00${i}`,
      customerName: `Partner Contact ${i}`,
      companyName: `Solar Systems Pvt Ltd ${i}`,
      designation: 'Senior Manager',
      contactNumber: `+9198400000${i}`,
      email: `partner.contact.${i}@solarsystems.co.in`,
      address: 'Chennai',
      visitingCardUrl: TINY_CARD_PNG,
      collectedByName: 'Ahilesh K',
      collectedDate: '2026-11-20',
      consentStatus: i % 2 === 0 ? 'Opted In' : 'Unknown',
    });
  }

  return base;
}

async function setupRoutes(page: any, contacts: any[]) {
  const token = 'vrm_session_' + Buffer.from(JSON.stringify(MOCK_CEO_USER)).toString('base64');
  await page.addInitScript(({ token, user }: any) => {
    localStorage.setItem('vrm_auth_token', token);
    localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
  }, { token, user: MOCK_CEO_USER });

  await page.route('**/api/v1/**', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });

  await page.route('**/api/v1/data/**', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    });
  });

  await page.route('**/rest/v1/**', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    });
  });

  await page.route('**/api/v1/whatsapp/config**', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { isConfigured: true, phoneNumberId: '123456', wabaId: '987654' },
      }),
    });
  });

  await page.route('**/api/v1/customers**', async (route: any) => {
    const reqUrl = new URL(route.request().url());
    const search = (reqUrl.searchParams.get('search') || '').trim().toLowerCase();
    const consentStatus = reqUrl.searchParams.get('consentStatus') || '';
    const collectedFrom = (reqUrl.searchParams.get('collectedFrom') || '').slice(0, 10);
    const collectedTo = (reqUrl.searchParams.get('collectedTo') || '').slice(0, 10);
    const pageNum = Math.max(1, parseInt(reqUrl.searchParams.get('page') || '1', 10));
    const pageSize = Math.max(1, parseInt(reqUrl.searchParams.get('pageSize') || '10', 10));

    let filtered = contacts.slice();
    if (search) {
      filtered = filtered.filter(
        c =>
          c.customerName.toLowerCase().includes(search) ||
          (c.companyName || '').toLowerCase().includes(search) ||
          c.contactNumber.toLowerCase().includes(search) ||
          c.customerId.toLowerCase().includes(search)
      );
    }
    if (consentStatus) {
      filtered = filtered.filter(c => c.consentStatus === consentStatus);
    }
    if (collectedFrom) {
      filtered = filtered.filter(c => (c.collectedDate || '').slice(0, 10) >= collectedFrom);
    }
    if (collectedTo) {
      filtered = filtered.filter(c => (c.collectedDate || '').slice(0, 10) <= collectedTo);
    }

    const total = filtered.length;
    const start = (pageNum - 1) * pageSize;
    const slice = filtered.slice(start, start + pageSize);

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          customers: slice,
          total,
          page: pageNum,
          pageSize,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
      }),
    });
  });
}

test.describe('Contact Card Scanner — Alignment, UI Polish & CSV/Excel Downloads', () => {
  test('Desktop (1440x900): clean 7-column alignment, zero clipping, single-line emails, and full-list + selected CSV/Excel downloads', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    const contacts = buildMockContacts();
    await setupRoutes(page, contacts);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    // Navigate to Contact Card Scanner via sidebar
    const sidebar = page.locator('aside.hrms-sidebar');
    await expect(sidebar).toBeVisible({ timeout: 15000 });
    await sidebar.hover();
    const navBtn = sidebar.locator('a, button').filter({ hasText: /Contact Card Scanner/i }).first();
    await expect(navBtn).toBeVisible({ timeout: 10000 });
    await navBtn.click();
    // Move mouse away so sidebar collapses back cleanly
    await page.mouse.move(720, 450);

    await expect(page.getByRole('heading', { name: 'Contact Card Scanner' })).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('contact-records-table')).toBeVisible();
    await expect(page.getByTestId('contact-row-CUST-2026-0007')).toBeVisible();

    // Verify 12 Contacts total badge & pagination showing 1 to 10 of 12
    await expect(page.getByText('12 Contacts')).toBeVisible();
    await expect(page.getByText('Showing 1 to 10 of 12 entries')).toBeVisible();

    // Verify ZERO clipping on table action buttons & ZERO vertical single-character wrapping on emails
    const cardBox = await page.locator('.customer-unified-table-card').boundingBox();
    expect(cardBox).not.toBeNull();

    const firstRow = page.getByTestId('contact-row-CUST-2026-0007');
    const rowBox = await firstRow.boundingBox();
    expect(rowBox).not.toBeNull();
    expect(rowBox!.height).toBeLessThanOrEqual(96);

    const emailSpan = firstRow.locator('.customer-email-text');
    const emailBox = await emailSpan.boundingBox();
    expect(emailBox).not.toBeNull();
    expect(emailBox!.height).toBeLessThanOrEqual(24);

    // Every action button (View, Edit, Card, Delete) must sit 100% inside the card's right boundary AND share the exact same vertical baseline!
    const actionButtons = firstRow.locator('.customer-row-actions button');
    const btnCount = await actionButtons.count();
    expect(btnCount).toBe(4);
    const firstBtnBox = await actionButtons.nth(0).boundingBox();
    expect(firstBtnBox).not.toBeNull();
    for (let i = 0; i < btnCount; i++) {
      const box = await actionButtons.nth(i).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1);
      expect(Math.abs(box!.y - firstBtnBox!.y)).toBeLessThanOrEqual(2);
      expect(Math.abs(box!.height - firstBtnBox!.height)).toBeLessThanOrEqual(2);
    }

    // Save clean visual verification screenshot at 1440x900
    await page.screenshot({
      path: 'e2e/screenshots/contact-card-scanner-desktop.png',
      fullPage: false,
    });

    // Also verify 1280x800 laptop viewport has zero action clipping
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(200);
    const laptopCardBox = await page.locator('.customer-unified-table-card').boundingBox();
    for (let i = 0; i < btnCount; i++) {
      const box = await actionButtons.nth(i).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width).toBeLessThanOrEqual(laptopCardBox!.x + laptopCardBox!.width + 1);
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // 1. Download ALL 12 contacts as CSV (.csv) via toolbar dropdown
    await page.getByTestId('contact-download-trigger').click();
    await expect(page.getByTestId('contact-download-menu')).toBeVisible();

    const [csvDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('contact-download-csv').click(),
    ]);
    expect(csvDownload.suggestedFilename()).toMatch(/BUSINZ_Contact_Data_\d{4}-\d{2}-\d{2}\.csv$/);
    const csvPath = await csvDownload.path();
    expect(csvPath).not.toBeNull();
    const csvContent = fs.readFileSync(csvPath!, 'utf8');
    // Must contain UTF-8 BOM + contacts from BOTH Page 1 (CUST-2026-0007) and Page 2 (CUST-2026-0017)!
    expect(csvContent.charCodeAt(0)).toBe(0xfeff);
    expect(csvContent).toContain('CUST-2026-0007');
    expect(csvContent).toContain('N. Dharmarajan');
    expect(csvContent).toContain('svsap-green-energy@outlook.com');
    expect(csvContent).toContain('CUST-2026-0017');
    expect(csvContent).toContain('Partner Contact 17');

    // 2. Download ALL 12 contacts as Excel (.xlsx) via toolbar dropdown
    await page.getByTestId('contact-download-trigger').click();
    const [xlsxDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('contact-download-excel').click(),
    ]);
    expect(xlsxDownload.suggestedFilename()).toMatch(/BUSINZ_Contact_Data_\d{4}-\d{2}-\d{2}\.xlsx$/);
    const xlsxPath = await xlsxDownload.path();
    expect(xlsxPath).not.toBeNull();
    const xlsxBuf = fs.readFileSync(xlsxPath!);
    // Valid OpenXML ZIP archive magic header ('PK')
    expect(xlsxBuf[0]).toBe(0x50);
    expect(xlsxBuf[1]).toBe(0x4b);
    expect(xlsxBuf.length).toBeGreaterThan(2000);

    // 3. Select 2 rows -> Floating Action Bar -> Download Selected CSV
    await page.getByTestId('contact-row-CUST-2026-0007').locator('input[type="checkbox"]').check();
    await page.getByTestId('contact-row-CUST-2026-0008').locator('input[type="checkbox"]').check();
    await expect(page.getByTestId('contact-floating-bar')).toBeVisible();
    await expect(page.getByText('2 Selected')).toBeVisible();

    const [selectedCsvDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('contact-fab-csv').click(),
    ]);
    expect(selectedCsvDownload.suggestedFilename()).toMatch(/BUSINZ_Selected_Contacts_\d{4}-\d{2}-\d{2}\.csv$/);
    const selectedCsvText = fs.readFileSync((await selectedCsvDownload.path())!, 'utf8');
    expect(selectedCsvText).toContain('CUST-2026-0007');
    expect(selectedCsvText).toContain('CUST-2026-0008');
    expect(selectedCsvText).not.toContain('CUST-2026-0009');

    // 4. Open View Details Modal and verify individual Download CSV works
    await firstRow.getByRole('button', { name: 'View' }).click();
    await expect(page.getByRole('heading', { name: 'N. Dharmarajan' })).toBeVisible();
    const [singleCsv] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download CSV' }).click(),
    ]);
    expect(singleCsv.suggestedFilename()).toContain('CUST-2026-0007');
    expect(singleCsv.suggestedFilename()).toMatch(/\.csv$/);
    await page.getByRole('button', { name: 'Close' }).last().click();

    // 5. Click collected date directly in a row (30/11/2026) -> Selected Date Bar -> Download CSV & Excel for ONLY 30/11/2026
    await page.getByTestId('contact-row-date-CUST-2026-0007').click();
    const dateBar = page.getByTestId('contact-selected-date-bar');
    await expect(dateBar).toBeVisible();
    await expect(dateBar).toContainText('30/11/2026');
    await expect(dateBar).toContainText('3 Contacts');
    await expect(page.getByTestId('contact-row-CUST-2026-0006')).toHaveCount(0);

    await page.screenshot({
      path: 'e2e/screenshots/contact-card-scanner-date-filter.png',
      fullPage: false,
    });

    const [dateCsvDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('contact-date-bar-csv').click(),
    ]);
    expect(dateCsvDownload.suggestedFilename()).toBe('BUSINZ_Contact_Data_2026-11-30.csv');
    const dateCsvText = fs.readFileSync((await dateCsvDownload.path())!, 'utf8');
    expect(dateCsvText).toContain('CUST-2026-0007');
    expect(dateCsvText).toContain('CUST-2026-0008');
    expect(dateCsvText).toContain('CUST-2026-0009');
    expect(dateCsvText).not.toContain('CUST-2026-0006');
    expect(dateCsvText).not.toContain('CUST-2026-0010');

    const [dateExcelDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('contact-date-bar-excel').click(),
    ]);
    expect(dateExcelDownload.suggestedFilename()).toBe('BUSINZ_Contact_Data_2026-11-30.xlsx');
    const dateExcelBuf = fs.readFileSync((await dateExcelDownload.path())!);
    expect(dateExcelBuf[0]).toBe(0x50);
    expect(dateExcelBuf[1]).toBe(0x4b);

    // 6. Clear date filter & select 2026-11-25 via toolbar Date Filter Popover -> download ONLY Paramasivam K
    await page.getByTestId('contact-date-bar-clear').click();
    await expect(dateBar).toHaveCount(0);
    await page.getByTestId('contact-date-filter-trigger').click();
    await expect(page.getByTestId('contact-date-filter-popover')).toBeVisible();
    await page.getByTestId('contact-single-date-input').fill('2026-11-25');
    await expect(dateBar).toBeVisible();
    await expect(dateBar).toContainText('25/11/2026');
    await expect(dateBar).toContainText('1 Contact');
    await expect(page.getByTestId('contact-row-CUST-2026-0006')).toBeVisible();

    const [nov25Csv] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('contact-date-bar-csv').click(),
    ]);
    expect(nov25Csv.suggestedFilename()).toBe('BUSINZ_Contact_Data_2026-11-25.csv');
    const nov25Text = fs.readFileSync((await nov25Csv.path())!, 'utf8');
    expect(nov25Text).toContain('Paramasivam K');
    expect(nov25Text).not.toContain('N. Dharmarajan');

    expect(pageErrors).toEqual([]);
  });

  test('Mobile Web (390x844): zero horizontal overflow and working CSV/Excel download dropdown', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    const contacts = buildMockContacts().slice(0, 4);
    await setupRoutes(page, contacts);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    // Open mobile drawer menu
    const menuTrigger = page.getByRole('button', { name: /Toggle Sidebar/i }).first();
    await expect(menuTrigger).toBeVisible({ timeout: 10000 });
    await menuTrigger.click();
    const navBtn = page.locator('aside.hrms-sidebar a, aside.hrms-sidebar button').filter({ hasText: /Contact Card Scanner/i }).first();
    await expect(navBtn).toBeVisible({ timeout: 10000 });
    await navBtn.click();

    await expect(page.getByRole('heading', { name: 'Contact Card Scanner' })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('4 Contacts')).toBeVisible();

    await page.screenshot({
      path: 'e2e/screenshots/contact-card-scanner-mobile.png',
      fullPage: false,
    });

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(2);

    // Trigger Download dropdown on mobile web
    await page.getByTestId('contact-download-trigger').click();
    await expect(page.getByTestId('contact-download-menu')).toBeVisible();

    const [csvDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('contact-download-csv').click(),
    ]);
    expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/);
    expect(pageErrors).toEqual([]);
  });
});
