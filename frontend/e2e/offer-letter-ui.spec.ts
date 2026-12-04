import { expect, test } from '@playwright/test';
import * as path from 'path';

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

const MOCK_EMPLOYEES = [
  {
    id: 'emp-1',
    employee_id: 'VRM-001',
    employeeId: 'VRM-001',
    first_name: 'Velmurugan',
    last_name: 'M',
    firstName: 'Velmurugan',
    lastName: 'M',
    email: 'ceo@vrmstructures.in',
    phone: '9876543210',
    department: 'Management',
    designation: 'CEO',
    role: 'Super Admin',
    status: 'Active',
    joining_date: '2020-01-01',
    joiningDate: '2020-01-01',
    basic_salary: 0,
    company_id: 'company-a',
  },
  {
    id: 'emp-2',
    employee_id: 'VRM-002',
    employeeId: 'VRM-002',
    first_name: 'Manoj Raj',
    last_name: 'Selvaraj',
    firstName: 'Manoj Raj',
    lastName: 'Selvaraj',
    email: 's.mamojj@gmail.com',
    phone: '9566557489',
    department: 'SALES',
    designation: 'BDE-Manager',
    role: 'Employee',
    status: 'Active',
    joining_date: '2022-09-26',
    joiningDate: '2022-09-26',
    basic_salary: 20000,
    salary_details: { monthlyCtc: 50000, basicSalary: 20000 },
    salaryDetails: { monthlyCtc: 50000, basicSalary: 20000 },
    company_id: 'company-a',
  },
  {
    id: 'emp-10',
    employee_id: 'VRM-010',
    employeeId: 'VRM-010',
    first_name: 'Pavithra',
    last_name: 'Ravi',
    firstName: 'Pavithra',
    lastName: 'Ravi',
    email: 'pavithra@vrmstructures.in',
    phone: '9840112233',
    department: 'HR',
    designation: 'HR Manager',
    role: 'HR Manager',
    status: 'Active',
    joining_date: '2023-03-10',
    joiningDate: '2023-03-10',
    basic_salary: 18000,
    salary_details: { monthlyCtc: 45000, basicSalary: 18000 },
    salaryDetails: { monthlyCtc: 45000, basicSalary: 18000 },
    company_id: 'company-a',
  },
  {
    id: 'emp-14',
    employee_id: 'VRM-014',
    employeeId: 'VRM-014',
    first_name: 'Ajith',
    last_name: 'R',
    firstName: 'Ajith',
    lastName: 'R',
    email: 'ajith@vrmstructures.in',
    phone: '9840998877',
    department: 'Accounts',
    designation: 'Accounts Executive',
    role: 'Employee',
    status: 'Active',
    joining_date: '2024-06-01',
    joiningDate: '2024-06-01',
    basic_salary: 14000,
    salary_details: { monthlyCtc: 35000, basicSalary: 14000 },
    salaryDetails: { monthlyCtc: 35000, basicSalary: 14000 },
    company_id: 'company-a',
  },
];

test('Offer Letter Generator uses Candidate Search Bar (no dropdown) with neat clean UI', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 820 });
  const token = 'vrm_session_' + Buffer.from(JSON.stringify(CEO_USER)).toString('base64');

  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('vrm_auth_token', token);
    localStorage.setItem('vrm_hrms_token', token);
    localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
    sessionStorage.setItem('vrm_active_module', 'employees');
  }, { token, user: CEO_USER });

  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/v1/auth/me')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, user: CEO_USER }) });
      return;
    }
    if (url.includes('/api/v1/employees')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: MOCK_EMPLOYEES }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
  });
  await page.route('**/api/v1/data/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.hrms-layout')).toBeVisible({ timeout: 20000 });
  await expect(page.getByText('Manoj Raj Selvaraj').first()).toBeVisible({ timeout: 15000 });

  // Open Offer Letter Generator for Manoj Raj Selvaraj
  const manojRow = page.locator('tbody tr', { hasText: 'Manoj Raj Selvaraj' }).first();
  await manojRow.locator('button[aria-label="Generate / View Offer Letter"]').click();

  const modal = page.getByTestId('offer-letter-modal');
  await expect(modal).toBeVisible({ timeout: 10000 });

  // Confirm ZERO native <select> exists in preview mode (Candidate dropdown completely removed!)
  await expect(modal.locator('select')).toHaveCount(0);

  // Confirm top header of Page 1 ("OFFER OF EMPLOYMENT") & company letterhead are cleanly visible without clipping
  await expect(modal.getByRole('heading', { name: 'OFFER OF EMPLOYMENT' })).toBeVisible();
  await expect(modal.getByTestId('offer-selected-candidate-pill')).toContainText('Manoj Raj Selvaraj');

  // Confirm desktop toolbar keeps Candidate Search Bar, Template Pill, and Selected Candidate Pill on ONE clean horizontal row
  const searchBox = await modal.getByTestId('offer-candidate-search-input').boundingBox();
  const tplBox = await modal.getByTestId('offer-template-strip').boundingBox();
  const pillBox = await modal.getByTestId('offer-selected-candidate-pill').boundingBox();
  expect(searchBox).not.toBeNull();
  expect(tplBox).not.toBeNull();
  expect(pillBox).not.toBeNull();
  expect(Math.abs(searchBox!.y - tplBox!.y)).toBeLessThan(15);
  expect(Math.abs(searchBox!.y - pillBox!.y)).toBeLessThan(15);

  const artifactDir = 'C:/Users/ahile/.gemini/antigravity/brain/e633932c-698a-41cd-aa42-77304f1f7385';
  await page.screenshot({ path: path.join(artifactDir, 'offer-letter-clean-ui.png') });

  // Use the Candidate Search Bar to search by name & ID
  const searchInput = modal.getByTestId('offer-candidate-search-input');
  await searchInput.click();
  await expect(modal.getByTestId('offer-candidate-search-results')).toBeVisible();

  await searchInput.fill('Pavithra');
  await expect(modal.getByTestId('offer-candidate-search-results')).toContainText('Pavithra Ravi');
  await expect(modal.getByTestId('offer-candidate-search-results')).toContainText('VRM-010');
  await expect(modal.getByTestId('offer-candidate-search-results')).not.toContainText('Ajith R');

  await page.screenshot({ path: path.join(artifactDir, 'offer-letter-candidate-search.png') });

  // Select Pavithra Ravi from search results
  await modal.getByTestId('offer-candidate-search-results').getByRole('option', { name: /Pavithra Ravi/ }).click();

  // Verify popover closes, selected pill updates, and document content updates immediately
  await expect(modal.getByTestId('offer-candidate-search-results')).toBeHidden();
  await expect(modal.getByTestId('offer-selected-candidate-pill')).toContainText('Pavithra Ravi');
  await expect(modal.getByTestId('offer-selected-candidate-pill')).toContainText('VRM-010');
  await expect(modal.locator('#printable-offer-letter')).toContainText('To: Pavithra Ravi');
  await expect(modal.locator('#printable-offer-letter')).toContainText('Employee ID: VRM-010');

  // Verify search by employee code also works (e.g. VRM-014 -> Ajith R)
  await searchInput.click();
  await searchInput.fill('VRM-014');
  await expect(modal.getByTestId('offer-candidate-search-results')).toContainText('Ajith R');
  await searchInput.press('Enter');
  await expect(modal.getByTestId('offer-selected-candidate-pill')).toContainText('Ajith R');
  await expect(modal.locator('#printable-offer-letter')).toContainText('To: Ajith R');

  // Verify mobile layout has no horizontal clipping/overflow
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(modal).toBeVisible();
  await expect(modal.getByTestId('offer-candidate-search-input')).toBeVisible();
  await expect(modal.getByRole('heading', { name: 'OFFER OF EMPLOYMENT' })).toBeVisible();
  await page.screenshot({ path: path.join(artifactDir, 'offer-letter-mobile-ui.png') });
  const hasHorizontalOverflow = await modal.evaluate((el) => el.scrollWidth > el.clientWidth + 2);
  expect(hasHorizontalOverflow).toBe(false);
});
