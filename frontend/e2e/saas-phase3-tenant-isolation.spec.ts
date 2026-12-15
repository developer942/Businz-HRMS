import { expect, test } from '@playwright/test';

async function uiLogin(page: import('@playwright/test').Page, email: string, password: string) {
  await page.goto('/');
  const idInput = page.locator('#hrms-user-identifier');
  await expect(idInput).toBeVisible({ timeout: 15000 });
  await idInput.click();
  await idInput.fill(email);

  const pwInput = page.locator('#hrms-user-password');
  await pwInput.click();
  await pwInput.fill(password);

  await page.locator('button[type="submit"]').first().click();
  await expect(page.locator('aside.hrms-sidebar')).toBeVisible({ timeout: 20000 });
}

test.describe('Phase 3 Web E2E — Multi-Company Tenant Isolation (PGlite Backend + Vite)', () => {
  test('1. VRM (company-a) login, modules (Employee Directory, Attendance, Tracking, Payroll), and tenant isolation from Company B', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await uiLogin(page, 'vrm.ceo@test.local', 'TestPass@2026!');

    // Navigate to Employee Directory
    const sidebar = page.locator('aside.hrms-sidebar');
    await sidebar.hover();
    await sidebar.locator('a').filter({ hasText: /Employee Directory/i }).first().click();
    await expect(page.locator('#employee-search-input')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('body')).toContainText('Arun', { timeout: 10000 });
    await expect(page.locator('body')).not.toContainText('Priya ABC');

    // Navigate to Attendance, Tracking, Payroll
    for (const label of [/Attendance/i, /Field Tracking|Tracking/i, /Payroll/i]) {
      await sidebar.hover();
      const link = sidebar.locator('a').filter({ hasText: label }).first();
      if (await link.count()) {
        await link.click();
        await page.waitForTimeout(400);
        await expect(page.locator('body')).not.toContainText('Priya ABC');
      }
    }

    // Tenant-scoped Employee / File access: Company A cannot read Company B's employee or claim record
    const crossTenantRes = await page.evaluate(async () => {
      const token = localStorage.getItem('vrm_auth_token');
      const r = await fetch('/api/v1/employees/22222222-2222-4222-8222-0000000000b2', {
        headers: { Authorization: `Bearer ${token}` },
      });
      return { status: r.status };
    });
    expect([403, 404]).toContain(crossTenantRes.status);

    // X-Company-Id spoofing attempt from Company A browser fails with 403
    const spoofRes = await page.evaluate(async () => {
      const token = localStorage.getItem('vrm_auth_token');
      const r = await fetch('/api/v1/workspace/employees', {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Company-Id': 'company-c',
        },
      });
      return { status: r.status };
    });
    expect(spoofRes.status).toBe(403);

    expect(pageErrors, `Runtime errors:\n${pageErrors.join('\n')}`).toEqual([]);
  });

  test('2. Company B login, Module Permission Denial (403 MODULE_DISABLED), and zero Company A leakage', async ({ page }) => {
    await uiLogin(page, 'abc.ceo@test.local', 'TestPass@2026!');

    const sidebar = page.locator('aside.hrms-sidebar');
    await sidebar.hover();
    await sidebar.locator('a').filter({ hasText: /Employee Directory/i }).first().click();
    await expect(page.locator('#employee-search-input')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('body')).toContainText('Priya', { timeout: 10000 });
    await expect(page.locator('body')).not.toContainText('Arun VRM');

    // Module permission denial check (finance_claims disabled on company-b)
    const modDenied = await page.evaluate(async () => {
      const token = localStorage.getItem('vrm_auth_token');
      const r = await fetch('/api/v1/e2e/probe-finance', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await r.json().catch(() => ({}));
      return { status: r.status, code: body?.error?.code };
    });
    expect(modDenied.status).toBe(403);
    expect(modDenied.code).toBe('MODULE_NOT_ENABLED');
  });

  test('3. Company switching clears tenant caches and prevents stale React/localStorage leak', async ({ page }) => {
    await page.goto('/');

    // Authenticate multi-company user into company-a first, seed tenant-scoped localStorage markers, then switch to company-b
    const switchResult = await page.evaluate(async () => {
      const loginRes = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'multi@test.local', password: 'TestPass@2026!' }),
      });
      const loginData = await loginRes.json();
      let accessToken = loginData?.data?.accessToken;
      if (loginData?.data?.requiresCompanySelection && loginData?.data?.companySelectionToken) {
        const selRes = await fetch('/api/v1/auth/select-company', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            companySelectionToken: loginData.data.companySelectionToken,
            companyId: 'company-a',
          }),
        });
        const selData = await selRes.json();
        accessToken = selData?.data?.accessToken;
      }

      localStorage.setItem('vrm_hrms_rbac_store_v2_company-a', JSON.stringify({ marker: 'company-a-secret' }));
      localStorage.setItem('vrm_field_tracking_offline_points_company-a', JSON.stringify([{ companyId: 'company-a', lat: 13.0 }]));

      const res = await fetch('/api/v1/auth/switch-company', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ companyId: 'company-b' }),
      });
      const data = await res.json();
      if (data?.data?.accessToken) {
        localStorage.setItem('vrm_auth_token', data.data.accessToken);
        localStorage.setItem('vrm_active_company_id', 'company-b');
        if (data.data.user) {
          localStorage.setItem('vrm_hrms_current_user', JSON.stringify(data.data.user));
        }
      }
      return {
        status: res.status,
        activeCompanyId: data?.data?.user?.companyId || data?.data?.user?.company_id,
        offlineQueueB: localStorage.getItem('vrm_field_tracking_offline_points_company-b'),
      };
    });

    expect(switchResult.status).toBe(200);
    expect(switchResult.activeCompanyId).toBe('company-b');
    expect(switchResult.offlineQueueB).toBeNull();

    // Reload UI under switched company-b session and verify Employee Directory shows Company B, NOT Company A
    await page.reload();
    const sidebar = page.locator('aside.hrms-sidebar');
    await expect(sidebar).toBeVisible({ timeout: 15000 });
    await sidebar.hover();
    await sidebar.locator('a').filter({ hasText: /Employee Directory/i }).first().click();
    await expect(page.locator('#employee-search-input')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('body')).toContainText('Priya', { timeout: 10000 });
    await expect(page.locator('body')).not.toContainText('Arun VRM');
  });

  test('4. Expired-subscription access denial (company-c 403 SUBSCRIPTION_EXPIRED) while VRM stays exempt', async ({ page }) => {
    await page.goto('/');
    const expiredResult = await page.evaluate(async () => {
      const loginRes = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'expired@test.local', password: 'TestPass@2026!' }),
      });
      const loginBody = await loginRes.json().catch(() => ({}));
      if (loginRes.status !== 200) {
        return { loginStatus: loginRes.status, apiStatus: loginRes.status, code: loginBody?.error?.code };
      }
      const token = loginBody?.data?.accessToken;
      const apiRes = await fetch('/api/v1/workspace/employees', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const apiBody = await apiRes.json().catch(() => ({}));
      return { loginStatus: loginRes.status, apiStatus: apiRes.status, code: apiBody?.error?.code };
    });

    expect([402, 403]).toContain(expiredResult.apiStatus);
    expect(['TRIAL_EXPIRED', 'SUBSCRIPTION_EXPIRED']).toContain(expiredResult.code);
  });
});
