import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../app/providers.dart';
import '../../../core/models/app_user.dart';
import '../../../core/models/permission_matrix.dart';
import '../../../core/storage/secure_session_store.dart';
import '../../../core/theme/app_tokens.dart';
import '../../auth/application/auth_controller.dart';
import '../../modules/presentation/module_catalog.dart';

class QuickActionTileSpec {
  const QuickActionTileSpec({
    required this.moduleKey,
    required this.label,
    required this.icon,
    required this.pastelColor,
    required this.accentColor,
  });

  final String moduleKey;
  final String label;
  final IconData icon;
  final Color pastelColor;
  final Color accentColor;
}

/// Default pinned Home Quick Action module keys per role.
List<String> defaultQuickActionKeysFor(AppUser user) {
  return switch (user.roleFamily) {
    UserRoleFamily.hr => const [
        'employees',
        'approvals',
        'attendance_log',
        'shifts',
        'tracking',
        'field_allowance',
        'assets',
        'reports',
      ],
    UserRoleFamily.accounts => const [
        'accounts_payment',
        'field_allowance',
        'petty_cash',
        'payroll',
        'advance_salary',
        'whatsapp_crm',
        'contact_scanner',
        'shifts',
      ],
    UserRoleFamily.ceo => const [
        'approvals',
        'employees',
        'attendance_log',
        'field_allowance',
        'advance_salary',
        'payroll',
        'petty_cash',
        'tracking',
      ],
    UserRoleFamily.manager || UserRoleFamily.employee => const [
        'leave',
        'tasks',
        'payroll',
        'field_allowance',
        'shifts',
        'overtime',
        'attendance_log',
        'profile',
      ],
  };
}

/// Strictly role-authorized modules that a user is allowed to pin on Home.
List<ModuleDefinition> availableQuickActionModules(
  AppUser user,
  PermissionMatrix? matrix,
) {
  final effectiveMatrix = matrix ?? PermissionMatrix.fallback(user.role);
  return modulesForUser(user, effectiveMatrix).where((item) {
    if (item.key == 'face_attendance' || item.key == 'attendance') {
      return false;
    }
    return true;
  }).toList(growable: false);
}

bool canUseQuickActionKey(
  String key,
  AppUser user,
  PermissionMatrix? matrix,
) {
  if (key == 'face_attendance' || key == 'attendance') return false;
  if (key == 'approvals' && !user.isManagement) return false;
  if (matrix != null) {
    return matrix.canAccessModule(key, user);
  }
  return PermissionMatrix.fallback(user.role).canAccessModule(key, user);
}

/// Resolves active Quick Action keys for Home, falling back cleanly to defaults
/// and always enforcing strict role permissions.
List<String> resolveActiveQuickActionKeys({
  required AppUser user,
  required PermissionMatrix? matrix,
  required List<String>? customKeys,
}) {
  final source = (customKeys != null && customKeys.isNotEmpty)
      ? customKeys
      : defaultQuickActionKeysFor(user);
  final seen = <String>{};
  final resolved = <String>[];
  for (final key in source) {
    if (seen.add(key) && canUseQuickActionKey(key, user, matrix)) {
      resolved.add(key);
    }
  }
  if (resolved.isNotEmpty) return resolved;
  return defaultQuickActionKeysFor(user)
      .where((key) => canUseQuickActionKey(key, user, matrix))
      .toList(growable: false);
}

const _quickActionPastels = <Color>[
  AppTokens.pastelMint,
  AppTokens.pastelBlue,
  AppTokens.pastelLavender,
  AppTokens.pastelAmber,
];

/// Builds a compact Home Quick Action tile specification for any module key.
QuickActionTileSpec quickActionTileFor(
  String key,
  AppUser user, {
  int index = 0,
}) {
  final pastel = _quickActionPastels[index % _quickActionPastels.length];
  return switch (key) {
    'leave' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Leave',
        icon: Icons.beach_access_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'tasks' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Tasks',
        icon: Icons.check_box_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'payroll' => QuickActionTileSpec(
        moduleKey: key,
        label: user.canViewCompanyPayroll ? 'Payroll' : 'Payslip',
        icon: user.canViewCompanyPayroll
            ? Icons.payments_outlined
            : Icons.description_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'field_allowance' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Claims',
        icon: Icons.receipt_long_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'shifts' => QuickActionTileSpec(
        moduleKey: key,
        label: user.canManageShifts ? 'Shifts' : 'My Shift',
        icon: Icons.schedule_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'overtime' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Overtime',
        icon: Icons.more_time_rounded,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'attendance_log' => QuickActionTileSpec(
        moduleKey: key,
        label: user.isCeo
            ? 'Attendance'
            : user.isHr
                ? 'Muster Log'
                : 'History',
        icon: user.isManagement
            ? Icons.event_available_outlined
            : Icons.history_rounded,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'profile' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Profile',
        icon: Icons.person_outline_rounded,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'employees' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Employees',
        icon: Icons.groups_2_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'approvals' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Approvals',
        icon: Icons.fact_check_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'holidays' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Holidays',
        icon: Icons.celebration_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'tracking' => QuickActionTileSpec(
        moduleKey: key,
        label: user.isHr ? 'Field Duties' : 'Tracking',
        icon: Icons.location_on_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'assets' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Assets',
        icon: Icons.devices_other_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'recruitment' => QuickActionTileSpec(
        moduleKey: key,
        label: (user.isCeo || user.isHr) ? 'Recruitment' : 'Referrals',
        icon: Icons.work_outline_rounded,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'accounts_payment' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Payouts',
        icon: Icons.account_balance_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'petty_cash' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Petty Cash',
        icon: Icons.account_balance_wallet_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'advance_salary' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Advances',
        icon: Icons.currency_rupee_rounded,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'whatsapp_crm' => QuickActionTileSpec(
        moduleKey: key,
        label: 'WhatsApp',
        icon: Icons.forum_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'contact_scanner' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Scanner',
        icon: Icons.document_scanner_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'reports' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Reports',
        icon: Icons.analytics_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'documents' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Documents',
        icon: Icons.folder_copy_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'notifications' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Alerts',
        icon: Icons.notifications_none_rounded,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'ceo_ot_management' => QuickActionTileSpec(
        moduleKey: key,
        label: 'OT Policy',
        icon: Icons.more_time_rounded,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'ceo_integrations' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Integrations',
        icon: Icons.hub_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'ceo_leave_settings' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Leave Rules',
        icon: Icons.event_note_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'ceo_payroll_settings' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Payroll Set.',
        icon: Icons.credit_card_outlined,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    'ceo_attendance_time' => QuickActionTileSpec(
        moduleKey: key,
        label: 'Time & GPS',
        icon: Icons.access_time_filled_rounded,
        pastelColor: pastel,
        accentColor: AppTokens.brandPrimary,
      ),
    _ => () {
        final def = definitionFor(key, user: user);
        return QuickActionTileSpec(
          moduleKey: def.key,
          label: def.title,
          icon: def.icon,
          pastelColor: pastel,
          accentColor: AppTokens.brandPrimary,
        );
      }(),
  };
}

class QuickActionsNotifier extends StateNotifier<List<String>?> {
  QuickActionsNotifier(this._store, this._storageKey) : super(null) {
    if (_storageKey.isNotEmpty) {
      _hydrate();
    }
  }

  final SecureSessionStore _store;
  final String _storageKey;

  Future<void> _hydrate() async {
    try {
      final raw = await _store.readProtectedValue(_storageKey);
      if (raw == null || raw.isEmpty || !mounted) return;
      final decoded = jsonDecode(raw);
      if (decoded is List) {
        final keys = decoded
            .map((e) => e.toString().trim())
            .where((e) => e.isNotEmpty)
            .toList(growable: false);
        if (keys.isNotEmpty && mounted) {
          state = keys;
        }
      }
    } catch (_) {
      // Safe fallback to role defaults when secure storage is unavailable (e.g. tests).
    }
  }

  Future<void> saveSelection(List<String> keys) async {
    final cleaned = <String>[];
    final seen = <String>{};
    for (final raw in keys) {
      final key = raw.trim();
      if (key.isNotEmpty && seen.add(key)) {
        cleaned.add(key);
      }
    }
    if (cleaned.isEmpty) return;
    state = cleaned;
    if (_storageKey.isEmpty) return;
    try {
      await _store.writeProtectedValue(_storageKey, jsonEncode(cleaned));
    } catch (_) {
      // Keep in-memory state if secure storage is unavailable in test environment.
    }
  }

  Future<void> resetToDefaults() async {
    state = null;
    if (_storageKey.isEmpty) return;
    try {
      await _store.deleteProtectedValue(_storageKey);
    } catch (_) {
      // Keep in-memory reset if secure storage is unavailable in test environment.
    }
  }
}

final quickActionsProvider =
    StateNotifierProvider<QuickActionsNotifier, List<String>?>((ref) {
  final userKey = ref.watch(
    authControllerProvider.select((asyncUser) {
      final user = asyncUser.value;
      if (user == null) return '';
      return 'businz_home_quick_actions_v1_${user.id}_${user.roleFamily.name}';
    }),
  );
  final store = ref.watch(secureStoreProvider);
  return QuickActionsNotifier(store, userKey);
});
