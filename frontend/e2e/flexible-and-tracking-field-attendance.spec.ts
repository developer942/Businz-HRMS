import { expect, test, type Page } from '@playwright/test';

const OFFICE_LAT = 13.151968;
const OFFICE_LNG = 80.208605;
const FAR_LAT = 13.16471; // ~1,417m outside 300m office geofence
const FAR_LNG = 80.208605;

const NINE_VIEWPORTS = [
  { width: 320, height: 640 },
  { width: 360, height: 740 },
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
];

async function installBrowserMediaAndGeoMock(
  page: Page,
  coords: { lat: number; lng: number; accuracy: number }
) {
  await page.addInitScript(({ lat, lng, accuracy }) => {
    const mockPosition = () => ({
      coords: {
        latitude: lat,
        longitude: lng,
        accuracy,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: 0,
      },
      timestamp: Date.now(),
    });

    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (success: any) => {
          setTimeout(() => success(mockPosition()), 20);
        },
        watchPosition: (success: any) => {
          const timer = setInterval(() => success(mockPosition()), 1500);
          setTimeout(() => success(mockPosition()), 30);
          return timer;
        },
        clearWatch: (id: any) => clearInterval(id),
      },
    });

    // Mock navigator.permissions.query for geolocation
    if (navigator.permissions) {
      const origQuery = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = (desc: any) => {
        if (desc?.name === 'geolocation') {
          return Promise.resolve({ state: 'granted', onchange: null } as any);
        }
        return origQuery(desc);
      };
    }

    // Mock live camera canvas stream with periodic redraw so video.readyState reaches HAVE_CURRENT_DATA (4)
    const createFakeStream = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 480;
      const ctx = canvas.getContext('2d');
      let tick = 0;
      const draw = () => {
        if (!ctx) return;
        tick++;
        ctx.fillStyle = '#0E7490';
        ctx.fillRect(0, 0, 640, 480);
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(320, 220, 80 + (tick % 3), 0, Math.PI * 2);
        ctx.fill();
      };
      draw();
      setInterval(draw, 80);
      return (canvas as any).captureStream(15);
    };

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => createFakeStream(),
        enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'mock-cam', label: 'Front Camera' }],
      },
    });
  }, coords);
}

async function setupAttendanceSession(
  page: Page,
  opts: {
    user: Record<string, any>;
    attendanceMethod: 'Flexible' | 'Tracking Field' | 'Face Attendance';
    activeModule: 'face_attendance' | 'attendance_log';
    initialCheckedIn?: boolean;
  }
) {
  const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const trackingStartCalls: any[] = [];
  const punchCalls: any[] = [];
  let checkedIn = Boolean(opts.initialCheckedIn);
  const tripId = 'aaaa1111-1111-4111-8111-111111111111';

  const token =
    'vrm_session_' + Buffer.from(JSON.stringify(opts.user)).toString('base64');

  await page.addInitScript(
    ({ token, user, activeModule }) => {
      localStorage.clear();
      localStorage.setItem('vrm_auth_token', token);
      localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
      localStorage.setItem('vrm_active_module', activeModule);
      localStorage.setItem('vrm_active_role', user.role);
      localStorage.setItem('vrm_active_emp_id', user.employeeId);
    },
    { token, user: opts.user, activeModule: opts.activeModule }
  );

  // Deterministic offline reverse-geocoding stub (never hits live Nominatim)
  await page.route('**/nominatim.openstreetmap.org/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        display_name: 'Ambattur Industrial Estate, Chennai, Tamil Nadu, India',
        address: {
          road: 'Industrial Estate Main Road',
          suburb: 'Ambattur',
          city: 'Chennai',
          state: 'Tamil Nadu',
        },
      }),
    });
  });

  const sampleAttendanceRecords =
    opts.activeModule === 'attendance_log'
      ? [
          {
            id: 'att-rec-track-01',
            employee_id: opts.user.id,
            date: todayIso,
            shift_date: todayIso,
            check_in: `${todayIso}T04:00:00.000Z`,
            check_out: `${todayIso}T12:30:00.000Z`,
            working_hours: 8.5,
            status: 'Present',
            late_status: 'On Time',
            method: 'Face Scan',
            attendance_method_used: 'Tracking Field',
            attendanceMethod: 'Tracking Field',
            location_lat: FAR_LAT,
            location_lng: FAR_LNG,
            location_address: 'Ambattur Industrial Estate, Chennai',
            check_in_address: 'Ambattur Industrial Estate, Chennai',
            check_out_address: 'Red Hills Customer Site, Chennai',
            tracking_session_id: tripId,
            trackingSessionId: tripId,
            travelKm: 4.85,
            trackingSessionStatus: 'Completed',
            gpsQuality: 'Good GPS Data',
            in_geofence: true,
            face_verified: true,
            employees: {
              employee_id: opts.user.employeeId,
              first_name: opts.user.name.split(' ')[0],
              last_name: opts.user.name.split(' ')[1] || '',
            },
          },
        ]
      : [];

  // Catch-all stub
  await page.route('**/rest/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('attendance_records')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(sampleAttendanceRecords),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    });
  });

  await page.route('**/api/v1/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });

  await page.route('**/api/v1/data/**', async (route) => {
    const url = route.request().url();
    if (url.includes('attendance_records')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(sampleAttendanceRecords),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    });
  });

  // Simulate real-world RBAC: standard Employee role gets 403 on GET /api/v1/employees!
  await page.route('**/api/v1/employees**', async (route) => {
    if (opts.user.role === 'Employee') {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: { message: 'Forbidden' } }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });

  await page.route('**/api/v1/auth/me', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          ...opts.user,
          attendanceMethod: opts.attendanceMethod,
          canonicalAttendanceMethod:
            opts.attendanceMethod === 'Tracking Field'
              ? 'TRACKING_FIELD'
              : opts.attendanceMethod === 'Flexible'
                ? 'FLEXIBLE'
                : 'FACE_ATTENDANCE',
        },
      }),
    });
  });

  await page.route('**/api/v1/settings/geofence', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          enabled: true,
          isEnabled: true,
          officeName: 'VRM Main Plant HQ',
          latitude: OFFICE_LAT,
          longitude: OFFICE_LNG,
          centerLat: OFFICE_LAT,
          centerLng: OFFICE_LNG,
          radiusMeters: 300,
          maxAccuracyMeters: 250,
        },
      }),
    });
  });

  await page.route('**/api/v1/attendance/shift-status**', async (route) => {
    const isTrack = opts.attendanceMethod === 'Tracking Field';
    const isFlex = opts.attendanceMethod === 'Flexible';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          employeeId: opts.user.employeeId,
          state: checkedIn ? 'CHECKED_IN' : 'CHECK_IN_AVAILABLE',
          canCheckIn: !checkedIn,
          canCheckOut: checkedIn,
          shiftDate: todayIso,
          shiftStartDisplay: '09:30 AM',
          shiftEndDisplay: '06:30 PM',
          attendanceMethod: opts.attendanceMethod,
          canonicalAttendanceMethod: isTrack
            ? 'TRACKING_FIELD'
            : isFlex
              ? 'FLEXIBLE'
              : 'FACE_ATTENDANCE',
          geofenceRequired: !isTrack && !isFlex,
          allowAnyValidGps: isTrack || isFlex,
          trackingRequired: isTrack,
          activeTrackingSession:
            isTrack && checkedIn
              ? {
                  id: tripId,
                  status: 'Active',
                  trackingStatus: 'Travelling',
                  gpsStatus: 'GPS Active',
                  gpsQuality: 'Partial GPS Data',
                  totalKm: 1.4,
                  tripStartTime: new Date().toISOString(),
                  startAddress: 'Ambattur Industrial Estate, Chennai',
                  attendanceRecordId: 'att-rec-001',
                }
              : null,
          todayRecord: checkedIn
            ? {
                id: 'att-rec-001',
                employeeId: opts.user.employeeId,
                date: todayIso,
                shiftDate: todayIso,
                checkIn: '09:30',
                status: 'Present',
                lateStatus: 'On Time',
                attendanceMethod: opts.attendanceMethod,
                locationLat: FAR_LAT,
                locationLng: FAR_LNG,
                locationAddress: 'Ambattur Industrial Estate, Chennai',
                checkInLocation: 'Ambattur Industrial Estate, Chennai',
                trackingSessionId: isTrack ? tripId : undefined,
              }
            : null,
        },
      }),
    });
  });

  await page.route('**/api/v1/attendance/punch', async (route) => {
    const body = route.request().postDataJSON();
    punchCalls.push(body);
    checkedIn = body.type === 'IN';
    const isTrack = opts.attendanceMethod === 'Tracking Field';
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          id: 'att-rec-001',
          employeeId: opts.user.employeeId,
          date: todayIso,
          shiftDate: todayIso,
          checkIn: '09:30',
          checkOut: body.type === 'OUT' ? '18:00' : undefined,
          workingHours: body.type === 'OUT' ? 8.5 : 0,
          status: 'Present',
          lateStatus: 'On Time',
          method: 'Face Scan',
          attendanceMethod: opts.attendanceMethod,
          inGeofence: true,
          locationLat: body.locationLat,
          locationLng: body.locationLng,
          locationAddress: 'Ambattur Industrial Estate, Chennai',
          checkInLocation: 'Ambattur Industrial Estate, Chennai',
          checkOutLocation: body.type === 'OUT' ? 'Red Hills Site, Chennai' : undefined,
          trackingSessionId: isTrack ? tripId : undefined,
          travelKm: isTrack ? (body.type === 'OUT' ? 4.85 : 0) : undefined,
          trackingSessionStatus: isTrack ? (body.type === 'OUT' ? 'Completed' : 'Active') : undefined,
          gpsQuality: isTrack ? 'Good GPS Data' : undefined,
          trackingSession: isTrack
            ? {
                id: tripId,
                status: body.type === 'OUT' ? 'Completed' : 'Active',
                trackingStatus: body.type === 'OUT' ? 'Completed' : 'Travelling',
                gpsStatus: body.type === 'OUT' ? 'GPS Off' : 'GPS Active',
                gpsQuality: 'Good GPS Data',
                totalKm: body.type === 'OUT' ? 4.85 : 0,
                tripStartTime: new Date().toISOString(),
                startAddress: 'Ambattur Industrial Estate, Chennai',
                attendanceRecordId: 'att-rec-001',
              }
            : null,
        },
      }),
    });
  });

  await page.route('**/api/v1/tracking/trips/start', async (route) => {
    trackingStartCalls.push(route.request().postDataJSON());
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { id: tripId } }),
    });
  });

  await page.route('**/api/v1/tracking/trips**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: [
          {
            id: tripId,
            assignmentId: '',
            employeeId: opts.user.employeeId,
            employeeName: opts.user.name,
            department: opts.user.department,
            dutyType: 'Permanent Field',
            customerSiteName: 'Regular Field Duty',
            tripStartTime: `${todayIso}T04:00:00.000Z`,
            tripEndTime: `${todayIso}T12:30:00.000Z`,
            checkInTime: `${todayIso}T04:00:00.000Z`,
            checkOutTime: `${todayIso}T12:30:00.000Z`,
            startLat: FAR_LAT,
            startLng: FAR_LNG,
            startAddress: 'Ambattur Industrial Estate, Chennai',
            endLat: 13.1863,
            endLng: FAR_LNG,
            endAddress: 'Red Hills Customer Site, Chennai',
            totalKm: 4.85,
            status: 'Completed',
            isPermanentField: true,
            attendanceRecordId: 'att-rec-track-01',
            gpsQuality: 'Good GPS Data',
            gpsStatus: 'GPS Off',
            trackingStatus: 'Completed',
            locationPoints: [
              {
                id: 'lp-1',
                tripId,
                assignmentId: '',
                employeeId: opts.user.employeeId,
                recordedAt: `${todayIso}T04:00:00.000Z`,
                latitude: FAR_LAT,
                longitude: FAR_LNG,
                accuracy: 10,
                isRejected: false,
              },
              {
                id: 'lp-2',
                tripId,
                assignmentId: '',
                employeeId: opts.user.employeeId,
                recordedAt: `${todayIso}T04:02:00.000Z`,
                latitude: FAR_LAT + 0.0025,
                longitude: FAR_LNG,
                accuracy: 10,
                isRejected: false,
              },
              {
                id: 'lp-3',
                tripId,
                assignmentId: '',
                employeeId: opts.user.employeeId,
                recordedAt: `${todayIso}T04:04:00.000Z`,
                latitude: FAR_LAT + 0.005,
                longitude: FAR_LNG,
                accuracy: 10,
                isRejected: false,
              },
            ],
          },
        ],
      }),
    });
  });

  return { trackingStartCalls, punchCalls };
}

test.describe('BUSINZ HRMS — Flexible & Tracking Field Attendance Web E2E + 9-Viewport Responsiveness', () => {
  test('Flexible employee (with 403 on /employees) punches in 1,417m outside 300m office geofence with zero geofence error and zero tracking sessions', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installBrowserMediaAndGeoMock(page, {
      lat: FAR_LAT,
      lng: FAR_LNG,
      accuracy: 15,
    });
    const { trackingStartCalls, punchCalls } = await setupAttendanceSession(page, {
      user: {
        id: '22222222-2222-4222-8222-222222222002',
        employeeId: 'VRM-011',
        name: 'Flexible Worker',
        email: 'flex@businz.com',
        role: 'Employee',
        department: 'Sales',
        designation: 'Sales Executive',
        companyId: 'company-a',
        attendanceMethod: 'Flexible',
      },
      attendanceMethod: 'Flexible',
      activeModule: 'face_attendance',
    });

    await page.goto('/');
    await page.getByRole('button', { name: /Mark Attendance/i }).first().click();
    await expect(page.getByTestId('attendance-method-pill')).toContainText('Flexible', {
      timeout: 10000,
    });
    await expect(page.getByTestId('open-camera-btn')).toBeEnabled();

    await page.getByTestId('open-camera-btn').click();
    await expect(page.getByTestId('fullscreen-face-camera-modal')).toBeVisible();
    await expect(page.getByTestId('fullscreen-gps-status-pill')).toContainText('Flexible • GPS Verified', {
      timeout: 8000,
    });
    await expect(page.getByText(/Outside Allowed Attendance Area/i)).toHaveCount(0);
    await page.waitForFunction(() => {
      const v = document.querySelector('video') as HTMLVideoElement | null;
      return Boolean(v && v.videoWidth > 0 && v.readyState >= 2);
    }, { timeout: 5000 });

    await page.getByTestId('fullscreen-capture-photo-btn').click();
    await expect(page.getByTestId('fullscreen-confirm-punch-btn')).toBeVisible();
    await page.getByTestId('fullscreen-confirm-punch-btn').click();

    await expect(page.getByTestId('success-attendance-method')).toHaveText('Flexible', {
      timeout: 10000,
    });
    await expect(page.getByTestId('success-punch-in-location')).toContainText('Ambattur');
    expect(punchCalls).toHaveLength(1);
    expect(trackingStartCalls).toHaveLength(0);
  });

  test('Tracking Field Attendance Log shows Attendance Method, Travel KM, GPS Quality, and opens clean View Route modal', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await installBrowserMediaAndGeoMock(page, {
      lat: FAR_LAT,
      lng: FAR_LNG,
      accuracy: 12,
    });
    await setupAttendanceSession(page, {
      user: {
        id: '22222222-2222-4222-8222-222222222003',
        employeeId: 'VRM-008',
        name: 'Field Executive',
        email: 'field@businz.com',
        role: 'Employee',
        department: 'Dispatch',
        designation: 'Supervisor',
        companyId: 'company-a',
        attendanceMethod: 'Tracking Field',
      },
      attendanceMethod: 'Tracking Field',
      activeModule: 'attendance_log',
    });

    await page.goto('/');
    const logNavItem = page.locator('[title="Attendance Log"]').first();
    await expect(logNavItem).toBeVisible({ timeout: 10000 });
    await logNavItem.click();
    await expect(page.getByTestId('attendance-log-records-list')).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByTestId('record-attendance-method').first()).toHaveText('Tracking Field');
    await expect(page.getByTestId('record-travel-km').first()).toContainText('4.85 km');
    await expect(page.getByTestId('attendance-log-view-route-btn').first()).toBeVisible();

    await page.getByTestId('attendance-log-view-route-btn').first().click();
    await expect(page.getByText('Travel KM').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('Punch In (A)').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('Punch Out (B)').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('GPS Quality').first()).toBeVisible({ timeout: 5000 });
  });

  test('Test 10: Attendance & Full-Screen Camera stay responsive with zero horizontal overflow across all 9 required viewports', async ({
    page,
  }) => {
    await installBrowserMediaAndGeoMock(page, {
      lat: FAR_LAT,
      lng: FAR_LNG,
      accuracy: 14,
    });
    await setupAttendanceSession(page, {
      user: {
        id: '22222222-2222-4222-8222-222222222003',
        employeeId: 'VRM-008',
        name: 'Field Executive',
        email: 'field@businz.com',
        role: 'Employee',
        department: 'Dispatch',
        designation: 'Supervisor',
        companyId: 'company-a',
        attendanceMethod: 'Tracking Field',
      },
      attendanceMethod: 'Tracking Field',
      activeModule: 'face_attendance',
      initialCheckedIn: true,
    });

    await page.goto('/');
    await page.getByRole('button', { name: /Face Scan|Mark Attendance|Punch Out/i }).first().click();
    await expect(page.getByTestId('attendance-method-pill')).toBeVisible({ timeout: 10000 });

    for (const vp of NINE_VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(150);

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(
        overflow.scrollWidth,
        `Horizontal overflow detected at ${vp.width}x${vp.height}`
      ).toBeLessThanOrEqual(overflow.clientWidth + 1);

      const methodBox = await page.getByTestId('attendance-method-pill').boundingBox();
      expect(methodBox, `Method pill hidden at ${vp.width}px`).not.toBeNull();
      expect(methodBox!.x + methodBox!.width).toBeLessThanOrEqual(vp.width + 1);

      const trackingBanner = page.getByTestId('duty-tracking-status-banner');
      await expect(trackingBanner).toBeVisible();
      const bannerBox = await trackingBanner.boundingBox();
      expect(bannerBox!.x + bannerBox!.width).toBeLessThanOrEqual(vp.width + 1);

      const btnBox = await page.getByTestId('open-camera-btn').boundingBox();
      expect(btnBox, `Open Camera button hidden at ${vp.width}px`).not.toBeNull();
      expect(btnBox!.x + btnBox!.width).toBeLessThanOrEqual(vp.width + 1);
    }

    // Also verify full-screen camera overlay at the narrowest 320px viewport
    await page.setViewportSize({ width: 320, height: 640 });
    await page.getByTestId('open-camera-btn').click();
    await expect(page.getByTestId('fullscreen-face-camera-modal')).toBeVisible();
    const pillBox = await page.getByTestId('fullscreen-gps-status-pill').boundingBox();
    expect(pillBox).not.toBeNull();
    expect(pillBox!.x + pillBox!.width).toBeLessThanOrEqual(321);
    const captureBox = await page.getByTestId('fullscreen-capture-photo-btn').boundingBox();
    expect(captureBox).not.toBeNull();
    expect(captureBox!.y + captureBox!.height).toBeLessThanOrEqual(641);
  });
});
