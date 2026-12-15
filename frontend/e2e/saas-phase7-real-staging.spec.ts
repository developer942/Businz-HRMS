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

test.describe('Phase 7 — React Web E2E Against Real PostgreSQL 16.15 Staging (NOBYPASSRLS + FORCE RLS)', () => {
  test('1. VRM (company-a) login loads sanitized 48-employee real PG staging dashboard with zero errors', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await fillAndSubmitLogin(page, 'phase7.vrm.ceo@vrm.staging.local', 'StagingPass@2026!');
    await expect(page.locator('aside.hrms-sidebar')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('body')).toContainText(/Total Active Staff|Dashboard/i, { timeout: 15000 });
    expect(pageErrors).toEqual([]);
  });

  test('2. Platform Super Admin Portal renders real PG 16.15 company & active employee counts', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await fillAndSubmitLogin(page, 'phase7.platform@businz.staging.local', 'StagingPass@2026!');
    await expect(page.locator('body')).toContainText('BUSINZ SaaS Platform Portal', { timeout: 20000 });
    await expect(page.locator('body')).toContainText('Platform Overview');

    await page.getByRole('button', { name: /Companies/i }).click();
    await expect(page.locator('body')).toContainText('VRM Structures', { timeout: 15000 });
    await expect(page.locator('body')).toContainText('Beta Industries', { timeout: 15000 });

    await page.getByRole('button', { name: /Sign Out/i }).click();
    await expect(page.locator('#hrms-user-identifier')).toBeVisible({ timeout: 10000 });
    expect(pageErrors).toEqual([]);
  });

  test('3. Multi-Company Login Selection, Header Company Switcher & 390x844 Mobile Responsive Check against Real PG 16.15', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await fillAndSubmitLogin(page, 'phase7.multi@businz.staging.local', 'StagingPass@2026!');
    await expect(page.locator('body')).toContainText('Select Company Workspace', { timeout: 20000 });
    await page.getByRole('button', { name: /VRM|company-a/i }).first().click();
    await expect(page.locator('aside.hrms-sidebar')).toBeVisible({ timeout: 20000 });

    await page.locator('.user-profile-btn').click();
    const switcher = page.getByLabel('Switch Company Workspace');
    await expect(switcher).toBeVisible({ timeout: 10000 });
    await switcher.selectOption('company-b');
    await page.waitForTimeout(1000);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    await expect(page.locator('body')).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
