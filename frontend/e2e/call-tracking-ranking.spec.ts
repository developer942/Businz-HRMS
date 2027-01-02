import { expect, test } from '@playwright/test';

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
  isGrandfathered: true,
  enabledModules: ['dashboard', 'employees', 'attendance', 'call_tracking'],
};

const SUMMARY_RESPONSE = {
  success: true,
  data: {
    dateFrom: '2026-12-01',
    dateTo: '2026-12-31',
    kpis: {
      totalCalls: 12,
      incomingCalls: 4,
      outgoingCalls: 6,
      missedCalls: 2,
      rejectedCalls: 0,
      connectedCalls: 10,
      totalTalkTimeSeconds: 1840,
      avgDurationSeconds: 184,
      uniqueNumbersCalled: 8,
    },
    callsPerDay: [
      {
        date: '2026-12-31',
        label: '31 Dec',
        total: 12,
        incoming: 4,
        outgoing: 6,
        missed: 2,
        rejected: 0,
        connected: 10,
        talkTimeSeconds: 1840,
      },
    ],
    callsPerHour: [
      {
        hour: 10,
        label: '10 AM',
        total: 12,
        incoming: 4,
        outgoing: 6,
        missed: 2,
      },
    ],
    employeeComparison: [
      {
        employeeId: 'emp-1',
        employeeCode: 'VRM-011',
        employeeName: 'Sanjay Kumar',
        department: 'Sales',
        totalCalls: 12,
        incomingCalls: 4,
        outgoingCalls: 6,
        missedCalls: 2,
        connectedCalls: 10,
        talkTimeSeconds: 1840,
        avgDurationSeconds: 184,
        dailyTarget: 20,
        periodTarget: 20,
        targetAchievementPct: 50,
        lastSyncAt: '2026-12-31T05:30:00.000Z',
        syncStale24h: false,
      },
    ],
    missedNotCalledBack: [],
    staleDevices: [],
    trackingOffPeriods: [],
    settings: {
      companyId: 'company-a',
      workingStartTime: '09:00',
      workingEndTime: '18:30',
      workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      dailyCallTarget: 20,
      retentionDays: 180,
      autoDeleteEnabled: false,
    },
  },
  meta: {
    scope: 'all',
    canManageSettings: true,
    canExport: true,
  },
};

function setupBaseRoutes(
  page: import('@playwright/test').Page,
  options: {
    getRankingSettingsHandler: () => { status: number; body: Record<string, unknown> };
    onRankingSettingsPut?: (payload: Record<string, unknown>) => Record<string, unknown>;
    getRankingHandler: (url: string) => { status: number; body: Record<string, unknown> };
  }
) {
  return page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = req.url();
    const method = req.method();

    if (url.includes('/api/v1/auth/me')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, user: CEO_USER }),
      });
      return;
    }

    if (url.includes('/workspace/entitlements')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            companyId: 'company-a',
            companyName: 'VRM Structures',
            isGrandfathered: true,
            planCode: 'enterprise',
            planName: 'Enterprise',
            accessAllowed: true,
            subscriptionStatus: 'active',
            inGracePeriod: false,
            daysRemaining: null,
            trialStartAt: null,
            trialEndAt: null,
            currentPeriodStart: null,
            currentPeriodEnd: null,
            gracePeriodDays: 7,
            employeeUsage: {
              activeCount: 10,
              maxEmployees: null,
              remainingSlots: null,
              atOrAboveLimit: false,
            },
            enabledModules: ['dashboard', 'employees', 'attendance', 'call_tracking'],
          },
        }),
      });
      return;
    }

    if (url.includes('/api/v1/call-tracking/summary')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SUMMARY_RESPONSE),
      });
      return;
    }

    if (url.includes('/api/v1/call-tracking/retention-preview')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            retentionDays: 180,
            autoDeleteEnabled: false,
            totalWouldDeleteCallLogs: 0,
            totalWouldDeleteCallNotes: 0,
          },
        }),
      });
      return;
    }

    if (url.includes('/api/v1/call-tracking/daily-report/settings')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            companyId: 'company-a',
            notifyEnabled: false,
            emailEnabled: false,
            sendTimeIst: '19:00',
            updatedByName: null,
            updatedAt: null,
          },
        }),
      });
      return;
    }

    if (url.includes('/api/v1/call-tracking/daily-report/runs')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      });
      return;
    }

    if (url.includes('/api/v1/call-tracking/recordings/settings')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            settings: {
              companyId: 'company-a',
              enabled: false,
              wifiOnlyDefault: true,
              retentionDays: 30,
              autoDeleteEnabled: false,
              maxFileSizeMb: 25,
              updatedByName: null,
              updatedAt: null,
            },
            storage: {
              totalRecordings: 0,
              totalStorageBytes: 0,
              totalStorageMb: 0,
              retentionPreview: {
                autoDeleteEnabled: false,
                mode: 'DRY_RUN_ONLY',
                retentionDays: 30,
                cutoffUtc: '2026-12-01T00:00:00.000Z',
                wouldDeleteRecordings: 0,
                wouldFreeBytes: 0,
              },
            },
          },
        }),
      });
      return;
    }

    if (url.includes('/api/v1/call-tracking/ranking/settings')) {
      if (method === 'PUT') {
        const body = req.postDataJSON() as Record<string, unknown>;
        const next = options.onRankingSettingsPut ? options.onRankingSettingsPut(body) : body;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: next }),
        });
        return;
      }
      const res = options.getRankingSettingsHandler();
      await route.fulfill({
        status: res.status,
        contentType: 'application/json',
        body: JSON.stringify(res.body),
      });
      return;
    }

    if (/\/api\/v1\/call-tracking\/ranking(\?|$)/.test(url)) {
      const res = options.getRankingHandler(url);
      await route.fulfill({
        status: res.status,
        contentType: 'application/json',
        body: JSON.stringify(res.body),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });
}

test.describe('Call Tracking — Top Caller Ranking Settings & Top Callers Tab', () => {
  test('loads Top Caller Ranking settings once (no infinite loop), supports error + Retry, and opens Top Callers tab cleanly', async ({
    page,
  }) => {
    const token = 'vrm_session_' + Buffer.from(JSON.stringify(CEO_USER)).toString('base64');
    await page.addInitScript(
      ({ authToken, user }) => {
        localStorage.setItem('vrm_auth_token', authToken);
        localStorage.setItem('vrm_hrms_token', authToken);
        localStorage.setItem('vrm_hrms_current_user', JSON.stringify(user));
        sessionStorage.setItem('vrm_active_module', 'call_tracking');
      },
      { authToken: token, user: CEO_USER }
    );

    let rankingSettingsState = {
      companyId: 'company-a',
      enabled: false,
      minDurationSeconds: 10,
      excludeRepeatSameDay: true,
      employeeVisibility: 'own_only',
      updatedByName: null as string | null,
      updatedAt: null as string | null,
    };

    let rankingSettingsGetCount = 0;
    let failRankingSettings = false;

    await setupBaseRoutes(page, {
      getRankingSettingsHandler: () => {
        rankingSettingsGetCount += 1;
        if (failRankingSettings) {
          return {
            status: 500,
            body: {
              success: false,
              error: {
                code: 'RANKING_SETTINGS_TEMP_ERROR',
                message: 'Temporary ranking settings error.',
              },
            },
          };
        }
        return {
          status: 200,
          body: {
            success: true,
            data: { ...rankingSettingsState },
            meta: { canManageSettings: true },
          },
        };
      },
      onRankingSettingsPut: (payload) => {
        rankingSettingsState = {
          ...rankingSettingsState,
          enabled: Boolean(payload.enabled),
          minDurationSeconds: Number(payload.minDurationSeconds ?? 10),
          excludeRepeatSameDay: Boolean(payload.excludeRepeatSameDay),
          employeeVisibility: String(payload.employeeVisibility || 'own_only'),
          updatedByName: 'Velmurugan M',
          updatedAt: '2026-12-31T06:00:00.000Z',
        };
        return { ...rankingSettingsState };
      },
      getRankingHandler: (url) => {
        const parsed = new URL(url);
        const period = parsed.searchParams.get('period') || 'today';
        const sortBy = parsed.searchParams.get('sortBy') || 'connected_calls';
        return {
          status: 200,
          body: {
            success: true,
            data: {
              enabled: rankingSettingsState.enabled,
              period,
              dateFrom: '2026-12-31',
              dateTo: '2026-12-31',
              dateFromDisplay: '31-12-2026',
              dateToDisplay: '31-12-2026',
              workingDaysInPeriod: 1,
              dailyTarget: 20,
              periodTarget: 20,
              sortBy,
              visibilityMode: 'company_full',
              settings: { ...rankingSettingsState },
              filterStats: {
                minDurationSeconds: rankingSettingsState.minDurationSeconds,
                excludeRepeatSameDay: rankingSettingsState.excludeRepeatSameDay,
                totalQualifiedCalls: rankingSettingsState.enabled ? 10 : 0,
                totalExcludedShortCalls: rankingSettingsState.enabled ? 2 : 0,
                totalExcludedRepeatCalls: rankingSettingsState.enabled ? 1 : 0,
              },
              totalRanked: rankingSettingsState.enabled ? 1 : 0,
              myRank: null,
              rankings: rankingSettingsState.enabled
                ? [
                    {
                      rank: 1,
                      employeeId: 'emp-1',
                      employeeCode: 'VRM-011',
                      employeeName: 'Sanjay Kumar',
                      department: 'Sales',
                      connectedCalls: 10,
                      talkTimeSeconds: 1840,
                      talkTimeFormatted: '30m 40s',
                      periodTarget: 20,
                      targetAchievementPct: 50,
                      rawConnectedCalls: 13,
                      excludedShortCalls: 2,
                      excludedRepeatCalls: 1,
                      isCurrentUser: false,
                    },
                  ]
                : [],
            },
          },
        };
      },
    });

    await page.goto('/');

    // 1. Open Call Tracking > Settings and verify all 3 sub-settings cards load with NO infinite loop
    const settingsTab = page.getByRole('tab', { name: /Settings/i });
    await expect(settingsTab).toBeVisible();
    await settingsTab.click();

    await expect(page.getByTestId('ct-daily-report-panel')).toBeVisible();
    await expect(page.getByTestId('ct-ranking-settings-panel')).toBeVisible();
    await expect(page.getByTestId('ct-recording-settings-card')).toBeVisible();
    await expect(page.getByTestId('ct-ranking-settings-loading')).toHaveCount(0);

    // Wait 1.2s and prove ranking settings API is NOT looping (was firing 15-20x/sec before!)
    const countRightAfterLoad = rankingSettingsGetCount;
    await page.waitForTimeout(1200);
    expect(rankingSettingsGetCount).toBe(countRightAfterLoad);

    // 2. Verify Top Callers tab opens cleanly while ranking is OFF
    await page.getByTestId('ct-ranking-tab').click();
    await expect(page.getByTestId('ct-ranking-disabled')).toBeVisible();
    await expect(page.getByText('Top Caller Ranking is currently OFF')).toBeVisible();

    // 3. Verify error UI + Retry button when ranking settings API fails
    failRankingSettings = true;
    await page.getByRole('button', { name: /Open Ranking Settings/i }).click();
    await expect(page.getByTestId('ct-ranking-settings-error')).toBeVisible();
    await expect(page.getByText('Temporary ranking settings error.')).toBeVisible();
    await expect(page.getByTestId('ct-ranking-settings-loading')).toHaveCount(0);

    // Click Retry -> recovers and shows the form
    failRankingSettings = false;
    await page.getByTestId('ct-ranking-settings-retry-btn').click();
    await expect(page.getByTestId('ct-ranking-settings-panel')).toBeVisible();

    // 4. Enable Top Caller Ranking, save, and confirm Top Callers leaderboard opens cleanly
    const enableSwitch = page.locator('label[aria-label="Enable Top Caller Ranking"]');
    await enableSwitch.scrollIntoViewIfNeeded();
    await enableSwitch.click();
    await expect(page.getByTestId('ct-ranking-enable-toggle')).toBeChecked();
    await page.getByTestId('ct-ranking-save-btn').click();
    await expect(page.getByText('Top Caller Ranking settings saved.')).toBeVisible();

    await page.getByTestId('ct-ranking-tab').click();
    await expect(page.getByTestId('ct-ranking-panel')).toBeVisible();
    await expect(page.getByTestId('ct-ranking-table-card')).toBeVisible();
    await expect(page.getByTestId('ct-ranking-table-card').getByText('Sanjay Kumar')).toBeVisible();

    // Switch period & sort tabs on Top Callers
    await page.getByTestId('ct-ranking-period-month').click();
    await page.getByTestId('ct-ranking-sort-talk_time').click();
    await expect(page.getByTestId('ct-ranking-panel')).toBeVisible();
  });
});
