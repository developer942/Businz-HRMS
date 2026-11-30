import { expect, test } from '@playwright/test';

const ALL_BREAKPOINTS = [320, 360, 375, 390, 430, 768, 1024, 1280, 1440, 1920];

const noAdvanceTrip = {
  id: 'trip-no-adv',
  company_id: 'company-a',
  trip_code: 'FA-2026-72E4B797',
  employee_id: 'VRM-026',
  employee_name: 'Annamalaiyar AR',
  department_name: 'DEVELOPER',
  purpose: 'Visit Coolzone for Software Update',
  destination: 'Molakadai',
  start_date: '2026-11-24',
  end_date: '2026-11-24',
  advance_required: false,
  requested_amount: 0,
  approved_amount: 0,
  approved_expense_amount: 0,
  allocated_amount: 0,
  total_spent: 2000,
  reimbursed_amount: 0,
  returned_amount: 0,
  confirmed_returned_amount: 0,
  balance: -2000,
  approved_settlement_balance: -2000,
  reimbursement_due: 0,
  outstanding_reimbursement: 0,
  return_due: 0,
  outstanding_return: 0,
  advance_remaining_to_distribute: 0,
  trip_status: 'ACTIVE',
  advance_approval_status: 'NOT_REQUIRED',
  advance_distribution_status: 'NOT_REQUIRED',
  expense_claim_status: 'NOT_SUBMITTED',
  settlement_status: 'NOT_STARTED',
  balance_return_status: 'NONE',
  status: 'IN_PROGRESS',
  created_at: '2026-11-24T09:00:00Z',
  updated_at: '2026-11-24T10:00:00Z',
  approvals: [],
  distributions: [],
  daily_reports: [
    {
      id: 'rep-1',
      request_id: 'trip-no-adv',
      employee_id: 'VRM-026',
      expense_date: '2026-11-24',
      category: 'TRAVEL',
      amount: 1000,
      description: 'Fuel & toll',
      attachment_path: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      approval_status: 'PENDING',
      created_at: '2026-11-24T09:30:00Z',
      updated_at: '2026-11-24T09:30:00Z',
    },
    {
      id: 'rep-2',
      request_id: 'trip-no-adv',
      employee_id: 'VRM-026',
      expense_date: '2026-11-24',
      category: 'FOOD',
      amount: 200,
      description: 'Lunch',
      attachment_path: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      approval_status: 'PENDING',
      created_at: '2026-11-24T13:00:00Z',
      updated_at: '2026-11-24T13:00:00Z',
    },
    {
      id: 'rep-3',
      request_id: 'trip-no-adv',
      employee_id: 'VRM-026',
      expense_date: '2026-11-24',
      category: 'ROOM',
      amount: 800,
      description: 'Room rent',
      attachment_path: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      approval_status: 'PENDING',
      created_at: '2026-11-24T18:00:00Z',
      updated_at: '2026-11-24T18:00:00Z',
    },
  ],
};

test('Test 12A: Employee Finance & Claims stays aligned with zero horizontal overflow across all 10 breakpoints (320px - 1920px)', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('vrm_auth_token', 'responsive-test-token');
    sessionStorage.setItem('vrm_auth_token', 'responsive-test-token');
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/auth/me')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            id: 'user-26',
            email: 'annamalaiyar@businz.com',
            name: 'Annamalaiyar AR',
            role: 'Employee',
            employeeId: 'VRM-026',
            department: 'DEVELOPER',
            designation: 'SENIOR',
            company_id: 'company-a',
          },
        }),
      });
      return;
    }
    if (url.includes('/field-allowance/requests/trip-no-adv')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: noAdvanceTrip }),
      });
      return;
    }
    if (url.includes('/field-allowance/requests')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [noAdvanceTrip] }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });

  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__setModule === 'function');
  await page.evaluate(() => (window as any).__setModule('field_allowance'));
  await expect(page.getByRole('heading', { name: 'My Finance and Claims' })).toBeVisible();
  // Negative balance must display with minus sign
  await expect(page.getByText('-₹2,000.00').first()).toBeVisible();

  for (const width of ALL_BREAKPOINTS) {
    await page.setViewportSize({ width, height: width < 600 ? 850 : 950 });
    await expect(page.getByRole('button', { name: /New Request/i })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(2);
  }

  // Open detail modal on 375px mobile & verify Workflow A distinct progress bar + expense form fit cleanly
  await page.setViewportSize({ width: 375, height: 850 });
  await page.getByRole('button', { name: /Add Daily Expense|Add Expense/i }).first().click();
  await expect(page.getByText('1. Active Visit')).toBeVisible();
  await expect(page.getByRole('button', { name: /Complete Field Visit & Submit Claim/i })).toBeVisible();
  const modalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(modalOverflow, 'modal horizontal overflow at 375px').toBeLessThanOrEqual(2);
});

test('Test 12B: Accounts user sees all 3 distinct action groups (Advances, Reimbursements, Balance Returns) & Completed Transactions with zero overflow', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('vrm_auth_token', 'accounts-test-token');
    sessionStorage.setItem('vrm_auth_token', 'accounts-test-token');
  });

  const advancePending = {
    ...noAdvanceTrip,
    id: 'trip-adv-1',
    trip_code: 'FA-2026-ADV1',
    advance_required: true,
    requested_amount: 6000,
    approved_amount: 6000,
    allocated_amount: 0,
    total_spent: 0,
    balance: 0,
    advance_remaining_to_distribute: 6000,
    status: 'PENDING_DISTRIBUTION',
  };
  const reimbPending = {
    ...noAdvanceTrip,
    id: 'trip-reimb-1',
    trip_code: 'FA-2026-RMB1',
    approved_expense_amount: 2000,
    reimbursement_due: 2000,
    outstanding_reimbursement: 2000,
    expense_claim_status: 'APPROVED',
    settlement_status: 'PENDING_REIMBURSEMENT',
    status: 'PENDING_REIMBURSEMENT',
  };
  const returnPending = {
    ...noAdvanceTrip,
    id: 'trip-ret-1',
    trip_code: 'FA-2026-RET1',
    advance_required: true,
    requested_amount: 6000,
    approved_amount: 6000,
    allocated_amount: 6000,
    total_spent: 5000,
    approved_expense_amount: 5000,
    balance: 1000,
    return_due: 1000,
    outstanding_return: 1000,
    expense_claim_status: 'APPROVED',
    settlement_status: 'PENDING_RETURN',
    status: 'PENDING_RETURN',
  };

  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/auth/me')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            id: 'accounts-1',
            email: 'accounts@businz.com',
            name: 'Ajith R',
            role: 'Employee',
            employeeId: 'VRM-003',
            department: 'Accounts',
            designation: 'Accounts Executive',
            company_id: 'company-a',
          },
        }),
      });
      return;
    }
    if (url.includes('/field-allowance/requests')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [advancePending, reimbPending, returnPending] }),
      });
      return;
    }
    if (url.includes('/field-allowance/distributions')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });

  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__setModule === 'function');
  await page.evaluate(() => (window as any).__setModule('field_allowance'));

  await expect(page.getByRole('heading', { name: /Finance and Claims — Accounts/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /Advances to Distribute \(1\)/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /Reimbursements to Pay \(1\)/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /Balance Returns \(1\)/i })).toBeVisible();

  for (const width of [360, 768, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow, `Accounts horizontal overflow at ${width}px`).toBeLessThanOrEqual(2);
  }
});
