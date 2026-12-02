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
  companyId: 'company-a'
};

// Valid 1x1 PNG buffers for front & back uploads
const FRONT_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const BACK_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

async function setupScannerApp(
  page: any,
  options: {
    onOcrScan: (body: any, attempt: number) => Promise<{ status?: number; body: any; delayMs?: number }>;
  }
) {
  const savedContacts: any[] = [];
  const saveRequests: any[] = [];
  let ocrAttempts = 0;

  const token = 'vrm_session_' + Buffer.from(JSON.stringify(MOCK_CEO_USER)).toString('base64');
  await page.addInitScript(({ token, user }: any) => {
    localStorage.setItem('vrm_auth_token', token);
    localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
  }, { token, user: MOCK_CEO_USER });

  await page.route('**/api/v1/**', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] })
    });
  });

  await page.route('**/api/v1/data/**', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([])
    });
  });

  await page.route('**/rest/v1/**', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([])
    });
  });

  await page.route('**/api/v1/whatsapp/config**', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { isConfigured: true } })
    });
  });

  await page.route('**/api/v1/customers/check-duplicate**', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { isDuplicate: false } })
    });
  });

  await page.route('**/api/v1/customers/ocr-scan', async (route: any) => {
    ocrAttempts += 1;
    const reqBody = route.request().postDataJSON();
    const reply = await options.onOcrScan(reqBody, ocrAttempts);
    if (reply.delayMs) {
      await new Promise(r => setTimeout(r, reply.delayMs));
    }
    await route.fulfill({
      status: reply.status ?? 200,
      contentType: 'application/json',
      body: JSON.stringify(reply.body)
    });
  });

  await page.route('**/api/v1/customers**', async (route: any) => {
    const req = route.request();
    const url = req.url();
    if (url.includes('/ocr-scan') || url.includes('/check-duplicate')) {
      return route.fallback();
    }
    if (req.method() === 'POST') {
      const payload = req.postDataJSON();
      saveRequests.push(payload);
      const existing = payload.scanIdempotencyKey
        ? savedContacts.find(c => c.scanIdempotencyKey === payload.scanIdempotencyKey)
        : null;
      if (existing) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, alreadySaved: true, data: existing })
        });
        return;
      }
      const created = {
        ...payload,
        id: `cust-${savedContacts.length + 1}`,
        customerId: `CUST-2026-000${savedContacts.length + 1}`,
        companyId: 'company-a',
        collectedById: MOCK_CEO_USER.id,
        collectedByName: MOCK_CEO_USER.name,
        collectedDate: '2026-12-01'
      };
      savedContacts.unshift(created);
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: created })
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          customers: savedContacts,
          total: savedContacts.length,
          page: 1,
          pageSize: 10,
          totalPages: 1
        }
      })
    });
  });

  return { savedContacts, saveRequests };
}

async function openAddContactTab(page: any, options: { mobile?: boolean } = {}) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  if (options.mobile) {
    const menuTrigger = page.getByRole('button', { name: /Toggle Sidebar/i }).first();
    await expect(menuTrigger).toBeVisible({ timeout: 15000 });
    await menuTrigger.click();
    const navBtn = page.locator('aside.hrms-sidebar a, aside.hrms-sidebar button').filter({ hasText: /Contact Card Scanner/i }).first();
    await expect(navBtn).toBeVisible({ timeout: 10000 });
    await navBtn.click();
  } else {
    const sidebar = page.locator('aside.hrms-sidebar');
    await expect(sidebar).toBeVisible({ timeout: 15000 });
    await sidebar.hover();
    const navBtn = sidebar.locator('a, button').filter({ hasText: /Contact Card Scanner/i }).first();
    await expect(navBtn).toBeVisible({ timeout: 10000 });
    await navBtn.click();
    await page.mouse.move(720, 450);
  }
  await expect(page.getByRole('heading', { name: 'Contact Card Scanner' })).toBeVisible({ timeout: 10000 });
  const scanTab = page.getByRole('tab', { name: /Scan Visiting Card/i });
  await expect(scanTab).toBeVisible({ timeout: 10000 });
  await scanTab.click();
  await expect(page.getByTestId('card-front-file-input')).toBeAttached({ timeout: 10000 });
}

test.describe('Two-Sided Business Card Scanner (Web — Desktop & Mobile Viewport)', () => {
  test('Scenarios 1, 2, 3, 4, 8, 9: Front+Back split merge, dedup, extra details, single save & persistence with both card images', async ({ page }) => {
    const ocrPayloads: any[] = [];
    const { savedContacts } = await setupScannerApp(page, {
      onOcrScan: async body => {
        ocrPayloads.push(body);
        return {
          body: {
            success: true,
            data: {
              person_name: 'Rajesh Kumar',
              customerName: 'Rajesh Kumar',
              designation: 'Managing Director',
              company_name: 'Apex Solar Structures Pvt Ltd',
              companyName: 'Apex Solar Structures Pvt Ltd',
              phone_numbers: ['+91 98765 43210', '044-24567890', '+91 98400 11223'],
              contactNumber: '+91 98765 43210',
              alternateContactNumber: '044-24567890',
              emails: ['rajesh@apexsolar.in', 'sales@apexsolar.in'],
              email: 'rajesh@apexsolar.in',
              website: 'www.apexsolar.in',
              address: 'Plot 42, Guindy Industrial Estate, Chennai 600032',
              raw_text: '[Front]\nRajesh Kumar\nApex Solar\n\n[Back]\n+91 98765 43210\n044-24567890',
              sidesProcessed: ['front', 'back'],
              partialFailure: false,
              conflicts: [],
              sideResults: {
                front: {
                  side: 'front',
                  status: 'success',
                  extracted: {
                    customerName: 'Rajesh Kumar',
                    designation: 'Managing Director',
                    companyName: 'Apex Solar Structures Pvt Ltd'
                  }
                },
                back: {
                  side: 'back',
                  status: 'success',
                  extracted: {
                    phone_numbers: ['+91 98765 43210', '044-24567890', '+91 98400 11223'],
                    emails: ['rajesh@apexsolar.in', 'sales@apexsolar.in'],
                    website: 'www.apexsolar.in',
                    address: 'Plot 42, Guindy Industrial Estate, Chennai 600032'
                  }
                }
              }
            }
          }
        };
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAddContactTab(page);

    // 1. Upload Front image
    await page.getByTestId('card-front-file-input').setInputFiles({
      name: 'front.png',
      mimeType: 'image/png',
      buffer: FRONT_PNG_BUFFER
    });
    await expect(page.getByTestId('card-front-preview-img')).toBeVisible();
    await expect(page.getByTestId('card-back-slot')).toContainText('Card Back — Optional');
    await expect(page.getByTestId('add-back-upload-btn')).toBeVisible();

    // 2. Upload Back image -> Front remains visible side-by-side!
    await page.getByTestId('card-back-file-input').setInputFiles({
      name: 'back.png',
      mimeType: 'image/png',
      buffer: BACK_PNG_BUFFER
    });
    await expect(page.getByTestId('card-front-preview-img')).toBeVisible();
    await expect(page.getByTestId('card-back-preview-img')).toBeVisible();

    // Verify side-by-side layout on 1440x900 desktop
    const frontBox = await page.getByTestId('card-front-slot').boundingBox();
    const backBox = await page.getByTestId('card-back-slot').boundingBox();
    expect(frontBox).not.toBeNull();
    expect(backBox).not.toBeNull();
    expect(Math.abs(frontBox!.y - backBox!.y)).toBeLessThan(10);
    expect(backBox!.x).toBeGreaterThan(frontBox!.x);

    // 3. Click single main action "Extract Contact Details (Front & Back)" -> sends BOTH images
    await page.getByTestId('extract-contact-details-btn').click();
    await expect(page.getByTestId('ocr-status-banner')).toContainText('Card Front & Back');
    expect(ocrPayloads.length).toBe(1);
    expect(ocrPayloads[0].imageBase64).toBeTruthy();
    expect(ocrPayloads[0].backImageBase64).toBeTruthy();

    // 4. Verify combined form fields + extra phone/email pills
    await expect(page.locator('input[placeholder="e.g. Rajesh Kumar"]')).toHaveValue('Rajesh Kumar');
    await expect(page.locator('input[placeholder="e.g. +91 98765 43210"]')).toHaveValue('+91 98765 43210');
    await expect(page.locator('input[placeholder="e.g. 044-24567890"]')).toHaveValue('044-24567890');
    await expect(page.locator('input[placeholder="e.g. rajesh@apex.com"]')).toHaveValue('rajesh@apexsolar.in');
    await expect(page.getByText('sales@apexsolar.in')).toBeVisible();

    // 5. Save contact -> single record with front + back images & extra details
    const saveBtn = page.getByRole('button', { name: /Save Customer/i });
    await saveBtn.click();
    await expect(page.getByText('Customer Record Saved Successfully')).toBeVisible();
    expect(savedContacts.length).toBe(1);
    expect(savedContacts[0].visitingCardUrl).toBeTruthy();
    expect(savedContacts[0].visitingCardBackUrl).toBeTruthy();
    expect(savedContacts[0].additionalContactDetails.extraEmails).toEqual(['sales@apexsolar.in']);
    expect(savedContacts[0].additionalContactDetails.extraPhones).toEqual(['+91 98400 11223']);

    // 6. Navigate to Directory & reopen saved contact -> verify BOTH Card Front & Card Back + extra details render
    await page.getByRole('button', { name: 'View Directory' }).click();
    await expect(page.getByTestId('contact-row-CUST-2026-0001').getByText('Rajesh Kumar')).toBeVisible();
    await page.getByTestId('contact-row-CUST-2026-0001').locator('button[title="View Contact Details"]').click();
    await expect(page.getByAltText('Saved Card Front')).toBeVisible();
    await expect(page.getByAltText('Saved Card Back')).toBeVisible();
    await expect(page.getByText('More Emails: sales@apexsolar.in')).toBeVisible();
  });

  test('Scenarios 5, 6, 7, 10: Conflict resolution, partial failure retry, remove back preserves front, and responsive mobile web (390px) zero overflow', async ({ page }) => {
    await setupScannerApp(page, {
      onOcrScan: async (body, attempt) => {
        if (attempt === 1) {
          // Partial failure: Front succeeds, Back fails
          return {
            body: {
              success: true,
              data: {
                customerName: 'Rajesh Kumar',
                companyName: 'Apex Solar Pvt Ltd',
                sidesProcessed: ['front'],
                partialFailure: true,
                conflicts: [],
                sideResults: {
                  front: {
                    side: 'front',
                    status: 'success',
                    extracted: {
                      customerName: 'Rajesh Kumar',
                      companyName: 'Apex Solar Pvt Ltd',
                      phone_numbers: [],
                      emails: []
                    }
                  },
                  back: {
                    side: 'back',
                    status: 'failed',
                    error: 'Card Back image was blurry'
                  }
                }
              }
            }
          };
        }
        // Retry Back Side succeeds -> returns conflicting name & phone number!
        return {
          body: {
            success: true,
            data: {
              customerName: 'Suresh Nair',
              phone_numbers: ['+91 99400 55667'],
              contactNumber: '+91 99400 55667',
              sidesProcessed: ['back'],
              partialFailure: false,
              conflicts: [],
              sideResults: {
                back: {
                  side: 'back',
                  status: 'success',
                  extracted: {
                    customerName: 'Suresh Nair',
                    phone_numbers: ['+91 99400 55667'],
                    contactNumber: '+91 99400 55667'
                  }
                }
              }
            }
          }
        };
      }
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await openAddContactTab(page, { mobile: true });

    // Upload Front & Back on 390px compact mobile viewport
    await page.getByTestId('card-front-file-input').setInputFiles({
      name: 'front.png',
      mimeType: 'image/png',
      buffer: FRONT_PNG_BUFFER
    });
    await page.getByTestId('card-back-file-input').setInputFiles({
      name: 'back.png',
      mimeType: 'image/png',
      buffer: BACK_PNG_BUFFER
    });

    // Verify ZERO horizontal overflow on 390px mobile screen
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    );
    expect(hasOverflow).toBe(false);

    // 1. Trigger Extract -> partial failure (Back failed, Front preserved!)
    await page.getByTestId('extract-contact-details-btn').click();
    await expect(page.getByTestId('partial-failure-banner')).toContainText('Card Back failed');
    await expect(page.locator('input[placeholder="e.g. Rajesh Kumar"]')).toHaveValue('Rajesh Kumar');
    await expect(page.getByTestId('continue-front-only-btn')).toBeVisible();

    // 2. Retry Back Side ONLY -> merges into Front and flags customerName conflict!
    await page.getByTestId('retry-back-side-btn').click();
    await expect(page.getByTestId('card-conflicts-summary-banner')).toBeVisible();
    await expect(page.getByTestId('conflict-box-customerName')).toBeVisible();
    await expect(page.locator('input[placeholder="e.g. +91 98765 43210"]')).toHaveValue('+91 99400 55667');

    // Resolve conflict by choosing Back ("Suresh Nair")
    await page.getByTestId('conflict-box-customerName').getByRole('button', { name: /Back:/i }).click();
    await expect(page.locator('input[placeholder="e.g. Rajesh Kumar"]')).toHaveValue('Suresh Nair');
    await expect(page.getByTestId('conflict-box-customerName')).toHaveCount(0);

    // 3. Remove Back Side -> Front image remains available and user's manual conflict choice ("Suresh Nair") is preserved!
    await page.getByTestId('remove-back-btn').click();
    await expect(page.getByTestId('card-front-preview-img')).toBeVisible();
    await expect(page.getByTestId('card-back-preview-img')).toHaveCount(0);
    await expect(page.locator('input[placeholder="e.g. Rajesh Kumar"]')).toHaveValue('Suresh Nair');
  });

  test('Scenarios 1, 7b, 8: Front-only single-sided scan, stale OCR response ignored after image replace, and idempotent save', async ({ page }) => {
    const ocrPayloads: any[] = [];
    const { savedContacts, saveRequests } = await setupScannerApp(page, {
      onOcrScan: async (body, attempt) => {
        ocrPayloads.push(body);
        if (attempt === 1) {
          // Simulate slow stale scan that finishes AFTER user replaces the Front image
          return {
            delayMs: 800,
            body: {
              success: true,
              data: {
                customerName: 'Stale Old Person',
                companyName: 'Stale Corp',
                contactNumber: '+91 90000 00000',
                phone_numbers: ['+91 90000 00000'],
                emails: [],
                sidesProcessed: ['front'],
                partialFailure: false,
                conflicts: []
              }
            }
          };
        }
        return {
          body: {
            success: true,
            data: {
              customerName: 'Ananya Sharma',
              designation: 'Head of Procurement',
              companyName: 'Businz Energy Pvt Ltd',
              contactNumber: '+91 98401 22334',
              phone_numbers: ['+91 98401 22334'],
              emails: ['ananya@businzenergy.in'],
              email: 'ananya@businzenergy.in',
              sidesProcessed: ['front'],
              partialFailure: false,
              conflicts: []
            }
          }
        };
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAddContactTab(page);

    // 1. Upload Front image ONLY (no Back image) and start slow scan #1
    await page.getByTestId('card-front-file-input').setInputFiles({
      name: 'front-old.png',
      mimeType: 'image/png',
      buffer: FRONT_PNG_BUFFER
    });
    await page.getByTestId('extract-contact-details-btn').click();

    // 2. While slow scan #1 is still in-flight, replace Front image with new card -> invalidates stale request!
    await page.waitForTimeout(120);
    await page.getByTestId('card-front-file-input').setInputFiles({
      name: 'front-new.png',
      mimeType: 'image/png',
      buffer: BACK_PNG_BUFFER
    });
    await page.getByTestId('extract-contact-details-btn').click();

    // Wait past slow scan #1 delay and verify ONLY fresh scan #2 won (stale result never overwrote!)
    await expect(page.locator('input[placeholder="e.g. Rajesh Kumar"]')).toHaveValue('Ananya Sharma');
    await page.waitForTimeout(900);
    await expect(page.locator('input[placeholder="e.g. Rajesh Kumar"]')).toHaveValue('Ananya Sharma');
    expect(ocrPayloads.length).toBeGreaterThanOrEqual(2);
    expect(ocrPayloads[ocrPayloads.length - 1].backImageBase64).toBeUndefined();

    // 3. Save Front-only contact -> single record with visitingCardUrl set, visitingCardBackUrl omitted, and scanIdempotencyKey set
    await page.getByRole('button', { name: /Save Customer/i }).click();
    await expect(page.getByText('Customer Record Saved Successfully')).toBeVisible();
    expect(savedContacts.length).toBe(1);
    expect(saveRequests.length).toBe(1);
    expect(saveRequests[0].scanIdempotencyKey).toBeTruthy();
    expect(savedContacts[0].visitingCardUrl).toBeTruthy();
    expect(savedContacts[0].visitingCardBackUrl).toBeUndefined();
  });
});
