import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/theme/app_tokens.dart';
import '../../../core/widgets/apple_glass.dart';
import '../../auth/application/auth_controller.dart';

/// Enforces strict CEO-only access inside every CEO settings screen.
class CeoOnlyGuard extends ConsumerWidget {
  const CeoOnlyGuard({
    super.key,
    required this.featureTitle,
    required this.child,
  });

  final String featureTitle;
  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(authControllerProvider).value;
    if (user == null || !user.isCeo) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.shield_outlined,
                size: 46,
                color: Theme.of(context).colorScheme.onSurfaceVariant,
              ),
              const SizedBox(height: 12),
              Text(
                'Executive Access Only',
                style: Theme.of(context).textTheme.titleMedium,
              ),
              const SizedBox(height: 6),
              Text(
                '$featureTitle is restricted strictly to the CEO workspace.',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ],
          ),
        ),
      );
    }
    return child;
  }
}

/// Horizontal scrollable pill tab bar styled for Apple Liquid Glass light/dark.
class CeoSettingsTabBar extends StatelessWidget {
  const CeoSettingsTabBar({
    super.key,
    required this.tabs,
    required this.selectedIndex,
    required this.onSelect,
  });

  final List<({String label, IconData icon, int? badge})> tabs;
  final int selectedIndex;
  final ValueChanged<int> onSelect;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final accent = isDark ? const Color(0xFF2DD4BF) : AppTokens.brandPrimary;
    final subtleBorder = isDark
        ? Colors.white.withValues(alpha: 0.11)
        : const Color(0xFFE2E8F0);
    final inactiveFill = isDark
        ? const Color(0xFF10202E).withValues(alpha: 0.78)
        : Colors.white.withValues(alpha: 0.9);
    final secondaryText =
        isDark ? const Color(0xFF94A3B8) : const Color(0xFF475569);

    return SizedBox(
      height: 44,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
        itemCount: tabs.length,
        separatorBuilder: (_, __) => const SizedBox(width: 8),
        itemBuilder: (context, index) {
          final tab = tabs[index];
          final active = index == selectedIndex;
          return Material(
            color: Colors.transparent,
            child: InkWell(
              borderRadius: BorderRadius.circular(999),
              onTap: () => onSelect(index),
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 160),
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                decoration: BoxDecoration(
                  color: active
                      ? (isDark
                          ? AppTokens.brandPrimary.withValues(alpha: 0.28)
                          : AppTokens.brandPrimary)
                      : inactiveFill,
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(
                    color: active ? accent : subtleBorder,
                    width: active ? 1.2 : 1.0,
                  ),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      tab.icon,
                      size: 15,
                      color: active
                          ? (isDark ? accent : Colors.white)
                          : secondaryText,
                    ),
                    const SizedBox(width: 6),
                    Text(
                      tab.label,
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w700,
                        color: active
                            ? (isDark ? Colors.white : Colors.white)
                            : secondaryText,
                      ),
                    ),
                    if (tab.badge != null && tab.badge! > 0) ...[
                      const SizedBox(width: 6),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 6,
                          vertical: 1.5,
                        ),
                        decoration: BoxDecoration(
                          color: active
                              ? Colors.white.withValues(alpha: 0.22)
                              : accent.withValues(alpha: 0.16),
                          borderRadius: BorderRadius.circular(999),
                        ),
                        child: Text(
                          '${tab.badge}',
                          style: TextStyle(
                            fontSize: 10.5,
                            fontWeight: FontWeight.w800,
                            color: active ? Colors.white : accent,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

class CeoGlassPanel extends StatelessWidget {
  const CeoGlassPanel({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.all(16),
    this.margin,
    this.borderColor,
  });

  final Widget child;
  final EdgeInsetsGeometry padding;
  final EdgeInsetsGeometry? margin;
  final Color? borderColor;

  @override
  Widget build(BuildContext context) {
    return BusinzGlossCard(
      borderRadius: AppTokens.radiusCard,
      padding: padding,
      margin: margin,
      borderColor: borderColor,
      glossStrength: 0.8,
      child: child,
    );
  }
}

class CeoStatusChip extends StatelessWidget {
  const CeoStatusChip({
    super.key,
    required this.label,
    this.tone = 'primary',
  });

  final String label;
  final String tone; // primary | success | warning | danger | muted

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final (bg, fg) = switch (tone) {
      'success' => (
          isDark
              ? const Color(0xFF14532D).withValues(alpha: 0.48)
              : const Color(0xFFDCFCE7),
          isDark ? const Color(0xFF4ADE80) : const Color(0xFF15803D),
        ),
      'warning' => (
          isDark
              ? const Color(0xFF78350F).withValues(alpha: 0.48)
              : const Color(0xFFFEF3C7),
          isDark ? const Color(0xFFFBBF24) : const Color(0xFFB45309),
        ),
      'danger' => (
          isDark
              ? const Color(0xFF7F1D1D).withValues(alpha: 0.48)
              : const Color(0xFFFEE2E2),
          isDark ? const Color(0xFFF87171) : const Color(0xFFB91C1C),
        ),
      'muted' => (
          isDark
              ? Colors.white.withValues(alpha: 0.08)
              : const Color(0xFFF1F5F9),
          isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B),
        ),
      _ => (
          isDark
              ? const Color(0xFF0E7490).withValues(alpha: 0.30)
              : const Color(0xFFCFFAFE),
          isDark ? const Color(0xFF2DD4BF) : AppTokens.brandPrimary,
        ),
    };

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3.5),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        label,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.w700,
          color: fg,
        ),
      ),
    );
  }
}

class CeoMetricTile extends StatelessWidget {
  const CeoMetricTile({
    super.key,
    required this.label,
    required this.value,
    this.accent,
  });

  final String label;
  final String value;
  final Color? accent;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final subSurface =
        isDark ? Colors.white.withValues(alpha: 0.05) : const Color(0xFFF8FAFC);
    final border = isDark
        ? Colors.white.withValues(alpha: 0.10)
        : const Color(0xFFE2E8F0);
    final valueColor = accent ??
        (isDark ? const Color(0xFF2DD4BF) : AppTokens.brandPrimary);
    final labelColor =
        isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
      decoration: BoxDecoration(
        color: subSurface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          FittedBox(
            fit: BoxFit.scaleDown,
            alignment: Alignment.centerLeft,
            child: Text(
              value,
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w800,
                color: valueColor,
              ),
            ),
          ),
          const SizedBox(height: 3),
          FittedBox(
            fit: BoxFit.scaleDown,
            alignment: Alignment.centerLeft,
            child: Text(
              label,
              maxLines: 1,
              style: TextStyle(
                fontSize: 10.5,
                fontWeight: FontWeight.w600,
                color: labelColor,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

void showCeoToast(
  BuildContext context,
  String message, {
  bool isError = false,
}) {
  if (!context.mounted) return;
  ScaffoldMessenger.of(context).hideCurrentSnackBar();
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(
      content: Text(message),
      behavior: SnackBarBehavior.floating,
      backgroundColor: isError ? AppTokens.danger : AppTokens.brandPrimary,
    ),
  );
}

InputDecoration ceoFieldDecoration(
  BuildContext context, {
  required String label,
  String? hint,
  String? helperText,
  Widget? suffixIcon,
  Widget? prefixIcon,
  FloatingLabelBehavior? floatingLabelBehavior,
}) {
  return InputDecoration(
    labelText: label,
    hintText: hint,
    helperText: helperText,
    suffixIcon: suffixIcon,
    prefixIcon: prefixIcon,
    floatingLabelBehavior: floatingLabelBehavior,
    isDense: true,
  );
}
