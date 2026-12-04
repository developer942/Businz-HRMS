import { expect, test } from '@playwright/test';

const CEO_USER = {
  id: '11111111-1111-4111-8111-111111111101',
  name: 'Velmurugan M',
  email: 'ceo@vrmstructures.in',
  role: 'Super Admin',
  employeeId: 'VRM-001',
  department: 'Management',
  designation: 'CEO',
  company_id: 'company-a',
  companyId: 'company-a',
};

const EMPLOYEE_USER = {
  id: '22222222-2222-4222-8222-222222222227',
  name: 'Ahilesh K',
  email: 'ahilesh@vrmstructures.in',
  role: 'Employee',
  employeeId: 'VRM-027',
  department: 'DEVELOPER',
  designation: 'JUNIOR',
  company_id: 'company-a',
  companyId: 'company-a',
};

function buildAuthoritativeAdvanceFixture() {
  return {
    records: [
      {
        id: 'ADV-2026-PEND01',
        companyId: 'company-a',
        employeeId: 'VRM-043',
        employeeName: 'Vijay E',
        department: 'Production',
        designation: 'Operator',
        policyId: 'POL-LOAN-001',
        policyName: 'Advance Salary',
        requestType: 'Advance Salary',
        basicSalary: 20000,
        eligibleLimitAmount: 20000,
        requestedAmount: 5000,
        approvedAmount: 0,
        disbursedAmount: 0,
        repaidAmount: 0,
        outstandingBalance: 0,
        installmentMonths: 2,
        monthlyDeduction: 2500,
        deductionStartMonth: 'Dec 2026',
        purpose: 'Medical Expense',
        reasonDetails: 'Hospital bill',
        requestedDate: '2026-11-26',
        status: 'Pending',
        repaymentSchedule: [],
        manualRepayments: [],
        auditLogs: [],
      },
      {
        id: 'ADV-2026-APPR01',
        companyId: 'company-a',
        employeeId: 'VRM-022',
        employeeName: 'Mohith JV',
        department: 'SALES',
        designation: 'JUNIOR',
        policyId: 'POL-LOAN-001',
        policyName: 'Advance Salary',
        requestType: 'Advance Salary',
        basicSalary: 18000,
        eligibleLimitAmount: 18000,
        requestedAmount: 8000,
        approvedAmount: 8000,
        disbursedAmount: 0,
        repaidAmount: 0,
        outstandingBalance: 0,
        installmentMonths: 2,
        approvedMonths: 2,
        monthlyDeduction: 4000,
        deductionStartMonth: 'Dec 2026',
        purpose: 'Approved Undisbursed Advance',
        reasonDetails: '',
        requestedDate: '2026-11-25',
        status: 'Approved',
        ceoApproval: {
          approvedBy: 'Velmurugan M',
          approvedAt: '2026-11-26',
          status: 'Approved',
        },
        repaymentSchedule: [],
        manualRepayments: [],
        auditLogs: [],
      },
      {
        id: 'ADV-2026-ACT01',
        companyId: 'company-a',
        employeeId: 'VRM-027',
        employeeName: 'Ahilesh K',
        department: 'DEVELOPER',
        designation: 'JUNIOR',
        policyId: 'POL-LOAN-001',
        policyName: 'Advance Salary',
        requestType: 'Employee Loan',
        basicSalary: 18000,
        eligibleLimitAmount: 18000,
        requestedAmount: 12000,
        approvedAmount: 12000,
        disbursedAmount: 12000,
        repaidAmount: 3000,
        outstandingBalance: 9000,
        installmentMonths: 4,
        approvedMonths: 4,
        monthlyDeduction: 3000,
        deductionStartMonth: 'Nov 2026',
        purpose: 'Laptop Repair Loan',
        reasonDetails: '',
        requestedDate: '2026-10-20',
        status: 'Active',
        disbursementDetails: {
          disbursedAt: '2026-10-22',
          paymentMode: 'NEFT',
          transactionRef: 'NEFT-20261022-01',
          disbursedBy: 'Parasakthi M',
        },
        repaymentSchedule: [
          {
            installmentNumber: 1,
            periodMonth: 'Nov 2026',
            scheduledAmount: 3000,
            actualDeducted: 3000,
            remainingBalance: 9000,
            status: 'Deducted',
          },
          {
            installmentNumber: 2,
            periodMonth: 'Dec 2026',
            scheduledAmount: 3000,
            actualDeducted: 0,
            remainingBalance: 6000,
            status: 'Pending',
          },
        ],
        manualRepayments: [],
        auditLogs: [],
      },
      {
        id: 'ADV-2026-CLS01',
        companyId: 'company-a',
        employeeId: 'VRM-036',
        employeeName: 'Purushothaman M',
        department: 'Production Head',
        designation: 'Dispatch Head',
        policyId: 'POL-LOAN-001',
        policyName: 'Advance Salary',
        requestType: 'Advance Salary',
        basicSalary: 37500,
        eligibleLimitAmount: 37500,
        requestedAmount: 6000,
        approvedAmount: 6000,
        disbursedAmount: 6000,
        repaidAmount: 6000,
        outstandingBalance: 0,
        installmentMonths: 2,
        approvedMonths: 2,
        monthlyDeduction: 3000,
        deductionStartMonth: 'Sep 2026',
        purpose: 'Settled Advance',
        reasonDetails: '',
        requestedDate: '2026-08-25',
        status: 'Closed',
        repaymentSchedule: [],
        manualRepayments: [],
        auditLogs: [],
      },
    ],
    summary: {
      totalRecords: 4,
      pendingReviewsCount: 1,
      approvedPendingDisbursementCount: 1,
      activeLoanAccountsCount: 1,
      closedCount: 1,
      rejectedCount: 0,
      totalOutstandingBalance: 9000,
      monthlyPayrollDeductionRun: 3000,
    },
    pagination: {
      page: 1,
      pageSize: 100,
      total: 4,
      totalPages: 1,
    },
  };
}

async function setupAdvanceSalaryApp(
  page: any,
  user: any,
  onAdvanceRequest: (method: string, url: string, body: any) => Promise<{ status: number; body: any }>
) {
  const token = 'vrm_session_' + Buffer.from(JSON.stringify(user)).toString('base64');
  await page.addInitScript(
    ({ token, user }: any) => {
      localStorage.setItem('vrm_auth_token', token);
      localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
    },
    { token, user }
  );

  await page.route('**/api/v1/**', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });

  await page.route('**/api/v1/data/**', async (route: any) => {
    const url = route.request().url();
    if (url.includes('employees')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { id: 'u-027', employee_id: 'VRM-027', first_name: 'Ahilesh', last_name: 'K', department: 'DEVELOPER', designation: 'JUNIOR', basic_salary: 18000, status: 'Active', company_id: 'company-a' },
          { id: 'u-043', employee_id: 'VRM-043', first_name: 'Vijay', last_name: 'E', department: 'Production', designation: 'Operator', basic_salary: 20000, status: 'Active', company_id: 'company-a' },
          { id: 'u-022', employee_id: 'VRM-022', first_name: 'Mohith', last_name: 'JV', department: 'SALES', designation: 'JUNIOR', basic_salary: 18000, status: 'Active', company_id: 'company-a' },
        ]),
      });
      return;
    }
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

  await page.route('**/api/v1/advance-salary**', async (route: any) => {
    const req = route.request();
    const postData = req.method() === 'POST' ? req.postDataJSON() : null;
    const reply = await onAdvanceRequest(req.method(), req.url(), postData);
    await route.fulfill({
      status: reply.status,
      contentType: 'application/json',
      body: JSON.stringify(reply.body),
    });
  });
}

async function openAdvanceSalaryPage(page: any) {
  await page.goto('/');
  const sidebar = page.locator('aside.hrms-sidebar');
  await expect(sidebar).toBeVisible({ timeout: 15000 });
  await sidebar.hover();
  const navItem = sidebar.locator('a').filter({ hasText: /Advance Salary/i }).first();
  await expect(navItem).toBeVisible({ timeout: 10000 });
  await navItem.click();
  await expect(page.getByRole('heading', { name: /Advance Salary/i }).first()).toBeVisible({ timeout: 10000 });
}

test.describe('BUSINZ HRMS Web — Advance Salary Connectivity, KPIs, Filters & Error States', () => {
  test('1. Desktop CEO view renders authoritative non-zero KPIs, excludes Approved undisbursed from Active/Outstanding, filters & refreshes', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    let fixture = buildAuthoritativeAdvanceFixture();
    let getCount = 0;

    await setupAdvanceSalaryApp(page, CEO_USER, async (method) => {
      if (method === 'GET') {
        getCount += 1;
        return { status: 200, body: { success: true, data: fixture } };
      }
      return { status: 200, body: { success: true, data: {} } };
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAdvanceSalaryPage(page);

    // Authoritative KPIs must show 1 pending, 1 active (NOT 2 — Approved undisbursed excluded!), ₹9,000.00 outstanding, ₹3,000.00 monthly run
    const desktopKpis = page.locator('.advance-salary-desktop-kpi');
    await expect(desktopKpis).toContainText('Pending HR/CEO Reviews');
    await expect(desktopKpis).toContainText('Active Loan Accounts');
    await expect(desktopKpis).toContainText('₹9,000.00');
    await expect(desktopKpis).toContainText('₹3,000.00');

    // All 4 records render in table
    const table = page.locator('.advance-salary-desktop-table table');
    await expect(table).toContainText('Vijay E');
    await expect(table).toContainText('Mohith JV');
    await expect(table).toContainText('Ahilesh K');
    await expect(table).toContainText('Purushothaman M');
    await expect(table).toContainText('Approved (Pending Disb.)');

    // Status filter: Active Loans -> strictly shows Ahilesh K (excludes Approved undisbursed Mohith JV)
    const statusSelect = page.locator('#advance-salary-status-filter');
    await statusSelect.selectOption('active');
    await expect(table).toContainText('Ahilesh K');
    await expect(table).not.toContainText('Mohith JV');
    await expect(table).not.toContainText('Vijay E');

    // Reset to All & test Search filter
    await statusSelect.selectOption('all');
    const searchInput = page.getByPlaceholder(/Search employee, ID, purpose/i);
    await searchInput.fill('Laptop Repair');
    await expect(table).toContainText('Ahilesh K');
    await expect(table).not.toContainText('Vijay E');
    await searchInput.fill('');

    // Refresh button reloads updated values from backend
    fixture = {
      ...fixture,
      summary: {
        ...fixture.summary,
        totalOutstandingBalance: 6000,
      },
    };
    const beforeRefreshCalls = getCount;
    await page.getByRole('button', { name: /Refresh Advance Salary Records/i }).click();
    await expect(desktopKpis).toContainText('₹6,000.00');
    expect(getCount).toBeGreaterThan(beforeRefreshCalls);

    expect(pageErrors).toEqual([]);
  });

  test('2. API HTTP 500 displays explicit error banner with Retry (NEVER masks error as 0 records / empty filter)', async ({ page }) => {
    let shouldFail = true;
    const fixture = buildAuthoritativeAdvanceFixture();

    await setupAdvanceSalaryApp(page, CEO_USER, async () => {
      if (shouldFail) {
        return {
          status: 500,
          body: {
            success: false,
            error: { code: 'ADVANCE_DB_DOWN', message: 'PostgreSQL advance_salary_requests query failed' },
          },
        };
      }
      return { status: 200, body: { success: true, data: fixture } };
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAdvanceSalaryPage(page);

    const errBanner = page.locator('[data-testid="advance-salary-error-banner"]');
    await expect(errBanner).toBeVisible({ timeout: 10000 });
    await expect(errBanner).toContainText('PostgreSQL advance_salary_requests query failed');
    await expect(page.locator('text=No loan requests matching current filter')).toHaveCount(0);

    // Retry recovers and loads real records
    shouldFail = false;
    await errBanner.getByRole('button', { name: /Retry/i }).click();
    await expect(errBanner).toHaveCount(0);
    await expect(page.locator('.advance-salary-desktop-table')).toContainText('Ahilesh K');
  });

  test('3. Regular Employee sees strictly own advance records only & Mobile Web viewport (390x844) renders cards cleanly', async ({ page }) => {
    const full = buildAuthoritativeAdvanceFixture();
    const ownOnly = {
      records: full.records.filter((r) => r.employeeId === 'VRM-027'),
      summary: {
        totalRecords: 1,
        pendingReviewsCount: 0,
        approvedPendingDisbursementCount: 0,
        activeLoanAccountsCount: 1,
        closedCount: 0,
        rejectedCount: 0,
        totalOutstandingBalance: 9000,
        monthlyPayrollDeductionRun: 3000,
      },
      pagination: { page: 1, pageSize: 100, total: 1, totalPages: 1 },
    };

    await setupAdvanceSalaryApp(page, EMPLOYEE_USER, async () => {
      return { status: 200, body: { success: true, data: ownOnly } };
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    // Navigate via mobile menu or direct state check; open Advance Salary
    const menuBtn = page.getByRole('button', { name: /menu/i }).first();
    if (await menuBtn.isVisible().catch(() => false)) {
      await menuBtn.click();
    }
    const navLink = page.locator('a, button').filter({ hasText: /Advance Salary/i }).first();
    await expect(navLink).toBeVisible({ timeout: 10000 });
    await navLink.click();

    await expect(page.getByRole('heading', { name: 'My Advance Salary', exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.advance-salary-mobile-cards')).toContainText('ADV-2026-ACT01');
    await expect(page.locator('.advance-salary-mobile-cards')).not.toContainText('ADV-2026-PEND01');
    await expect(page.locator('.advance-salary-mobile-kpi')).toContainText('₹9,000.00');
  });

  test('4. Employee applies for Advance Salary on Web -> awaits backend save, surfaces server errors cleanly, and renders in both Employee & CEO views with zero overflow', async ({ page, browser }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const persistedRecords: any[] = [];
    let failFirstSubmit = true;

    const buildSummary = () => ({
      totalRecords: persistedRecords.length,
      pendingReviewsCount: persistedRecords.filter((r) => r.status === 'Pending' || r.status === 'Under Review').length,
      approvedPendingDisbursementCount: persistedRecords.filter((r) => r.status === 'Approved').length,
      activeLoanAccountsCount: persistedRecords.filter((r) => (r.status === 'Active' || r.status === 'Disbursed') && r.outstandingBalance > 0).length,
      closedCount: persistedRecords.filter((r) => r.status === 'Closed').length,
      rejectedCount: persistedRecords.filter((r) => r.status === 'Rejected').length,
      totalOutstandingBalance: persistedRecords.reduce((s, r) => s + (r.outstandingBalance || 0), 0),
      monthlyPayrollDeductionRun: 0,
    });

    await setupAdvanceSalaryApp(page, EMPLOYEE_USER, async (method, _url, body) => {
      if (method === 'POST') {
        if (failFirstSubmit) {
          failFirstSubmit = false;
          return {
            status: 400,
            body: {
              success: false,
              error: { code: 'POLICY_CHECK', message: 'Server rejected request due to policy validation' },
            },
          };
        }
        const saved = {
          ...body,
          id: body?.id || 'ADV-2026-WEB001',
          companyId: 'company-a',
          employeeId: 'VRM-027',
          employeeUuid: EMPLOYEE_USER.id,
          employeeName: 'Ahilesh K',
          department: 'DEVELOPER',
          designation: 'JUNIOR',
          basicSalary: 18000,
          eligibleLimitAmount: 18000,
          requestedAmount: Number(body?.requestedAmount || 3000),
          installmentMonths: Number(body?.installmentMonths || 1),
          monthlyDeduction: Number(body?.monthlyDeduction || 3000),
          outstandingBalance: 0,
          status: 'Pending',
          requestedDate: '2026-12-04',
          repaymentSchedule: body?.repaymentSchedule || [],
          manualRepayments: [],
          auditLogs: body?.auditLogs || [],
        };
        persistedRecords.unshift(saved);
        return { status: 201, body: { success: true, data: saved } };
      }
      return {
        status: 200,
        body: {
          success: true,
          data: {
            records: persistedRecords,
            summary: buildSummary(),
            pagination: { page: 1, pageSize: 100, total: persistedRecords.length, totalPages: 1 },
            policy: {
              id: 'POL-LOAN-001',
              policyName: 'Advance Salary',
              policyType: 'Advance Salary',
              applicableEmployees: 'ALL',
              minRepaymentMonths: 1,
              maxRepaymentMonths: 6,
              minLoanAmount: 1000,
              maxLoanAmount: 500000,
              maxSalaryPercent: 100,
              minimumEmploymentMonths: 0,
              allowPreviousPending: true,
              repaymentType: 'MONTHLY_EMI',
              deductionStart: 'NEXT_MONTH',
              requestLimit: 'ONCE_A_MONTH',
              approvalBy: 'HR_OR_CEO',
              reasonRequired: true,
              status: 'Active',
            },
          },
        },
      };
    });

    // Also serve employees & company_settings via both REST endpoints and POST /api/v1/data/proxy
    const mockEmployees = [
      {
        id: EMPLOYEE_USER.id,
        employeeId: 'VRM-027',
        employee_id: 'VRM-027',
        firstName: 'Ahilesh',
        lastName: 'K',
        first_name: 'Ahilesh',
        last_name: 'K',
        email: EMPLOYEE_USER.email,
        department: 'DEVELOPER',
        designation: 'JUNIOR',
        basicSalary: 7200,
        basic_salary: 7200,
        grossSalary: 18000,
        gross_salary: 18000,
        joiningDate: '2024-01-01',
        joining_date: '2024-01-01',
        status: 'Active',
        companyId: 'company-a',
        company_id: 'company-a',
      },
    ];
    const mockPolicySettings = [
      {
        setting_key: 'loan_policies_data',
        setting_val: [
          {
            id: 'POL-LOAN-001',
            policyName: 'Advance Salary',
            policyType: 'Advance Salary',
            applicableEmployees: 'ALL',
            minRepaymentMonths: 1,
            maxRepaymentMonths: 6,
            minLoanAmount: 1000,
            maxLoanAmount: 500000,
            maxSalaryPercent: 100,
            minimumEmploymentMonths: 0,
            allowPreviousPending: true,
            repaymentType: 'MONTHLY_EMI',
            deductionStart: 'NEXT_MONTH',
            requestLimit: 'ONCE_A_MONTH',
            approvalBy: 'HR_OR_CEO',
            reasonRequired: true,
            status: 'Active',
          },
        ],
      },
    ];

    await page.route('**/api/v1/employees**', async (route: any) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: mockEmployees }),
      });
    });

    await page.route('**/api/v1/data/**', async (route: any) => {
      const req = route.request();
      const url = req.url();
      const proxyPath = (() => {
        try {
          return String(req.postDataJSON()?.path || '');
        } catch {
          return '';
        }
      })();
      if (url.includes('company_settings') || proxyPath.includes('company_settings')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: mockPolicySettings }),
        });
        return;
      }
      if (url.includes('employees') || proxyPath.includes('employees')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: mockEmployees }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAdvanceSalaryPage(page);

    // Open Request Modal
    await page.getByRole('button', { name: /Request Advance Salary/i }).first().click();
    await expect(page.getByRole('heading', { name: /Request Advance Salary/i })).toBeVisible({ timeout: 8000 });

    const amountInput = page.locator('#advance-salary-request-form input[inputmode="numeric"]').first();
    await amountInput.fill('3000');
    const purposeInput = page.locator('#advance-salary-request-form input[placeholder*="Medical Emergency"]');
    await purposeInput.fill('Medical bill test');

    // First submit returns 400 -> modal MUST stay open and display exact error message inline (never hidden behind modal or faked as success!)
    await page.getByRole('button', { name: /Submit Advance Salary Request/i }).click();
    await expect(page.locator('[data-testid="advance-salary-submit-error"]')).toContainText('Server rejected request due to policy validation', { timeout: 8000 });
    await expect(page.getByRole('heading', { name: /Request Advance Salary/i })).toBeVisible();

    // Second submit succeeds -> modal closes and new record renders immediately in Employee's table
    await page.getByRole('button', { name: /Submit Advance Salary Request/i }).click();
    await expect(page.locator('.advance-salary-desktop-table table')).toContainText('₹3,000.00', { timeout: 10000 });
    await expect(page.locator('.advance-salary-desktop-table table')).toContainText('Pending');

    await page.screenshot({ path: 'test-results/advance-salary-employee-submitted.png', fullPage: true });

    // Now open a fresh CEO session against the exact same persistedRecords backend state
    const ceoContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const ceoPage = await ceoContext.newPage();
    ceoPage.on('pageerror', (err) => pageErrors.push(err.message));

    await setupAdvanceSalaryApp(ceoPage, CEO_USER, async () => ({
      status: 200,
      body: {
        success: true,
        data: {
          records: persistedRecords,
          summary: buildSummary(),
          pagination: { page: 1, pageSize: 100, total: persistedRecords.length, totalPages: 1 },
          policy: mockPolicySettings[0].setting_val[0],
        },
      },
    }));
    await openAdvanceSalaryPage(ceoPage);

    const kpis = ceoPage.locator('.advance-salary-desktop-kpi');
    await expect(kpis).toContainText('Pending HR/CEO Reviews');
    await expect(kpis).toContainText('1');
    const ceoTable = ceoPage.locator('.advance-salary-desktop-table table');
    await expect(ceoTable).toContainText('Ahilesh K');
    await expect(ceoTable).toContainText('₹3,000.00');
    await expect(ceoTable).toContainText('₹18,000.00');
    await expect(ceoTable).toContainText('Accept / Review');

    const overflow = await ceoPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(2);

    await ceoPage.screenshot({ path: 'test-results/advance-salary-ceo-visible.png', fullPage: true });
    await ceoContext.close();
    expect(pageErrors).toEqual([]);
  });

  test('5. Redesigned Web UI: Main table, compact Review modal & Rejected Dossier modal render cleanly with formatted timestamps and accurate labels', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const uiFixture = {
      records: [
        {
          id: 'ADV-20261204152437',
          companyId: 'company-a',
          employeeId: 'VRM-027',
          employeeName: 'Ahilesh K',
          department: 'DEVELOPER',
          designation: 'JUNIOR',
          policyId: 'POL-LOAN-001',
          policyName: 'Advance Salary',
          requestType: 'Advance Salary',
          basicSalary: 7200,
          eligibleLimitAmount: 18000,
          requestedAmount: 3000,
          approvedAmount: 0,
          disbursedAmount: 0,
          repaidAmount: 0,
          outstandingBalance: 0,
          installmentMonths: 1,
          monthlyDeduction: 3000,
          deductionStartMonth: 'Jan 2027',
          purpose: 'test',
          reasonDetails: '',
          rejectionReason: 'Request does not meet current organizational loan criteria.',
          requestedDate: '2026-12-04',
          status: 'Rejected',
          repaymentSchedule: [
            { installmentNumber: 1, periodMonth: 'Jan 2027', scheduledAmount: 3000, actualDeducted: 0, remainingBalance: 0, status: 'Pending' },
          ],
          manualRepayments: [],
          auditLogs: [
            {
              id: 'LOG-1',
              loanId: 'ADV-20261204152437',
              action: 'Loan Requested',
              performedBy: 'Ahilesh K (VRM-027)',
              performedByRole: 'Employee',
              timestamp: '2026-12-04T11:59:14.132Z',
              notes: 'Requested from BUSINZ HRMS mobile. Reason: test',
            },
            {
              id: 'LOG-2',
              loanId: 'ADV-20261204152437',
              action: 'Request Rejected by CEO',
              performedBy: 'Velmurugan M (CEO)',
              performedByRole: 'CEO',
              timestamp: '2026-12-04T12:00:51.499Z',
              newValue: 'Status: Rejected. Reason: Request does not meet current organizational loan criteria.',
            },
          ],
        },
        {
          id: 'ADV-2026-002',
          companyId: 'company-a',
          employeeId: 'VRM-043',
          employeeName: 'Vijay E',
          department: 'Production',
          designation: 'Machine Operator',
          policyId: 'POL-LOAN-001',
          policyName: 'Advance Salary',
          requestType: 'Advance Salary',
          basicSalary: 6400,
          eligibleLimitAmount: 16000,
          requestedAmount: 5000,
          approvedAmount: 5000,
          disbursedAmount: 0,
          repaidAmount: 0,
          outstandingBalance: 0,
          installmentMonths: 1,
          approvedMonths: 1,
          monthlyDeduction: 5000,
          deductionStartMonth: 'Dec 2026',
          purpose: 'Emergency Medical & Personal Expense',
          reasonDetails: '',
          requestedDate: '2026-11-26',
          status: 'Approved',
          repaymentSchedule: [],
          manualRepayments: [],
          auditLogs: [],
        },
        {
          id: 'ADV-2026-001',
          companyId: 'company-a',
          employeeId: 'VRM-004',
          employeeName: 'Parasakthi M',
          department: 'Production',
          designation: 'Machine Operator',
          policyId: 'POL-LOAN-001',
          policyName: 'Advance Salary',
          requestType: 'Advance Salary',
          basicSalary: 6400,
          eligibleLimitAmount: 16000,
          requestedAmount: 10000,
          approvedAmount: 0,
          disbursedAmount: 0,
          repaidAmount: 0,
          outstandingBalance: 0,
          installmentMonths: 6,
          monthlyDeduction: 1666.67,
          deductionStartMonth: 'Dec 2026',
          purpose: 'Emergency Medical & Personal Expense',
          reasonDetails: '',
          requestedDate: '2026-11-26',
          status: 'Pending',
          repaymentSchedule: [],
          manualRepayments: [],
          auditLogs: [],
        },
      ],
      summary: {
        totalRecords: 3,
        pendingReviewsCount: 1,
        approvedPendingDisbursementCount: 1,
        activeLoanAccountsCount: 0,
        closedCount: 0,
        rejectedCount: 1,
        totalOutstandingBalance: 0,
        monthlyPayrollDeductionRun: 0,
      },
      pagination: { page: 1, pageSize: 100, total: 3, totalPages: 1 },
    };

    await setupAdvanceSalaryApp(page, CEO_USER, async () => ({
      status: 200,
      body: { success: true, data: uiFixture },
    }));

    await page.setViewportSize({ width: 1440, height: 900 });
    await openAdvanceSalaryPage(page);

    // 1. Main table & KPIs
    await expect(page.locator('.advance-salary-desktop-table table')).toContainText('1 Mo');
    await expect(page.locator('.advance-salary-desktop-table table')).toContainText('6 Mos');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(2);
    await page.screenshot({ path: 'test-results/adv-ui-main-desktop.png', fullPage: true });

    // 2. Open compact Review modal (must NOT be 96% fullscreen by default)
    await page.getByRole('button', { name: /Accept \/ Review/i }).first().click();
    await expect(page.getByRole('heading', { name: 'Review Advance Request' })).toBeVisible();
    const reviewBox = await page.locator('.modal-content').first().boundingBox();
    expect(reviewBox).toBeTruthy();
    expect(reviewBox!.height).toBeLessThan(760);
    await page.screenshot({ path: 'test-results/adv-ui-review-modal.png' });
    await page.getByRole('button', { name: 'Close review modal' }).click();

    // 3. Open Rejected Dossier modal -> verify Requested label, clean rejected notice, IST timestamps & deduplicated role
    await page.getByRole('button', { name: 'View dossier for Ahilesh K' }).click();
    const dossier = page.locator('#printable-loan-schedule');
    await expect(dossier).toBeVisible();
    await expect(dossier).toContainText('Requested');
    await expect(dossier).not.toContainText('SANCTIONED');
    await expect(dossier).toContainText('No repayment schedule');
    await expect(dossier).not.toContainText('2026-12-04T12:00:51.499Z');
    await expect(dossier).not.toContainText('(CEO) (CEO)');
    await page.screenshot({ path: 'test-results/adv-ui-dossier-modal.png' });

    expect(pageErrors).toEqual([]);
  });
});
