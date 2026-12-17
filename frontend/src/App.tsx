import { ErrorBoundary } from './components/common/ErrorBoundary';
import { LocalTestBanner } from './components/common/LocalTestBanner';
import React, { Suspense, useEffect, useState } from 'react';
import { HRMSProvider, useHRMS } from './context/HRMSContext';
import { AppLayout } from './components/layout/AppLayout';
import { LoginPage } from './components/auth/LoginPage';
import { authService, clearTenantLocalStorageCaches, toAppUser } from './services/authService';
import { saasService, type WorkspaceEntitlements } from './services/saasService';
import { initGlobalKeyboardGuard } from './utils/keyboardUtils';
import type { PublicPolicyRoute } from './components/public/PublicPolicyPages';

const PublicPolicyPages = React.lazy(() =>
  import('./components/public/PublicPolicyPages').then((m) => ({ default: m.PublicPolicyPages }))
);
const SuperAdminPortal = React.lazy(() =>
  import('./components/platform/SuperAdminPortal').then((m) => ({ default: m.SuperAdminPortal }))
);
const SubscriptionExpiredView = React.lazy(() =>
  import('./components/billing/SubscriptionExpiredView').then((m) => ({ default: m.SubscriptionExpiredView }))
);
const AcceptInvitePage = React.lazy(() =>
  import('./components/auth/AcceptInvitePage').then((m) => ({ default: m.AcceptInvitePage }))
);

function resolvePublicPolicyRoute(pathname: string): PublicPolicyRoute | null {
  const clean = (pathname || '').trim().toLowerCase().replace(/\/+$/, '');
  if (clean === '/privacy-policy') return '/privacy-policy';
  if (clean === '/terms-of-service') return '/terms-of-service';
  if (clean === '/data-deletion') return '/data-deletion';
  return null;
}

const getRestoredModuleName = (): string => {
  try {
    const savedModule = window.sessionStorage?.getItem('vrm_active_module');
    if (savedModule && savedModule.trim()) {
      return savedModule.trim();
    }
  } catch {}
  return 'dashboard';
};

const AuthenticatedApp: React.FC = () => {
  const { currentUser, updateCurrentUser, setActiveModule, resetToDashboard, syncAllWithCloud } = useHRMS();
  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'anonymous'>(() => {
    const cached = authService.getCachedSessionUser(false);
    if (cached) return 'authenticated';
    const hasAnyLocal = Boolean(authService.getToken() || authService.getRefreshToken());
    return hasAnyLocal ? 'checking' : 'anonymous';
  });
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [workspaceEntitlements, setWorkspaceEntitlements] = useState<WorkspaceEntitlements | null>(null);

  useEffect(() => {
    // Install global keyboard protection across entire HRMS
    const cleanupKeyboardGuard = initGlobalKeyboardGuard();
    return () => cleanupKeyboardGuard();
  }, []);

  useEffect(() => {
    let active = true;

    const restoreSession = async () => {
      const cachedUser = authService.getCachedSessionUser(false);
      const hasAnyLocalCredential = Boolean(authService.getToken() || authService.getRefreshToken());
      const restoredModule = getRestoredModuleName();

      // Instant zero-latency boot when a valid non-expired local session exists:
      // paint the active workspace immediately and validate /auth/me + sync in parallel.
      if (cachedUser) {
        const appCached = toAppUser(cachedUser);
        updateCurrentUser(appCached);
        setActiveModule(restoredModule as any);
        setAuthState('authenticated');
        if (!appCached.isPlatformSuperAdmin) {
          void syncAllWithCloud?.();
        }
      }

      // Always verify against authoritative backend (and support silent HttpOnly cookie restore)
      try {
        const authUser = await authService.getCurrentUser();
        if (!active) return;
        const appUser = toAppUser(authUser);
        updateCurrentUser(appUser);
        setSessionNotice(null);
        if (!cachedUser) {
          setActiveModule(restoredModule as any);
          setAuthState('authenticated');
          if (!appUser.isPlatformSuperAdmin) {
            void syncAllWithCloud?.();
          }
        }
      } catch (err: any) {
        if (!active) return;
        const msg = err instanceof Error ? err.message : '';
        const isTransientUnavailable =
          err?.status === 502 ||
          err?.status === 503 ||
          err?.status === 504 ||
          /cannot connect to the database|database_unavailable|temporarily unavailable|failed to fetch|network/i.test(msg);
        // Never log out an authenticated user because of a transient database/network outage;
        // let the active page show its Retry state and recover seamlessly once connectivity returns.
        if (cachedUser && isTransientUnavailable) {
          return;
        }
        // Only display an expiry banner if the user actually had a prior session that expired/revoked
        if (hasAnyLocalCredential && msg && !/no active session/i.test(msg)) {
          setSessionNotice(msg);
        }
        setAuthState('anonymous');
      }
    };

    void restoreSession();

    // Synchronize auth state cleanly across multiple open tabs & handle genuine server revocations
    const unsubscribe = authService.subscribeSessionChanges({
      onSessionExpired: (message) => {
        if (!active) return;
        setSessionNotice(message || 'Your session has expired. Please sign in again.');
        setAuthState('anonymous');
      },
      onLoggedOutInOtherTab: () => {
        if (!active) return;
        setSessionNotice('You were signed out in another tab.');
        setAuthState('anonymous');
      },
      onSessionUpdated: () => {
        if (!active) return;
        setSessionNotice(null);
      },
    });

    // Silently re-verify session after a temporary mobile/desktop network disconnection
    const handleOnline = () => {
      if (!active || !authService.getToken()) return;
      void authService.getCurrentUser()
        .then((u) => {
          if (active && u?.email) {
            updateCurrentUser(toAppUser(u));
          }
        })
        .catch(() => {
          // Non-fatal; definitive revocations emit hrms:session-expired automatically
        });
    };
    window.addEventListener('online', handleOnline);

    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener('online', handleOnline);
    };
  }, []); // Run only once on mount to restore initial session

  useEffect(() => {
    let mounted = true;
    if (authState !== 'authenticated' || currentUser?.isPlatformSuperAdmin) {
      setWorkspaceEntitlements(null);
      return;
    }

    let inFlight = false;
    const refreshWorkspaceEntitlements = () => {
      if (!mounted || inFlight) return;
      inFlight = true;
      void saasService.getWorkspaceEntitlements()
        .then((ent) => {
          if (!mounted) return;
          setWorkspaceEntitlements(ent);
          if (ent && Array.isArray(ent.enabledModules)) {
            updateCurrentUser({
              enabledModules: ent.enabledModules,
              isGrandfathered: ent.isGrandfathered,
            });
          }
        })
        .catch(() => {
          // Ignore transient network errors; keep current entitlements without logging out
        })
        .finally(() => {
          inFlight = false;
        });
    };

    refreshWorkspaceEntitlements();

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        refreshWorkspaceEntitlements();
      }
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    const pollIntervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshWorkspaceEntitlements();
      }
    }, 120_000);

    return () => {
      mounted = false;
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.clearInterval(pollIntervalId);
    };
  }, [authState, currentUser?.companyId, currentUser?.isPlatformSuperAdmin]);

  const logout = () => {
    const prevCompanyId = currentUser?.companyId || currentUser?.company_id;
    void authService.logout();
    clearTenantLocalStorageCaches(prevCompanyId);
    setWorkspaceEntitlements(null);
    resetToDashboard?.();
    setActiveModule('dashboard');
    setSessionNotice(null);
    updateCurrentUser({
      id: '',
      name: '',
      email: '',
      role: 'Employee',
      avatar: '',
      department: '',
      designation: '',
      employeeId: '',
      companyId: undefined,
      company_id: undefined,
      isPlatformSuperAdmin: false,
      platformRole: null,
      isGrandfathered: false,
      enabledModules: [],
    });
    setAuthState('anonymous');
  };

  if (authState === 'checking') {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: '#475569' }}>
        Verifying secure session…
      </div>
    );
  }

  const isPlatformAdmin = Boolean(
    currentUser?.isPlatformSuperAdmin && currentUser?.platformRole === 'PLATFORM_SUPER_ADMIN'
  );
  const isSubscriptionBlocked = Boolean(
    authState === 'authenticated' &&
      !isPlatformAdmin &&
      !currentUser?.isGrandfathered &&
      workspaceEntitlements &&
      !workspaceEntitlements.isGrandfathered &&
      workspaceEntitlements.accessAllowed === false
  );

  if (authState === 'authenticated' && isPlatformAdmin) {
    return (
      <Suspense fallback={<div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: '#475569' }}>Loading Platform Portal…</div>}>
        <SuperAdminPortal onLogout={logout} />
      </Suspense>
    );
  }

  if (isSubscriptionBlocked) {
    return (
      <Suspense fallback={<div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: '#475569' }}>Loading Billing Status…</div>}>
        <SubscriptionExpiredView
          companyName={workspaceEntitlements?.companyName}
          statusCode={workspaceEntitlements?.subscriptionStatus}
          onLogout={logout}
        />
      </Suspense>
    );
  }

  return authState === 'authenticated' ? (
    <AppLayout onLogout={logout} />
  ) : (
    <LoginPage
      sessionNotice={sessionNotice}
      onLoginSuccess={() => {
        // Fresh login always starts from Dashboard and triggers a single authoritative sync (tenant workspaces only)
        setSessionNotice(null);
        resetToDashboard?.();
        setActiveModule('dashboard');
        setAuthState('authenticated');
        const loggedUser = authService.getCachedSessionUser(false);
        if (!loggedUser?.isPlatformSuperAdmin) {
          void syncAllWithCloud?.();
        }
      }}
    />
  );
};

export const App: React.FC = () => {
  const [publicRoute, setPublicRoute] = useState<PublicPolicyRoute | null>(() =>
    typeof window !== 'undefined' ? resolvePublicPolicyRoute(window.location.pathname) : null
  );

  const [isInviteRoute, setIsInviteRoute] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.location.pathname.replace(/\/+$/, '').toLowerCase() === '/accept-invite'
  );

  useEffect(() => {
    const syncRoute = () => {
      setPublicRoute(resolvePublicPolicyRoute(window.location.pathname));
      setIsInviteRoute(window.location.pathname.replace(/\/+$/, '').toLowerCase() === '/accept-invite');
    };
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('vrm-public-nav', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('vrm-public-nav', syncRoute);
    };
  }, []);

  if (isInviteRoute) {
    return (
      <ErrorBoundary fallbackTitle="BUSINZ Admin Invite">
        <LocalTestBanner />
        <Suspense fallback={<div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: '#475569' }}>Loading…</div>}>
          <AcceptInvitePage
            onComplete={() => {
              if (typeof window !== 'undefined') {
                window.history.pushState({}, '', '/');
                setIsInviteRoute(false);
              }
            }}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  const handlePublicNavigate = (targetPath: string) => {
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', targetPath);
      setPublicRoute(resolvePublicPolicyRoute(targetPath));
      window.dispatchEvent(new Event('vrm-public-nav'));
    }
  };

  if (publicRoute) {
    return (
      <ErrorBoundary fallbackTitle="BUSINZ HRMS Policy Page">
        <Suspense fallback={<div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: '#475569' }}>Loading…</div>}>
          <PublicPolicyPages route={publicRoute} onNavigate={handlePublicNavigate} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary fallbackTitle="HRMS Portal Recovery">
      <LocalTestBanner />
      <HRMSProvider>
        <AuthenticatedApp />
      </HRMSProvider>
    </ErrorBoundary>
  );
};

export default App;
