import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollCacheExtent;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../app/providers.dart';
import '../../../core/models/permission_matrix.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../../core/widgets/businz_design_system.dart';
import '../../auth/application/auth_controller.dart';
import 'module_catalog.dart';

class MoreScreen extends ConsumerStatefulWidget {
  const MoreScreen({super.key});

  @override
  ConsumerState<MoreScreen> createState() => _MoreScreenState();
}

class _MoreScreenState extends ConsumerState<MoreScreen> {
  String _query = '';

  static (Color pastel, Color accent) _paletteForSection(
          ModuleSection section) =>
      switch (section) {
        ModuleSection.ceoSettings => (
            AppTokens.pastelMint,
            AppTokens.brandPrimary
          ),
        ModuleSection.organization => (
            AppTokens.pastelBlue,
            AppTokens.brandPrimary
          ),
        ModuleSection.timeAndAttendance => (
            AppTokens.pastelMint,
            AppTokens.brandPrimary
          ),
        ModuleSection.workflowAndOps => (
            AppTokens.pastelLavender,
            AppTokens.brandPrimary
          ),
        ModuleSection.financeAndPayroll => (
            AppTokens.pastelAmber,
            AppTokens.brandPrimary
          ),
        ModuleSection.workspaceAndReports => (
            AppTokens.pastelBlue,
            AppTokens.brandDeep
          ),
        ModuleSection.account => (AppTokens.pastelMint, AppTokens.brandPrimary),
      };

  @override
  Widget build(BuildContext context) {
    final permissions = ref.watch(permissionProvider);
    final user = ref.watch(authControllerProvider).value;
    if (user == null) {
      return const BusinzLoadingSkeleton(itemCount: 6, height: 68);
    }
    final scheme = Theme.of(context).colorScheme;

    // Render immediately with role-safe fallback permissions so switching to More
    // never flashes a loading skeleton while server RBAC finishes hydrating.
    final matrix = permissions.value ?? PermissionMatrix.fallback(user.role);
    final allowedModules = modulesForUser(user, matrix);
    final q = _query.trim().toLowerCase();
    final filtered = q.isEmpty
        ? allowedModules
        : allowedModules.where((item) {
            return item.resolveTitle(user).toLowerCase().contains(q) ||
                item.resolveSubtitle(user).toLowerCase().contains(q) ||
                item.section.label.toLowerCase().contains(q);
          }).toList(growable: false);

    final grouped = <ModuleSection, List<ModuleDefinition>>{};
    for (final item in filtered) {
      grouped.putIfAbsent(item.section, () => []).add(item);
    }

    return RefreshIndicator(
      onRefresh: () async {
        await ref
            .read(authControllerProvider.notifier)
            .refreshEntitlements(force: true);
        ref.invalidate(permissionProvider);
      },
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        scrollCacheExtent: const ScrollCacheExtent.pixels(500),
        padding: const EdgeInsets.fromLTRB(
          16,
          10,
          16,
          AppTokens.floatingNavClearance + 20,
        ),
        children: [
          // Crisp Glossy Profile Hero Card (zero scrolling BackdropFilter jank)
          BusinzGlossCard(
            blur: false,
            borderRadius: AppTokens.radiusCardLg,
            glossStrength: 1.1,
            onTap: () => GoRouter.maybeOf(context)?.push('/module/profile'),
            padding: const EdgeInsets.all(16),
            child: Row(
              children: [
                Container(
                  padding: const EdgeInsets.all(2.5),
                  decoration: const BoxDecoration(
                    shape: BoxShape.circle,
                    gradient: LinearGradient(
                      colors: AppTokens.glossyBrandGradient,
                      begin: Alignment.topLeft,
                      end: Alignment.bottomRight,
                    ),
                  ),
                  child: CircleAvatar(
                    radius: 26,
                    backgroundColor: scheme.primaryContainer,
                    child: Text(
                      initialsOf(user.name),
                      style: TextStyle(
                        fontWeight: FontWeight.w800,
                        fontSize: 16,
                        color: scheme.onPrimaryContainer,
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        user.name,
                        style: const TextStyle(
                          fontSize: 16.5,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 9,
                          vertical: 2.5,
                        ),
                        decoration: BoxDecoration(
                          color: AppTokens.pastelFor(
                              context, AppTokens.pastelMint),
                          borderRadius: BorderRadius.circular(999),
                        ),
                        child: Text(
                          '${user.displayRoleLabel}${user.employeeId.isEmpty ? '' : ' · ${user.employeeId}'}',
                          style: const TextStyle(
                            fontSize: 11.5,
                            color: AppTokens.brandDeep,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ),
                      if (user.email.isNotEmpty) ...[
                        const SizedBox(height: 4),
                        Text(
                          user.email,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      ],
                    ],
                  ),
                ),
                Icon(
                  Icons.chevron_right_rounded,
                  color: scheme.onSurfaceVariant,
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),

          // Search bar across authorized modules
          BusinzSearchBar(
            hintText: 'Search modules, tools, or settings…',
            onChanged: (value) => setState(() => _query = value),
          ),
          const SizedBox(height: 18),

          for (final section in ModuleSection.values)
            if ((grouped[section] ?? const []).isNotEmpty) ...[
              Padding(
                padding: const EdgeInsets.only(left: 4, bottom: 8),
                child: Text(
                  section.label.toUpperCase(),
                  style: Theme.of(context).textTheme.labelSmall?.copyWith(
                        fontWeight: FontWeight.w800,
                        letterSpacing: 0.7,
                      ),
                ),
              ),
              BusinzGlossCard(
                margin: const EdgeInsets.only(bottom: 16),
                borderRadius: AppTokens.radiusCard,
                glossStrength: 0.85,
                child: Material(
                  type: MaterialType.transparency,
                  borderRadius: BorderRadius.circular(AppTokens.radiusCard),
                  clipBehavior: Clip.antiAlias,
                  child: Column(
                    children: [
                      for (var i = 0; i < grouped[section]!.length; i++) ...[
                        _ModuleRow(
                          definition: grouped[section]![i],
                          title: grouped[section]![i].resolveTitle(user),
                          palette: _paletteForSection(section),
                          onTap: () => GoRouter.maybeOf(context)
                              ?.push('/module/${grouped[section]![i].key}'),
                        ),
                        if (i != grouped[section]!.length - 1)
                          const Divider(indent: 66, endIndent: 14),
                      ],
                    ],
                  ),
                ),
              ),
            ],

          // Sign Out Glass Card
          BusinzGlossCard(
            borderRadius: AppTokens.radiusCard,
            borderColor: AppTokens.danger.withValues(alpha: 0.26),
            glossStrength: 0.85,
            child: Material(
              type: MaterialType.transparency,
              borderRadius: BorderRadius.circular(AppTokens.radiusCard),
              clipBehavior: Clip.antiAlias,
              child: ListTile(
                minTileHeight: 58,
                leading: BusinzGlossIconBadge(
                  icon: Icons.logout_rounded,
                  iconColor: AppTokens.danger,
                  tintColor: AppTokens.pastelFor(context, AppTokens.pastelRose),
                  size: 38,
                  iconSize: 20,
                  radius: 11,
                ),
                title: const Text(
                  'Sign Out',
                  style: TextStyle(
                    color: AppTokens.danger,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                onTap: () async {
                  final ok = await showAdaptiveConfirmDialog(
                    context: context,
                    title: 'Sign out?',
                    message: 'You will need to sign in again to access HRMS.',
                    confirmLabel: 'Sign Out',
                    destructive: true,
                  );
                  if (ok) {
                    ref.read(hrmsRepositoryProvider).invalidateCache();
                    await ref.read(authControllerProvider.notifier).logout();
                  }
                },
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ModuleRow extends StatelessWidget {
  const _ModuleRow({
    required this.definition,
    required this.title,
    required this.palette,
    required this.onTap,
  });

  final ModuleDefinition definition;
  final String title;
  final (Color pastel, Color accent) palette;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return ListTile(
      minTileHeight: 54,
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 2),
      leading: BusinzGlossIconBadge(
        icon: definition.icon,
        iconColor: palette.$2,
        tintColor: AppTokens.pastelFor(context, palette.$1),
        size: 38,
        iconSize: 19,
        radius: 11,
      ),
      title: Text(
        title,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5),
      ),
      trailing: const Icon(Icons.chevron_right_rounded, size: 20),
      onTap: onTap,
    );
  }
}
