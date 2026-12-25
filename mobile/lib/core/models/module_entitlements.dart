import 'app_user.dart';

/// Canonical message displayed across Web, Backend, and Mobile when a module is
/// turned off for the user's company plan or entitlement configuration.
const String kModuleNotInPlanMessage = 'This module is not in your plan';

/// Maps a mobile UI route / tile / feature key to the canonical server
/// `modules_catalog` key(s) returned in `enabledModules` by `/auth/login`,
/// `/auth/me`, `/auth/refresh`, and `/saas/workspace/entitlements`.
///
/// IMPORTANT: This file NEVER hardcodes which modules are enabled for any plan
/// or company. It only translates UI route aliases to the exact server module
/// keys so Mobile and Web enforce the exact same server entitlement list.
List<String> serverModuleKeysForMobile(String mobileKey) {
  final normalized = mobileKey.trim().toLowerCase();
  if (normalized.isEmpty) return const <String>[];
  return switch (normalized) {
    'home' || 'dashboard' => const ['dashboard'],
    'employees' => const ['employees'],
    'documents' => const ['employees'],
    'face_attendance' => const ['face_attendance'],
    'attendance' => const ['attendance', 'face_attendance'],
    'attendance_log' => const ['attendance_log'],
    'attendance_report' => const ['attendance'],
    'reports' => const ['attendance', 'reports'],
    'leave' || 'leaves' => const ['leave'],
    'holidays' => const ['leave', 'attendance', 'attendance_log', 'shift'],
    'shift' || 'shifts' => const ['shift'],
    'overtime' => const ['overtime'],
    'tasks' => const ['tasks'],
    'tracking' || 'gps_tracking' || 'site_visit' => const ['tracking'],
    'call_tracking' => const ['call_tracking'],
    'assets' => const ['assets'],
    'recruitment' || 'referral' || 'referrals' => const ['recruitment'],
    'performance' => const ['performance'],
    'accounts_payment' => const ['accounts_payment'],
    'field_allowance' || 'expenses' || 'finance_claims' || 'finance' =>
      const ['finance_claims'],
    'petty_cash' => const ['petty_cash'],
    'payroll' => const ['payroll'],
    'advance_salary' => const ['advance_salary'],
    'whatsapp_crm' => const ['whatsapp_crm'],
    'contact_scanner' || 'customer_data' => const ['customer_data'],
    'ai_chatbot' || 'chatbot' => const ['ai_chatbot'],
    'notifications' => const ['notifications'],
    'settings' || 'organization' => const ['settings'],
    'approvals' => const [
        'leave',
        'finance_claims',
        'shift',
        'petty_cash',
        'advance_salary',
      ],
    _ => [normalized],
  };
}

/// Modules that are strictly opt-in (OFF by default even for legacy/grandfathered
/// workspaces such as VRM Structures) and appear ONLY when explicitly enabled in
/// `enabledModules` by Super Admin.
const Set<String> kOptInMobileModules = <String>{
  'call_tracking',
};

/// Evaluates whether [mobileKey] is enabled for [user]'s company based strictly
/// on the authoritative `enabledModules` list fetched from the server (or the
/// company's last persisted offline snapshot).
///
/// Rules:
/// - `profile` and `my_plan` are always reachable for account/subscription info.
/// - Opt-in modules (`call_tracking`) require explicit inclusion in `enabledModules`
///   even for grandfathered companies (never turned on implicitly).
/// - Grandfathered VRM (`company-a`) retains all current modules untouched.
/// - Non-grandfathered companies FAIL CLOSED: an empty/missing list NEVER
///   unlocks optional modules by mistake.
bool isMobileModuleEnabledForUser(String mobileKey, AppUser user) {
  final key = mobileKey.trim().toLowerCase();
  if (key.isEmpty) return false;
  if (key == 'profile' || key == 'my_plan') return true;

  final enabledSet = user.enabledModules
      .map((m) => m.trim().toLowerCase())
      .where((m) => m.isNotEmpty)
      .toSet();

  if (kOptInMobileModules.contains(key)) {
    return enabledSet.contains(key);
  }

  if (user.effectiveGrandfathered) return true;

  // Fail closed when offline with no cached server list for a non-grandfathered company.
  // Keep Home shell (`dashboard`) reachable so the user can pull-to-refresh or log out.
  if (enabledSet.isEmpty) {
    return key == 'dashboard' || key == 'home';
  }

  // CEO policy screens depend on BOTH Settings and the underlying domain module.
  switch (key) {
    case 'ceo_ot_management':
      return enabledSet.contains('settings') && enabledSet.contains('overtime');
    case 'ceo_leave_settings':
      return enabledSet.contains('settings') && enabledSet.contains('leave');
    case 'ceo_payroll_settings':
      return enabledSet.contains('settings') && enabledSet.contains('payroll');
    case 'ceo_attendance_time':
      return enabledSet.contains('settings') &&
          (enabledSet.contains('face_attendance') ||
              enabledSet.contains('attendance_log') ||
              enabledSet.contains('attendance') ||
              enabledSet.contains('shift'));
  }

  final requiredKeys = serverModuleKeysForMobile(key);
  if (requiredKeys.isEmpty) return false;
  return requiredKeys.any(enabledSet.contains);
}
