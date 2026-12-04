import { expect, test } from '@playwright/test';
import * as path from 'path';

const CEO_USER = {
  id: '11111111-1111-4111-8111-111111111101',
  name: 'Velmurugan M',
  email: 'ceo@vrmstructures.in',
  role: 'CEO',
  employeeId: 'VRM-001',
  department: 'Management',
  designation: 'CEO',
  company_id: 'company-a',
  companyId: 'company-a',
};

function getIstDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400 * 1000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

test('Tracking fixes: single pin per location, permanent field punch-in/out locations, and click pin to show address', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const token = 'vrm_session_' + Buffer.from(JSON.stringify(CEO_USER)).toString('base64');

  const todayIst = getIstDate(0);
  const yesterdayIst = getIstDate(-1);
  const twoDaysAgoIst = getIstDate(-2);

  const mockEmployees = [
    {
      id: 'emp-ceo',
      employee_id: 'VRM-001',
      employeeId: 'VRM-001',
      first_name: 'Velmurugan',
      last_name: 'M',
      email: 'ceo@vrmstructures.in',
      department: 'Management',
      designation: 'CEO',
      role: 'CEO',
      status: 'Active',
      attendance_method: 'Flexible',
      attendanceMethod: 'Flexible',
      company_id: 'company-a',
    },
    {
      id: 'emp-vrm-008',
      employee_id: 'VRM-008',
      employeeId: 'VRM-008',
      first_name: 'JAWAHIRULLA',
      last_name: 'M',
      email: 'jawahir@vrmstructures.in',
      department: 'SALES',
      designation: 'Supervisor',
      role: 'Employee',
      status: 'Active',
      attendance_method: 'Tracking Field',
      attendanceMethod: 'Tracking Field',
      company_id: 'company-a',
    },
    {
      id: 'emp-vrm-042',
      employee_id: 'VRM-042',
      employeeId: 'VRM-042',
      first_name: 'Dhanasekar',
      last_name: 'J',
      email: 'dhanasekar@vrmstructures.in',
      department: 'SALES',
      designation: 'SENIOR',
      role: 'Employee',
      status: 'Active',
      attendance_method: 'Tracking Field',
      attendanceMethod: 'Tracking Field',
      company_id: 'company-a',
    },
  ];

  const mockAttendance = [
    {
      id: 'att-008-today',
      employeeId: 'VRM-008',
      employeeName: 'JAWAHIRULLA M',
      date: todayIst,
      checkIn: `${todayIst}T05:27:32.817Z`,
      checkOut: null,
      checkInLat: 13.122526,
      checkInLng: 80.250776,
      checkInLocation: 'Sharma Nagar, Ward 36, Tondiarpet, Chennai, Tamil Nadu, India',
      trackingSessionId: 'trip-008-today',
      status: 'Present',
    },
    {
      id: 'att-042-today',
      employeeId: 'VRM-042',
      employeeName: 'Dhanasekar J',
      date: todayIst,
      checkIn: `${todayIst}T04:50:25.192Z`,
      checkOut: null,
      checkInLat: 13.035347,
      checkInLng: 80.161847,
      checkInLocation: 'Pillayar Koil Street, Ward 151, Zone 11 Valasaravakkam, Chennai, Tamil Nadu, India',
      trackingSessionId: 'trip-042-today',
      status: 'Present',
    },
    {
      id: 'att-008-yest',
      employeeId: 'VRM-008',
      employeeName: 'JAWAHIRULLA M',
      date: yesterdayIst,
      checkIn: `${yesterdayIst}T05:22:58.417Z`,
      checkOut: `${yesterdayIst}T17:03:10.649Z`,
      checkInLat: 13.122553,
      checkInLng: 80.251473,
      checkInLocation: 'Sharma Nagar, Ward 36, Tondiarpet, Chennai, Tamil Nadu, India',
      checkOutLat: 13.15257,
      checkOutLng: 80.20899,
      checkOutLocation: 'Nagappa Industrial Estate, Ward 25, Zone 3 Madhavaram, Chennai, Tamil Nadu, India',
      trackingSessionId: 'trip-008-yest',
      status: 'Present',
    },
  ];

  const mockTrips = [
    {
      id: 'trip-008-today',
      assignmentId: null,
      employeeId: 'VRM-008',
      employeeName: 'JAWAHIRULLA M',
      department: 'SALES',
      dutyType: 'Permanent Field',
      customerSiteName: 'Regular Field Duty',
      tripStartTime: `${todayIst}T05:27:32.817Z`,
      checkInTime: `${todayIst}T05:27:32.817Z`,
      checkOutTime: null,
      startLat: 13.122526,
      startLng: 80.250776,
      startAddress: 'Sharma Nagar, Ward 36, Tondiarpet, Chennai, Chennai Metropolitan Area, Tamil Nadu',
      totalKm: 0,
      rawPointsCount: 2,
      acceptedPointsCount: 1,
      rejectedPointsCount: 1,
      status: 'Active',
      isPermanentField: true,
      attendanceRecordId: 'att-008-today',
      gpsQuality: 'Insufficient GPS Data',
      gpsStatus: 'Offline',
      trackingStatus: 'Offline',
      lastGpsUpdate: `${todayIst}T05:27:32.817Z`,
      locationPoints: [
        {
          id: 'pt-008-1',
          tripId: 'trip-008-today',
          assignmentId: '',
          employeeId: 'VRM-008',
          recordedAt: `${todayIst}T05:27:32.817Z`,
          latitude: 13.122526,
          longitude: 80.250776,
          accuracy: 100,
          speed: 0,
          heading: 0,
          isRejected: false,
          source: 'face_punch_in',
        },
        {
          id: 'pt-008-2',
          tripId: 'trip-008-today',
          assignmentId: '',
          employeeId: 'VRM-008',
          recordedAt: `${todayIst}T05:27:33.089Z`,
          latitude: 13.1225262,
          longitude: 80.2507761,
          accuracy: 100,
          speed: 0,
          isRejected: true,
          rejectionReason: 'Duplicate GPS fix',
          source: 'browser_watch',
        },
      ],
      childVisits: [],
      createdAt: `${todayIst}T05:27:32.817Z`,
      updatedAt: `${todayIst}T05:27:32.817Z`,
    },
    {
      id: 'trip-042-today',
      assignmentId: null,
      employeeId: 'VRM-042',
      employeeName: 'Dhanasekar J',
      department: 'SALES',
      dutyType: 'Permanent Field',
      customerSiteName: 'Regular Field Duty',
      tripStartTime: `${todayIst}T04:50:25.192Z`,
      checkInTime: `${todayIst}T04:50:25.192Z`,
      checkOutTime: null,
      startLat: 13.035347,
      startLng: 80.161847,
      startAddress: 'Pillayar Koil Street, Ward 151, Zone 11 Valasaravakkam, Chennai, Tamil Nadu',
      totalKm: 0.01,
      rawPointsCount: 2,
      acceptedPointsCount: 2,
      rejectedPointsCount: 0,
      status: 'Active',
      isPermanentField: true,
      attendanceRecordId: 'att-042-today',
      gpsQuality: 'Partial GPS Data',
      gpsStatus: 'Offline',
      trackingStatus: 'Offline',
      lastGpsUpdate: `${todayIst}T04:50:31.503Z`,
      locationPoints: [
        {
          id: 'pt-042-1',
          tripId: 'trip-042-today',
          assignmentId: '',
          employeeId: 'VRM-042',
          recordedAt: `${todayIst}T04:50:25.192Z`,
          latitude: 13.035347,
          longitude: 80.161847,
          accuracy: 19,
          speed: 0,
          heading: 0,
          isRejected: false,
          source: 'face_punch_in',
        },
        {
          id: 'pt-042-2',
          tripId: 'trip-042-today',
          assignmentId: '',
          employeeId: 'VRM-042',
          recordedAt: `${todayIst}T04:50:31.503Z`,
          latitude: 13.0353604,
          longitude: 80.1617967,
          accuracy: 2.4,
          speed: 0,
          heading: 254,
          isRejected: false,
          source: 'browser_watch',
        },
      ],
      childVisits: [],
      createdAt: `${todayIst}T04:50:25.192Z`,
      updatedAt: `${todayIst}T04:50:31.503Z`,
    },
    {
      id: 'trip-008-yest',
      assignmentId: null,
      employeeId: 'VRM-008',
      employeeName: 'JAWAHIRULLA M',
      department: 'SALES',
      dutyType: 'Permanent Field',
      customerSiteName: 'Regular Field Duty',
      tripStartTime: `${yesterdayIst}T05:22:58.417Z`,
      tripEndTime: `${yesterdayIst}T17:03:10.649Z`,
      checkInTime: `${yesterdayIst}T05:22:58.417Z`,
      checkOutTime: `${yesterdayIst}T17:03:10.649Z`,
      startLat: 13.122553,
      startLng: 80.251473,
      startAddress: 'Sharma Nagar, Ward 36, Tondiarpet, Chennai, Tamil Nadu',
      endLat: 13.15257,
      endLng: 80.20899,
      endAddress: 'Nagappa Industrial Estate, Ward 25, Zone 3 Madhavaram, Chennai, Tamil Nadu',
      totalKm: 5.4,
      rawPointsCount: 3,
      acceptedPointsCount: 3,
      rejectedPointsCount: 0,
      status: 'Completed',
      isPermanentField: true,
      attendanceRecordId: 'att-008-yest',
      gpsQuality: 'Good GPS Data',
      gpsStatus: 'GPS Off',
      trackingStatus: 'Completed',
      lastGpsUpdate: `${yesterdayIst}T17:03:10.649Z`,
      locationPoints: [
        {
          id: 'pt-008-y1',
          tripId: 'trip-008-yest',
          assignmentId: '',
          employeeId: 'VRM-008',
          recordedAt: `${yesterdayIst}T05:22:58.417Z`,
          latitude: 13.122553,
          longitude: 80.251473,
          accuracy: 15,
          speed: 0,
          isRejected: false,
          source: 'face_punch_in',
        },
        {
          id: 'pt-008-y2',
          tripId: 'trip-008-yest',
          assignmentId: '',
          employeeId: 'VRM-008',
          recordedAt: `${yesterdayIst}T17:03:10.649Z`,
          latitude: 13.15257,
          longitude: 80.20899,
          accuracy: 15,
          speed: 0,
          isRejected: false,
          source: 'face_punch_out',
        },
      ],
      childVisits: [],
      createdAt: `${yesterdayIst}T05:22:58.417Z`,
      updatedAt: `${yesterdayIst}T17:03:10.649Z`,
    },
    {
      id: 'trip-042-same',
      assignmentId: null,
      employeeId: 'VRM-042',
      employeeName: 'Dhanasekar J',
      department: 'SALES',
      dutyType: 'Permanent Field',
      customerSiteName: 'Regular Field Duty',
      tripStartTime: `${twoDaysAgoIst}T05:44:16.378Z`,
      tripEndTime: `${twoDaysAgoIst}T13:49:26.993Z`,
      checkInTime: `${twoDaysAgoIst}T05:44:16.378Z`,
      checkOutTime: `${twoDaysAgoIst}T13:49:26.993Z`,
      startLat: 13.035194,
      startLng: 80.161633,
      startAddress: 'Ward 151, Zone 11 Valasaravakkam, Chennai, Tamil Nadu',
      endLat: 13.035285,
      endLng: 80.161674,
      endAddress: 'Pillayar Koil Street, Ward 151, Zone 11 Valasaravakkam, Chennai, Tamil Nadu',
      totalKm: 0.08,
      rawPointsCount: 2,
      acceptedPointsCount: 2,
      rejectedPointsCount: 0,
      status: 'Completed',
      isPermanentField: true,
      gpsQuality: 'Good GPS Data',
      gpsStatus: 'GPS Off',
      trackingStatus: 'Completed',
      lastGpsUpdate: `${twoDaysAgoIst}T13:49:26.993Z`,
      locationPoints: [
        {
          id: 'pt-042-s1',
          tripId: 'trip-042-same',
          assignmentId: '',
          employeeId: 'VRM-042',
          recordedAt: `${twoDaysAgoIst}T05:44:16.378Z`,
          latitude: 13.035194,
          longitude: 80.161633,
          accuracy: 10,
          speed: 0,
          isRejected: false,
          source: 'face_punch_in',
        },
        {
          id: 'pt-042-s2',
          tripId: 'trip-042-same',
          assignmentId: '',
          employeeId: 'VRM-042',
          recordedAt: `${twoDaysAgoIst}T13:49:26.993Z`,
          latitude: 13.035285,
          longitude: 80.161674,
          accuracy: 5,
          speed: 0,
          isRejected: false,
          source: 'face_punch_out',
        },
      ],
      childVisits: [],
      createdAt: `${twoDaysAgoIst}T05:44:16.378Z`,
      updatedAt: `${twoDaysAgoIst}T13:49:26.993Z`,
    },
  ];

  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('vrm_auth_token', token);
    localStorage.setItem('vrm_hrms_token', token);
    localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
    sessionStorage.setItem('vrm_active_module', 'tracking');
  }, { token, user: CEO_USER });

  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/v1/auth/me')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, user: CEO_USER }) });
      return;
    }
    if (url.includes('/api/v1/employees')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: mockEmployees }) });
      return;
    }
    if (url.includes('/api/v1/attendance')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: mockAttendance }) });
      return;
    }
    if (url.includes('/api/v1/tracking/trips')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: mockTrips }) });
      return;
    }
    if (url.includes('/api/v1/tracking/assignments')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
      return;
    }
    if (url.includes('/api/v1/tracking/alerts')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
      return;
    }
    if (url.includes('/api/v1/tracking/reverse-geocode')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { address: 'Sharma Nagar, Ward 36, Tondiarpet, Chennai, Tamil Nadu' },
        }),
      });
      return;
    }
    if (url.includes('/api/v1/data/employees')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockEmployees) });
      return;
    }
    if (url.includes('/api/v1/data/attendance_records')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockAttendance) });
      return;
    }
    if (url.includes('/api/v1/data/')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
  });

  await page.route('**/rest/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  // Avoid slow external tile/OSRM/Nominatim delays in headless test
  await page.route('**/*openstreetmap.org/**', async (route) => {
    if (route.request().url().includes('nominatim')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ display_name: 'Sharma Nagar, Ward 36, Tondiarpet, Chennai' }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('') });
  });
  await page.route('**/*osrm.org/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 'NoMatch' }) });
  });

  const artifactDir = 'C:/Users/ahile/.gemini/antigravity/brain/e633932c-698a-41cd-aa42-77304f1f7385';

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText("Today's Field Employees")).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(400);

  // 1. OVERVIEW TAB: Verify Permanent Field employees show real street addresses instead of "Regular Field Duty"
  await expect(page.getByText('Sharma Nagar, Ward 36, Tondiarpet').first()).toBeVisible();
  await expect(page.getByText('Pillayar Koil Street, Ward 151, Zone 11 Valasaravakkam').first()).toBeVisible();
  await page.screenshot({ path: path.join(artifactDir, 'tracking-overview-fixed.png'), fullPage: false });

  // 2. ROUTE MODAL (Active 1-point session — JAWAHIRULLA M): Verify EXACTLY 1 marker pin (no stacked 2nd pin!) & click pin shows address
  const jawahirRow = page.locator('tbody tr').filter({ hasText: 'JAWAHIRULLA M' }).first();
  await jawahirRow.getByRole('button', { name: 'View' }).click();
  await expect(page.getByText('Punch In Location (A)')).toBeVisible();
  await expect(page.getByText('Current Live Location')).toBeVisible();
  await page.waitForTimeout(400);

  const activeModalPins = page.locator('.vrm-tracking-map-marker');
  await expect(activeModalPins).toHaveCount(1);

  // Click the single pin/arrow to verify popup displays location address!
  await activeModalPins.first().click({ force: true });
  await expect(page.locator('.leaflet-popup-content')).toBeVisible();
  await expect(page.locator('.leaflet-popup-content')).toContainText('Sharma Nagar, Ward 36, Tondiarpet');
  await page.screenshot({ path: path.join(artifactDir, 'tracking-modal-single-pin-popup.png'), fullPage: false });

  await page.getByRole('button', { name: 'Close' }).last().click();

  // 3. TRAVEL HISTORY TAB: Verify Permanent Field rows display BOTH Punch In & Punch Out addresses
  await page.getByRole('button', { name: 'Travel History' }).click();
  await expect(page.getByText('Field Travel History & Route Audit')).toBeVisible();
  await page.waitForTimeout(350);

  await expect(page.getByText('Nagappa Industrial Estate, Ward 25').first()).toBeVisible();
  await page.screenshot({ path: path.join(artifactDir, 'tracking-history-punch-locations.png'), fullPage: false });

  // Open same-location completed session (Dhanasekar J twoDaysAgoIst) -> Verify 1 combined A·B pin (NOT 2 stacked pins!)
  const sameSpotRow = page.locator('tbody tr').filter({ hasText: 'Dhanasekar J' }).filter({ hasText: 'Completed' }).first();
  await sameSpotRow.getByRole('button', { name: 'View Route' }).click();
  await page.waitForTimeout(400);

  const combinedPins = page.locator('.vrm-tracking-map-marker');
  await expect(combinedPins).toHaveCount(1);
  await combinedPins.first().click({ force: true });
  await expect(page.locator('.leaflet-popup-content')).toContainText('Punch In (A)');
  await expect(page.locator('.leaflet-popup-content')).toContainText('Punch Out (B)');
  await expect(page.locator('.leaflet-popup-content')).toContainText('Valasaravakkam');
  await page.screenshot({ path: path.join(artifactDir, 'tracking-modal-combined-ab-pin.png'), fullPage: false });
  await page.getByRole('button', { name: 'Close' }).last().click();

  // 4. LIVE TRACKING TAB: Verify single clean pin pointer (no upward north triangle) + clicking pin opens address popup & stays open!
  await page.getByRole('button', { name: 'Live Tracking' }).click();
  await expect(page.getByText('Live Field Staff Tracking')).toBeVisible();
  await page.waitForTimeout(450);

  const livePins = page.locator('.vrm-tracking-map-marker');
  await expect(livePins).toHaveCount(2);

  // Verify NO pin has a spurious upward north heading triangle (border-bottom triangle) when stationary
  const hasSpuriousNorthArrow = await livePins.evaluateAll((els) =>
    els.some((el) => el.innerHTML.includes('border-bottom: 8px solid') || el.innerHTML.includes('border-bottom: 9px solid'))
  );
  expect(hasSpuriousNorthArrow).toBe(false);

  // Click Dhanasekar J pin on map -> selects employee, renders 1 pin (NO duplicate green A stacked!), popup shows street address!
  await livePins.nth(1).click({ force: true });
  await page.waitForTimeout(350);
  await expect(page.locator('.vrm-tracking-map-marker')).toHaveCount(1);
  await expect(page.locator('.leaflet-popup-content')).toBeVisible();
  await expect(page.locator('.leaflet-popup-content')).toContainText('Pillayar Koil Street, Ward 151');
  await page.screenshot({ path: path.join(artifactDir, 'tracking-live-pin-popup.png'), fullPage: false });
});
