import { expect, test } from '@playwright/test';

async function fillAndSubmitLogin(page: import('@playwright/test').Page, email: string, password: string) {
  await page.goto('/');
  const idInput = page.locator('#hrms-user-identifier');
  await expect(idInput).toBeVisible({ timeout: 15000 });
  await idInput.click();
  await idInput.fill(email);
  const pwInput = page.locator('#hrms-user-password');
  await pwInput.click();
  await pwInput.fill(password);
  await page.locator('button[type="submit"]').first().click();
}

test.describe('Phase 6 Web E2E — Super Admin Portal, Subscriptions, Company Switching & Responsive UI', () => {
  test('1. Platform Super Admin login, Dashboard, Register Company, Edit Plan, Module Toggle, Trial Extend & Payment Verification', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await fillAndSubmitLogin(page, 'platform@businz.local', 'TestPass@2026!');
    await expect(page.locator('body')).toContainText('BUSINZ SaaS Platform Portal', { timeout: 15000 });
    await expect(page.locator('body')).toContainText('Platform Overview');

    // Companies Tab -> Register New Company (OMEGA)
    await page.getByRole('button', { name: /Companies/i }).click();
    await page.getByRole('button', { name: /Register New Company/i }).click();
    await page.getByPlaceholder('Company Code (e.g. XYZ)').fill('OMEGA');
    await page.getByPlaceholder('Company Name').fill('Omega Solar Ltd');
    await page.getByRole('button', { name: /^Register$/i }).click();
    await expect(page.locator('body')).toContainText('Omega Solar Ltd', { timeout: 10000 });

    // Manage Omega -> Extend Trial (+7d Trial) & Toggle a non-core module
    await page.getByRole('button', { name: /\+7d Trial/i }).click();
    await expect(page.locator('body')).toContainText('Trial extended by 7 days', { timeout: 10000 });

    const firstEnabledCheckbox = page.locator('input[type="checkbox"]:not([disabled])').first();
    await firstEnabledCheckbox.click();
    await expect(page.locator('body')).toContainText(/enabled|disabled/i, { timeout: 10000 });

    // Subscription Plans Tab -> Edit Plan & Pricing
    await page.getByRole('button', { name: /Subscription Plans/i }).click();
    await page.getByRole('button', { name: /Edit Plan & Pricing/i }).first().click();
    await page.getByRole('button', { name: /Save Plan/i }).click();
    await expect(page.locator('body')).toContainText(/Plan .* saved/i, { timeout: 10000 });

    // Sign out cleanly
    await page.getByRole('button', { name: /Sign Out/i }).click();
    await expect(page.locator('#hrms-user-identifier')).toBeVisible({ timeout: 10000 });
    expect(pageErrors).toEqual([]);
  });

  test('2. Expired Subscription UI (Company C) -> Submit Renewal Payment -> Super Admin Verifies & Reactivates', async ({ page }) => {
    // Company C logs in and sees Subscription Access Restricted screen
    await fillAndSubmitLogin(page, 'expired@test.local', 'TestPass@2026!');
    await expect(page.locator('body')).toContainText('Subscription Access Restricted', { timeout: 15000 });

    // Submit manual UTR payment reference
    await page.getByPlaceholder('Transaction / UTR Payment Reference').fill('UTR-PHASE6-E2E-777');
    await page.getByRole('button', { name: /Submit Renewal Payment/i }).click();
    await expect(page.locator('body')).toContainText('PAYMENT_PENDING', { timeout: 10000 });

    // Sign out and sign in as Platform Super Admin to Verify & Reactivate
    await page.getByRole('button', { name: /Sign Out/i }).click();
    await fillAndSubmitLogin(page, 'platform@businz.local', 'TestPass@2026!');
    await expect(page.locator('body')).toContainText('BUSINZ SaaS Platform Portal', { timeout: 15000 });

    await page.getByRole('button', { name: /Payments & Renewals/i }).click();
    await expect(page.locator('body')).toContainText('UTR-PHASE6-E2E-777', { timeout: 10000 });
    await page.getByRole('button', { name: /Verify & Reactivate/i }).first().click();
    await expect(page.locator('body')).toContainText('Payment verified and workspace reactivated', { timeout: 10000 });
  });

  test('3. Multi-Company Login Selection UI, Header Company Switcher, Session Recovery & Mobile-Width Responsive Check', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    // Multi-company user sees Select Company Workspace picker right inside LoginPage
    await fillAndSubmitLogin(page, 'multi@test.local', 'TestPass@2026!');
    await expect(page.locator('body')).toContainText('Select Company Workspace', { timeout: 15000 });
    await page.getByRole('button', { name: /VRM|company-a/i }).first().click();
    await expect(page.locator('aside.hrms-sidebar')).toBeVisible({ timeout: 15000 });

    // Verify refresh-token/session recovery across reload
    await page.reload();
    await expect(page.locator('aside.hrms-sidebar')).toBeVisible({ timeout: 15000 });

    // Open profile menu in Header -> use Switch Workspace dropdown to switch to Company B
    await page.locator('.user-profile-btn').click();
    const switcher = page.getByLabel('Switch Company Workspace');
    await expect(switcher).toBeVisible({ timeout: 10000 });
    await switcher.selectOption('company-b');
    await page.waitForTimeout(800);

    // Responsive mobile-width Web UI check (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    await expect(page.locator('body')).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
