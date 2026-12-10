import 'dart:math' as math;
import 'dart:ui' show ImageFilter;

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../features/shared/presentation/async_content.dart';
import '../theme/app_tokens.dart';
import 'adaptive_components.dart';
import 'apple_glass.dart';

export 'apple_glass.dart';

// =============================================================================
// 1. BUSINZ APP SHELL & FLOATING ROLE-BASED NAVIGATION
// =============================================================================

class BusinzNavItem {
  const BusinzNavItem({
    required this.key,
    required this.label,
    required this.pageTitle,
    required this.icon,
    required this.selectedIcon,
  });

  final String key;
  final String label;
  final String pageTitle;
  final IconData icon;
  final IconData selectedIcon;
}

/// Centralized responsive app shell supporting:
/// - Clean rounded white bottom navigation bar on mobile with equal-width,
///   same-baseline tabs (NO floating/elevated center button):
///     • Employee / HR / Accounts: Home | Tasks | Attendance | Leave | More
///     • CEO: Home | Tasks | Reports | More
/// - Adaptive NavigationRail on tablet/desktop viewports
class BusinzAppShell extends StatelessWidget {
  const BusinzAppShell({
    super.key,
    required this.tabs,
    required this.selectedIndex,
    required this.onSelectTab,
    required this.body,
    this.appBar,
    this.showFaceAttendanceCenterButton = false,
    this.isPunchedIn = false,
    this.onFaceAttendanceTap,
    this.hideBottomNavWhenKeyboardOpen = false,
  });

  final List<BusinzNavItem> tabs;
  final int selectedIndex;
  final ValueChanged<int> onSelectTab;
  final Widget body;
  final PreferredSizeWidget? appBar;
  final bool showFaceAttendanceCenterButton;
  final bool isPunchedIn;
  final VoidCallback? onFaceAttendanceTap;
  final bool hideBottomNavWhenKeyboardOpen;

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width;
    final useRail = width >= AppTokens.tabletBreakpoint;

    if (useRail) {
      return Scaffold(
        appBar: appBar,
        body: Row(
          children: [
            NavigationRail(
              selectedIndex: selectedIndex.clamp(0, math.max(0, tabs.length - 1)),
              onDestinationSelected: onSelectTab,
              labelType: NavigationRailLabelType.all,
              destinations: tabs
                  .map(
                    (tab) => NavigationRailDestination(
                      icon: Icon(tab.icon),
                      selectedIcon: Icon(tab.selectedIcon),
                      label: Text(tab.label),
                    ),
                  )
                  .toList(growable: false),
            ),
            const VerticalDivider(width: 1),
            Expanded(child: body),
          ],
        ),
      );
    }

    final hideNavForKeyboard = hideBottomNavWhenKeyboardOpen &&
        MediaQuery.viewInsetsOf(context).bottom > 0;

    return Scaffold(
      extendBody: !hideNavForKeyboard,
      appBar: appBar,
      body: BusinzGlassBackdrop(child: body),
      bottomNavigationBar: hideNavForKeyboard
          ? null
          : BusinzFloatingNavigation(
              tabs: tabs,
              selectedIndex: selectedIndex,
              onSelectTab: onSelectTab,
            ),
    );
  }
}

/// Apple-inspired soft frosted-glass floating bottom navigation bar where every
/// tab — including the center Attendance (Face Attendance) action for
/// Employee / HR / Accounts — sits cleanly on the same baseline inside the
/// phone safe area (never oversized or protruding).
class BusinzFloatingNavigation extends StatelessWidget {
  const BusinzFloatingNavigation({
    super.key,
    required this.tabs,
    required this.selectedIndex,
    required this.onSelectTab,
    this.showFaceAttendanceCenterButton = false,
    this.isPunchedIn = false,
    this.onFaceAttendanceTap,
  });

  final List<BusinzNavItem> tabs;
  final int selectedIndex;
  final ValueChanged<int> onSelectTab;
  final bool showFaceAttendanceCenterButton;
  final bool isPunchedIn;
  final VoidCallback? onFaceAttendanceTap;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final bottomInset = MediaQuery.paddingOf(context).bottom;
    final dockGradient = isDark
        ? [
            const Color(0xC2132230),
            const Color(0xAD0B1520),
          ]
        : [
            Colors.white.withValues(alpha: 0.78),
            const Color(0xFFF0F9FB).withValues(alpha: 0.62),
          ];

    return Padding(
      padding: EdgeInsets.fromLTRB(14, 0, 14, math.max(10, bottomInset + 6)),
      child: DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(30),
          boxShadow: AppTokens.floatingNavShadow(context),
        ),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(30),
          child: BackdropFilter(
            filter: ImageFilter.blur(sigmaX: 28, sigmaY: 28),
            child: CustomPaint(
              foregroundPainter: AppleSpecularRimPainter(
                borderRadius: 30,
                isDark: isDark,
                glossStrength: 1.15,
              ),
              child: Container(
                height: 68,
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 5),
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: dockGradient,
                  ),
                  borderRadius: BorderRadius.circular(30),
                ),
                child: Material(
                  type: MaterialType.transparency,
                  child: Row(
                    children: [
                      for (var i = 0; i < tabs.length; i++)
                        Expanded(
                          child: _FloatingNavTabButton(
                            item: tabs[i],
                            selected: selectedIndex == i,
                            isCenterPrimary: tabs[i].key == 'attendance',
                            onTap: () => onSelectTab(i),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _FloatingNavTabButton extends StatelessWidget {
  const _FloatingNavTabButton({
    required this.item,
    required this.selected,
    required this.onTap,
    this.isCenterPrimary = false,
  });

  final BusinzNavItem item;
  final bool selected;
  final VoidCallback onTap;
  final bool isCenterPrimary;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final activePillBg = isDark
        ? AppTokens.brandPrimary.withValues(alpha: 0.24)
        : AppTokens.brandTint;
    final activeColor = isDark ? const Color(0xFF2DD4BF) : AppTokens.brandPrimary;
    final centerColor = isDark ? const Color(0xFF2DD4BF) : AppTokens.brandPrimary;
    final inactiveIconColor =
        isDark ? AppTokens.textSecondaryDark : const Color(0xFF334155);
    final inactiveTextColor = scheme.onSurfaceVariant;

    return Semantics(
      button: true,
      selected: selected,
      label: item.label,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(22),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 220),
          curve: Curves.easeOutCubic,
          margin: const EdgeInsets.symmetric(horizontal: 1.5),
          padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 2),
          decoration: BoxDecoration(
            gradient: selected
                ? LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: isDark
                        ? [
                            const Color(0xFF2DD4BF).withValues(alpha: 0.28),
                            AppTokens.brandPrimary.withValues(alpha: 0.18),
                          ]
                        : [
                            Colors.white.withValues(alpha: 0.96),
                            activePillBg.withValues(alpha: 0.92),
                          ],
                  )
                : null,
            borderRadius: BorderRadius.circular(22),
            border: selected
                ? Border.all(
                    color: isDark
                        ? const Color(0xFF2DD4BF).withValues(alpha: 0.35)
                        : Colors.white.withValues(alpha: 0.98),
                    width: 1.0,
                  )
                : null,
            boxShadow: selected
                ? [
                    BoxShadow(
                      color: isDark
                          ? const Color(0xFF2DD4BF).withValues(alpha: 0.16)
                          : AppTokens.brandPrimary.withValues(alpha: 0.15),
                      blurRadius: 12,
                      offset: const Offset(0, 3),
                    ),
                  ]
                : null,
          ),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(
                selected ? item.selectedIcon : item.icon,
                size: isCenterPrimary ? 22 : 21,
                color: selected
                    ? activeColor
                    : (isCenterPrimary ? centerColor : inactiveIconColor),
              ),
              const SizedBox(height: 3),
              FittedBox(
                fit: BoxFit.scaleDown,
                child: Text(
                  item.label,
                  maxLines: 1,
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: (selected || isCenterPrimary)
                        ? FontWeight.w700
                        : FontWeight.w500,
                    color: selected
                        ? activeColor
                        : (isCenterPrimary ? centerColor : inactiveTextColor),
                    height: 1.1,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Iconic circular elevated center Face Attendance action button.
/// Strictly visible for Employee, HR, and Accounts — NEVER rendered for CEO.
class BusinzFaceAttendanceButton extends StatelessWidget {
  const BusinzFaceAttendanceButton({
    super.key,
    required this.onTap,
    this.isPunchedIn = false,
    this.compact = false,
  });

  final VoidCallback onTap;
  final bool isPunchedIn;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final buttonSize = compact ? 50.0 : 56.0;

    return Semantics(
      button: true,
      label: isPunchedIn
          ? 'Face Attendance — Punch Out'
          : 'Face Attendance — Punch In',
      child: GestureDetector(
        onTap: onTap,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: buttonSize,
              height: buttonSize,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                gradient: LinearGradient(
                  colors: isPunchedIn
                      ? const [AppTokens.brandEmerald, AppTokens.brandPrimary]
                      : const [AppTokens.brandSecondary, AppTokens.brandDeep],
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                ),
                border: Border.all(
                  color: scheme.surface,
                  width: 3.5,
                ),
                boxShadow: [
                  BoxShadow(
                    color: (isPunchedIn
                            ? AppTokens.brandEmerald
                            : AppTokens.brandPrimary)
                        .withValues(alpha: 0.36),
                    blurRadius: 16,
                    offset: const Offset(0, 6),
                  ),
                ],
              ),
              child: Stack(
                alignment: Alignment.center,
                children: [
                  Icon(
                    Icons.face_retouching_natural_rounded,
                    color: Colors.white,
                    size: compact ? 24 : 26,
                  ),
                  Positioned(
                    right: 9,
                    top: 9,
                    child: Container(
                      width: 14,
                      height: 14,
                      decoration: BoxDecoration(
                        color: isPunchedIn
                            ? const Color(0xFFDCFCE7)
                            : Colors.white,
                        shape: BoxShape.circle,
                      ),
                      child: Icon(
                        isPunchedIn
                            ? Icons.check_rounded
                            : Icons.add_rounded,
                        size: 11,
                        color: isPunchedIn
                            ? AppTokens.success
                            : AppTokens.brandDeep,
                      ),
                    ),
                  ),
                ],
              ),
            ),
            if (!compact) ...[
              const SizedBox(height: 2),
              Text(
                'Face Attendance',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 9.5,
                  fontWeight: FontWeight.w800,
                  color: scheme.onSurface,
                  letterSpacing: -0.2,
                  height: 1.1,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

// =============================================================================
// 2. BUSINZ APP HEADER (Reference Brand Bar + Clean "Hello <FirstName>" Only)
// =============================================================================

class BusinzAppHeader extends StatelessWidget {
  const BusinzAppHeader({
    super.key,
    required this.name,
    this.subtitle = '',
    this.avatarUrl,
    this.greeting,
    this.unreadCount = 0,
    this.onAvatarTap,
    this.onNotificationsTap,
    this.showBrandLogo = true,
  });

  final String name;
  final String subtitle;
  final String? avatarUrl;
  final String? greeting;
  final int unreadCount;
  final VoidCallback? onAvatarTap;
  final VoidCallback? onNotificationsTap;
  final bool showBrandLogo;

  static String firstNameOf(String fullName) {
    final trimmed = fullName.trim();
    if (trimmed.isEmpty) return 'User';
    return trimmed.split(RegExp(r'\s+')).first;
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final displayGreeting = greeting ?? 'Hello ${firstNameOf(name)}';

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            InkWell(
              onTap: onAvatarTap,
              borderRadius: BorderRadius.circular(14),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  ClipRRect(
                    borderRadius: BorderRadius.circular(9),
                    child: Image.asset(
                      'assets/businz-logo.png',
                      width: 28,
                      height: 28,
                      fit: BoxFit.contain,
                      errorBuilder: (_, __, ___) => Container(
                        width: 28,
                        height: 28,
                        decoration: BoxDecoration(
                          color: AppTokens.brandPrimary,
                          borderRadius: BorderRadius.circular(9),
                        ),
                        child: const Icon(
                          Icons.grid_view_rounded,
                          size: 16,
                          color: Colors.white,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 9),
                  RichText(
                    text: TextSpan(
                      style: const TextStyle(
                        fontFamily: AppTokens.fontBody,
                        fontSize: 17,
                        fontWeight: FontWeight.w800,
                        letterSpacing: -0.25,
                      ),
                      children: [
                        TextSpan(
                          text: 'BUSINZ ',
                          style: TextStyle(color: scheme.onSurface),
                        ),
                        TextSpan(
                          text: 'HRMS',
                          style: TextStyle(
                            color: isDark
                                ? const Color(0xFF2DD4BF)
                                : AppTokens.brandPrimary,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            const Spacer(),
            if (onNotificationsTap != null)
              Container(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topLeft,
                    end: Alignment.bottomRight,
                    colors: isDark
                        ? [
                            const Color(0xD81A2C3B),
                            const Color(0xC2111E2A),
                          ]
                        : [
                            Colors.white.withValues(alpha: 0.94),
                            const Color(0xFFEAF6F9).withValues(alpha: 0.78),
                          ],
                  ),
                  shape: BoxShape.circle,
                  border: Border.all(
                    color: isDark
                        ? Colors.white.withValues(alpha: 0.18)
                        : Colors.white.withValues(alpha: 0.96),
                    width: 1.2,
                  ),
                  boxShadow: AppTokens.glassCardShadow(context),
                ),
                child: Material(
                  color: Colors.transparent,
                  shape: const CircleBorder(),
                  child: InkWell(
                    customBorder: const CircleBorder(),
                    onTap: onNotificationsTap,
                    child: Padding(
                      padding: const EdgeInsets.all(10),
                      child: Stack(
                        clipBehavior: Clip.none,
                        children: [
                          Icon(
                            Icons.notifications_none_rounded,
                            size: 21,
                            color: scheme.onSurface,
                          ),
                          if (unreadCount > 0)
                            Positioned(
                              right: -1,
                              top: -1,
                              child: Container(
                                width: 9,
                                height: 9,
                                decoration: BoxDecoration(
                                  gradient: const LinearGradient(
                                    colors: [
                                      Color(0xFF34D399),
                                      AppTokens.brandSecondary,
                                    ],
                                    begin: Alignment.topLeft,
                                    end: Alignment.bottomRight,
                                  ),
                                  shape: BoxShape.circle,
                                  border: Border.all(
                                    color: isDark
                                        ? const Color(0xFF132230)
                                        : Colors.white,
                                    width: 1.5,
                                  ),
                                  boxShadow: [
                                    BoxShadow(
                                      color: AppTokens.brandSecondary
                                          .withValues(alpha: 0.45),
                                      blurRadius: 6,
                                    ),
                                  ],
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
        const SizedBox(height: 18),
        Text(
          displayGreeting,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: Theme.of(context).textTheme.headlineLarge?.copyWith(
                fontSize: 27,
                fontWeight: FontWeight.w800,
                letterSpacing: -0.7,
                height: 1.15,
              ),
        ),
      ],
    );
  }
}

// =============================================================================
// 3. BUSINZ SOFT-GLASS ATTENDANCE HERO CARD (Reference Today's Shift Card)
// =============================================================================

class BusinzGradientAttendanceCard extends StatelessWidget {
  const BusinzGradientAttendanceCard({
    super.key,
    required this.title,
    required this.subtitle,
    this.statusLabel = '',
    this.secondaryText,
    this.isOnDuty = false,
    this.isCompleted = false,
    this.onTap,
  });

  final String title;
  final String subtitle;
  final String statusLabel;
  final String? secondaryText;
  final bool isOnDuty;
  final bool isCompleted;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final isDark = Theme.of(context).brightness == Brightness.dark;

    final cardGradient = isDark
        ? [
            const Color(0xCC162938),
            const Color(0xBA0F222E),
            const Color(0xC20E2930),
          ]
        : [
            Colors.white.withValues(alpha: 0.86),
            const Color(0xFFF0FBF9).withValues(alpha: 0.74),
            const Color(0xFFDDF3F1).withValues(alpha: 0.68),
          ];
    final iconBg = isDark
        ? AppTokens.brandPrimary.withValues(alpha: 0.24)
        : AppTokens.brandTint;
    final accentTeal =
        isDark ? const Color(0xFF2DD4BF) : AppTokens.brandPrimary;

    // Split secondaryText on '·' so the action part ("Tap to Punch Out")
    // highlights cleanly in brand teal just like the reference.
    String leadText = secondaryText ?? '';
    String highlightText = '';
    if (leadText.contains('·')) {
      final idx = leadText.lastIndexOf('·');
      highlightText = leadText.substring(idx + 1).trim();
      leadText = '${leadText.substring(0, idx).trim()} · ';
    } else if (leadText.isNotEmpty) {
      highlightText = leadText;
      leadText = '';
    }

    final radius = BorderRadius.circular(AppTokens.radiusCardLg);
    return Container(
      decoration: BoxDecoration(
        borderRadius: radius,
        boxShadow: AppTokens.glassCardShadow(context),
      ),
      child: ClipRRect(
        borderRadius: radius,
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: 20, sigmaY: 20),
          child: Container(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                colors: cardGradient,
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
              ),
              borderRadius: radius,
            ),
            child: Material(
              color: Colors.transparent,
              borderRadius: radius,
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: onTap,
                splashColor: AppTokens.brandPrimary.withValues(alpha: 0.08),
                highlightColor:
                    Colors.white.withValues(alpha: isDark ? 0.06 : 0.30),
                child: CustomPaint(
                  painter: _SoftGlassMistPainter(isDark: isDark),
                  foregroundPainter: AppleSpecularRimPainter(
                    borderRadius: AppTokens.radiusCardLg,
                    isDark: isDark,
                    glossStrength: 1.15,
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(18),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          crossAxisAlignment: CrossAxisAlignment.center,
                          children: [
                            BusinzGlossIconBadge(
                              icon: isCompleted
                                  ? Icons.verified_outlined
                                  : Icons.calendar_today_rounded,
                              iconColor: accentTeal,
                              tintColor: iconBg,
                              size: 46,
                              iconSize: 21,
                              radius: 15,
                            ),
                            const SizedBox(width: 13),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    title,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      color: scheme.onSurface,
                                      fontSize: 17.5,
                                      fontWeight: FontWeight.w800,
                                      letterSpacing: -0.3,
                                    ),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(
                                    subtitle,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      color: scheme.onSurfaceVariant,
                                      fontSize: 13.5,
                                      fontWeight: FontWeight.w500,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                        if (secondaryText != null &&
                            secondaryText!.isNotEmpty) ...[
                          const SizedBox(height: 14),
                          Container(
                            decoration: BoxDecoration(
                              gradient: LinearGradient(
                                begin: Alignment.topCenter,
                                end: Alignment.bottomCenter,
                                colors: isDark
                                    ? [
                                        const Color(0xCC172836),
                                        const Color(0xB80E1B26),
                                      ]
                                    : [
                                        Colors.white.withValues(alpha: 0.94),
                                        const Color(0xFFF3FAFA)
                                            .withValues(alpha: 0.80),
                                      ],
                              ),
                              borderRadius: BorderRadius.circular(16),
                              boxShadow: isDark
                                  ? null
                                  : [
                                      BoxShadow(
                                        color: AppTokens.brandPrimary
                                            .withValues(alpha: 0.08),
                                        blurRadius: 10,
                                        offset: const Offset(0, 3),
                                      ),
                                    ],
                            ),
                            child: CustomPaint(
                              foregroundPainter: AppleSpecularRimPainter(
                                borderRadius: 16,
                                isDark: isDark,
                                glossStrength: 0.75,
                              ),
                              child: Padding(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 13,
                                  vertical: 11,
                                ),
                                child: Row(
                                  children: [
                                    Icon(
                                      isCompleted
                                          ? Icons.check_circle_outline_rounded
                                          : Icons.access_time_rounded,
                                      size: 18,
                                      color: accentTeal,
                                    ),
                                    const SizedBox(width: 9),
                                    Expanded(
                                      child: RichText(
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        text: TextSpan(
                                          style: TextStyle(
                                            fontFamily: AppTokens.fontBody,
                                            fontSize: 13,
                                            fontWeight: FontWeight.w600,
                                            color: scheme.onSurface,
                                          ),
                                          children: [
                                            if (leadText.isNotEmpty)
                                              TextSpan(text: leadText),
                                            TextSpan(
                                              text: highlightText,
                                              style: TextStyle(
                                                fontWeight: FontWeight.w700,
                                                color: accentTeal,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ),
                                    if (onTap != null)
                                      Icon(
                                        Icons.chevron_right_rounded,
                                        size: 18,
                                        color: scheme.onSurfaceVariant,
                                      ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SoftGlassMistPainter extends CustomPainter {
  const _SoftGlassMistPainter({required this.isDark});

  final bool isDark;

  @override
  void paint(Canvas canvas, Size size) {
    final mistColor = isDark
        ? AppTokens.brandSecondary.withValues(alpha: 0.12)
        : AppTokens.brandSecondary.withValues(alpha: 0.13);
    final paint = Paint()
      ..shader = LinearGradient(
        colors: [
          mistColor.withValues(alpha: 0.0),
          mistColor,
        ],
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
      ).createShader(Offset.zero & size);

    final path = Path()
      ..moveTo(size.width * 0.45, size.height)
      ..quadraticBezierTo(
        size.width * 0.68,
        size.height * 0.42,
        size.width,
        size.height * 0.24,
      )
      ..lineTo(size.width, size.height)
      ..close();
    canvas.drawPath(path, paint);
  }

  @override
  bool shouldRepaint(covariant _SoftGlassMistPainter oldDelegate) =>
      oldDelegate.isDark != isDark;
}

class _WaveOverlayPainter extends CustomPainter {
  const _WaveOverlayPainter();

  @override
  void paint(Canvas canvas, Size size) {
    final paint1 = Paint()
      ..color = Colors.white.withValues(alpha: 0.10)
      ..style = PaintingStyle.fill;
    final path1 = Path()
      ..moveTo(0, size.height * 0.72)
      ..quadraticBezierTo(
        size.width * 0.30,
        size.height * 0.45,
        size.width * 0.62,
        size.height * 0.74,
      )
      ..quadraticBezierTo(
        size.width * 0.85,
        size.height * 0.94,
        size.width,
        size.height * 0.56,
      )
      ..lineTo(size.width, size.height)
      ..lineTo(0, size.height)
      ..close();
    canvas.drawPath(path1, paint1);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

// =============================================================================
// 4. BUSINZ SOFT-GLASS SUMMARY KPI CARD & COMPACT BENTO GRID
// =============================================================================

class BusinzKpiCard extends StatelessWidget {
  const BusinzKpiCard({
    super.key,
    required this.label,
    required this.value,
    required this.icon,
    required this.pastelColor,
    required this.accentColor,
    this.unitOrSecondary,
    this.subtitle,
    this.onTap,
  });

  final String label;
  final String value;
  final IconData icon;
  final Color pastelColor;
  final Color accentColor;
  final String? unitOrSecondary;
  final String? subtitle;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final iconBg = AppTokens.pastelFor(context, pastelColor);
    final scheme = Theme.of(context).colorScheme;
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final unifiedIconColor =
        isDark ? const Color(0xFF2DD4BF) : AppTokens.brandPrimary;

    return BusinzGlossCard(
      borderRadius: AppTokens.radiusCard,
      tintColor: isDark ? iconBg : pastelColor,
      glossStrength: 0.95,
      onTap: onTap,
      padding: EdgeInsets.symmetric(
        horizontal: (subtitle != null && subtitle!.isNotEmpty) ? 10 : 13,
        vertical: 11,
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          BusinzGlossIconBadge(
            icon: icon,
            iconColor: unifiedIconColor,
            tintColor: iconBg,
            size: (subtitle != null && subtitle!.isNotEmpty) ? 36 : 40,
            iconSize: (subtitle != null && subtitle!.isNotEmpty) ? 18 : 19,
            radius: 12,
          ),
          SizedBox(
            width: (subtitle != null && subtitle!.isNotEmpty) ? 9 : 11,
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisAlignment: MainAxisAlignment.center,
              mainAxisSize: MainAxisSize.min,
              children: [
                FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: Alignment.centerLeft,
                  child: RichText(
                    maxLines: 1,
                    text: TextSpan(
                      children: [
                        TextSpan(
                          text: value,
                          style: AppTokens.kpiStyle(
                            context,
                            size: 21,
                            color: scheme.onSurface,
                          ),
                        ),
                        if (unitOrSecondary != null &&
                            unitOrSecondary!.isNotEmpty)
                          TextSpan(
                            text: ' $unitOrSecondary',
                            style: TextStyle(
                              fontFamily: AppTokens.fontBody,
                              fontSize: 11.5,
                              fontWeight: FontWeight.w600,
                              color: scheme.onSurfaceVariant,
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 2),
                FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: Alignment.centerLeft,
                  child: Text(
                    label,
                    maxLines: 1,
                    style: Theme.of(context).textTheme.bodySmall?.copyWith(
                          fontWeight: FontWeight.w600,
                          fontSize: 12,
                          color: scheme.onSurfaceVariant,
                        ),
                  ),
                ),
                if (subtitle != null && subtitle!.isNotEmpty) ...[
                  const SizedBox(height: 1),
                  Text(
                    subtitle!,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.labelSmall?.copyWith(
                          color: unifiedIconColor,
                          fontWeight: FontWeight.w600,
                          fontSize: 10.5,
                        ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class BusinzBentoGrid extends StatelessWidget {
  const BusinzBentoGrid({
    super.key,
    required this.children,
    this.mobileColumns = 2,
    this.tabletColumns = 4,
    this.childAspectRatio = 1.42,
    this.minTileHeight = 114,
  });

  final List<Widget> children;
  final int mobileColumns;
  final int tabletColumns;
  final double childAspectRatio;
  final double minTileHeight;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
        builder: (context, constraints) {
          final isWide = constraints.maxWidth >= AppTokens.tabletBreakpoint;
          final cols = isWide ? tabletColumns : mobileColumns;
          final textScale = MediaQuery.textScalerOf(context).scale(1.0);
          final tileExtent =
              (minTileHeight * textScale.clamp(1.0, 1.35)).ceilToDouble();
          return GridView.builder(
            shrinkWrap: true,
            padding: EdgeInsets.zero,
            physics: const NeverScrollableScrollPhysics(),
            itemCount: children.length,
            gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: cols,
              crossAxisSpacing: 10,
              mainAxisSpacing: 10,
              mainAxisExtent: tileExtent,
            ),
            itemBuilder: (_, index) => children[index],
          );
        },
      );
}

// =============================================================================
// 5. BUSINZ WEEKLY DATE STRIP & TASK PROGRESS CARD (Tasks Reference)
// =============================================================================

class BusinzDateStrip extends StatelessWidget {
  const BusinzDateStrip({
    super.key,
    required this.selectedDate,
    required this.onSelectDate,
    this.anchorDate,
  });

  final DateTime? selectedDate;
  final ValueChanged<DateTime?> onSelectDate;
  final DateTime? anchorDate;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final now = anchorDate ?? DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final monday = today.subtract(Duration(days: today.weekday - 1));
    final days = List.generate(7, (i) => monday.add(Duration(days: i)));

    bool sameDay(DateTime? a, DateTime b) =>
        a != null && a.year == b.year && a.month == b.month && a.day == b.day;

    return SizedBox(
      height: 70,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: days.length + 1,
        separatorBuilder: (_, __) => const SizedBox(width: 8),
        itemBuilder: (context, index) {
          if (index == 0) {
            final isAll = selectedDate == null;
            return GestureDetector(
              onTap: () => onSelectDate(null),
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 180),
                width: 54,
                decoration: BoxDecoration(
                  gradient: isAll
                      ? const LinearGradient(
                          colors: AppTokens.glossyBrandGradient,
                          begin: Alignment.topCenter,
                          end: Alignment.bottomCenter,
                        )
                      : null,
                  color: isAll
                      ? null
                      : scheme.surface.withValues(alpha: 0.82),
                  borderRadius: BorderRadius.circular(16),
                  border: Border.all(
                    color: isAll
                        ? Colors.white.withValues(alpha: 0.42)
                        : Colors.white.withValues(alpha: 0.90),
                    width: 1.1,
                  ),
                  boxShadow: isAll
                      ? AppTokens.glossyButtonShadow(scheme.primary)
                      : AppTokens.cardShadow(context),
                ),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(
                      Icons.calendar_view_week_rounded,
                      size: 16,
                      color: isAll ? Colors.white : scheme.onSurfaceVariant,
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'All',
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w800,
                        color: isAll ? Colors.white : scheme.onSurface,
                      ),
                    ),
                  ],
                ),
              ),
            );
          }

          final day = days[index - 1];
          final active = sameDay(selectedDate, day);
          final isToday = sameDay(today, day);
          return GestureDetector(
            onTap: () => onSelectDate(active ? null : day),
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 180),
              width: 54,
              decoration: BoxDecoration(
                gradient: active
                    ? const LinearGradient(
                        colors: AppTokens.glossyBrandGradient,
                        begin: Alignment.topCenter,
                        end: Alignment.bottomCenter,
                      )
                    : null,
                color: active
                    ? null
                    : scheme.surface.withValues(alpha: 0.82),
                borderRadius: BorderRadius.circular(16),
                border: Border.all(
                  color: active
                      ? Colors.white.withValues(alpha: 0.42)
                      : isToday
                          ? scheme.primary.withValues(alpha: 0.48)
                          : Colors.white.withValues(alpha: 0.90),
                  width: 1.1,
                ),
                boxShadow: active
                    ? AppTokens.glossyButtonShadow(scheme.primary)
                    : AppTokens.cardShadow(context),
              ),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text(
                    DateFormat('E').format(day),
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      color: active
                          ? Colors.white.withValues(alpha: 0.9)
                          : scheme.onSurfaceVariant,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '${day.day}',
                    style: TextStyle(
                      fontFamily: AppTokens.fontKpi,
                      fontSize: 16,
                      fontWeight: FontWeight.w800,
                      color: active ? Colors.white : scheme.onSurface,
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}

class BusinzProgressCard extends StatelessWidget {
  const BusinzProgressCard({
    super.key,
    required this.title,
    required this.subtitle,
    required this.progress,
    this.icon = Icons.task_alt_rounded,
    this.accentColor = AppTokens.brandEmerald,
  });

  final String title;
  final String subtitle;
  final double progress;
  final IconData icon;
  final Color accentColor;

  @override
  Widget build(BuildContext context) {
    final pct = (progress.clamp(0.0, 1.0) * 100).round();
    final scheme = Theme.of(context).colorScheme;
    return BusinzGlossCard(
      padding: const EdgeInsets.all(14),
      glossStrength: 0.9,
      child: Column(
        children: [
          Row(
            children: [
              BusinzGlossIconBadge(
                icon: icon,
                iconColor: AppTokens.cobaltAccent,
                tintColor: AppTokens.pastelFor(context, AppTokens.pastelLavender),
                size: 38,
                iconSize: 20,
                radius: 12,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      style: const TextStyle(
                        fontWeight: FontWeight.w800,
                        fontSize: 14.5,
                      ),
                    ),
                    Text(
                      subtitle,
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ],
                ),
              ),
              Text(
                '$pct%',
                style: AppTokens.kpiStyle(
                  context,
                  size: 18,
                  color: accentColor,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          ClipRRect(
            borderRadius: BorderRadius.circular(999),
            child: LinearProgressIndicator(
              value: progress.clamp(0.0, 1.0),
              minHeight: 7,
              backgroundColor: scheme.surfaceContainer,
              color: accentColor,
            ),
          ),
        ],
      ),
    );
  }
}

/// Standardized Neo-Bento Task Card matching the Tasks reference screen.
class BusinzTaskCard extends StatelessWidget {
  const BusinzTaskCard({
    super.key,
    required this.title,
    required this.subtitle,
    required this.priority,
    required this.status,
    required this.dueText,
    required this.progress,
    this.taskNumber,
    this.metaRight,
    this.isOverdue = false,
    this.onTap,
  });

  final String title;
  final String subtitle;
  final String priority;
  final String status;
  final String dueText;
  final double progress;
  final String? taskNumber;
  final String? metaRight;
  final bool isOverdue;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final prioLower = priority.toLowerCase();
    final Color prioBg;
    final Color prioFg;
    if (prioLower == 'urgent' || prioLower == 'high') {
      prioBg = AppTokens.pastelFor(context, AppTokens.pastelRose);
      prioFg = AppTokens.danger;
    } else if (prioLower == 'low') {
      prioBg = AppTokens.pastelFor(context, AppTokens.pastelMint);
      prioFg = AppTokens.success;
    } else {
      prioBg = AppTokens.pastelFor(context, AppTokens.pastelBlue);
      prioFg = AppTokens.info;
    }

    return BusinzGlossCard(
      borderRadius: AppTokens.radiusCard,
      glossStrength: 0.85,
      onTap: onTap,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (taskNumber != null && taskNumber!.isNotEmpty)
                      Text(
                        taskNumber!,
                        style: TextStyle(
                          fontSize: 10.5,
                          fontWeight: FontWeight.w800,
                          color: scheme.primary,
                        ),
                      ),
                    Text(
                      title,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    if (subtitle.isNotEmpty) ...[
                      const SizedBox(height: 2),
                      Text(
                        subtitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 9,
                      vertical: 3,
                    ),
                    decoration: BoxDecoration(
                      color: prioBg,
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      priority,
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w800,
                        color: prioFg,
                      ),
                    ),
                  ),
                  const SizedBox(height: 5),
                  Text(
                    dueText,
                    style: TextStyle(
                      fontSize: 11.5,
                      fontWeight:
                          isOverdue ? FontWeight.w800 : FontWeight.w600,
                      color: isOverdue
                          ? AppTokens.danger
                          : scheme.onSurfaceVariant,
                    ),
                  ),
                ],
              ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              BusinzStatusChip(status, compact: true),
              const Spacer(),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 9,
                  vertical: 4,
                ),
                decoration: BoxDecoration(
                  color: scheme.surfaceContainerHighest
                      .withValues(alpha: 0.7),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  metaRight ?? '${progress.round()}%',
                  style: Theme.of(context).textTheme.labelSmall?.copyWith(
                        fontWeight: FontWeight.w800,
                        color: scheme.onSurfaceVariant,
                      ),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

// =============================================================================
// 6. BUSINZ PAYSLIP CARD (Featured Cobalt Gradient Card from Payroll Reference)
// =============================================================================

class BusinzPayslipCard extends StatelessWidget {
  const BusinzPayslipCard({
    super.key,
    required this.periodLabel,
    required this.subtitle,
    this.statusLabel,
    this.onDownloadTap,
    this.onTap,
  });

  final String periodLabel;
  final String subtitle;
  final String? statusLabel;
  final VoidCallback? onDownloadTap;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          colors: AppTokens.glossyBrandGradient,
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
        ),
        borderRadius: BorderRadius.circular(AppTokens.radiusCardLg),
        boxShadow: AppTokens.glossyButtonShadow(AppTokens.cobaltAccent),
      ),
      child: Material(
        color: Colors.transparent,
        borderRadius: BorderRadius.circular(AppTokens.radiusCardLg),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          splashColor: Colors.white.withValues(alpha: 0.14),
          child: CustomPaint(
            painter: const _WaveOverlayPainter(),
            foregroundPainter: const AppleSpecularRimPainter(
              borderRadius: AppTokens.radiusCardLg,
              isDark: false,
              isColoredSurface: true,
              glossStrength: 1.2,
            ),
            child: Padding(
              padding: const EdgeInsets.all(18),
              child: Row(
                children: [
                  Container(
                    width: 46,
                    height: 46,
                    decoration: BoxDecoration(
                      gradient: const LinearGradient(
                        begin: Alignment.topLeft,
                        end: Alignment.bottomRight,
                        colors: [Colors.white, Color(0xFFE6F6F9)],
                      ),
                      borderRadius: BorderRadius.circular(14),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withValues(alpha: 0.14),
                          blurRadius: 10,
                          offset: const Offset(0, 4),
                        ),
                      ],
                    ),
                    child: const Icon(
                      Icons.description_rounded,
                      color: AppTokens.cobaltAccent,
                      size: 24,
                    ),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          periodLabel,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 17.5,
                            fontWeight: FontWeight.w800,
                            letterSpacing: -0.3,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          subtitle,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            color: Colors.white.withValues(alpha: 0.90),
                            fontSize: 12.5,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        if (statusLabel != null && statusLabel!.isNotEmpty) ...[
                          const SizedBox(height: 6),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 3.5,
                            ),
                            decoration: BoxDecoration(
                              color: Colors.white.withValues(alpha: 0.22),
                              borderRadius: BorderRadius.circular(999),
                              border: Border.all(
                                color: Colors.white.withValues(alpha: 0.36),
                                width: 0.9,
                              ),
                            ),
                            child: Text(
                              statusLabel!,
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 10.5,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  if (onDownloadTap != null)
                    Container(
                      decoration: BoxDecoration(
                        gradient: const LinearGradient(
                          begin: Alignment.topLeft,
                          end: Alignment.bottomRight,
                          colors: [Colors.white, Color(0xFFE7F5F8)],
                        ),
                        shape: BoxShape.circle,
                        boxShadow: [
                          BoxShadow(
                            color: Colors.black.withValues(alpha: 0.16),
                            blurRadius: 10,
                            offset: const Offset(0, 4),
                          ),
                        ],
                      ),
                      child: Material(
                        color: Colors.transparent,
                        shape: const CircleBorder(),
                        child: InkWell(
                          customBorder: const CircleBorder(),
                          onTap: onDownloadTap,
                          child: const Padding(
                            padding: EdgeInsets.all(10),
                            child: Icon(
                              Icons.download_rounded,
                              color: AppTokens.cobaltAccent,
                              size: 21,
                            ),
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

// =============================================================================
// 7. BUSINZ LEAVE BALANCE CARD & STANDARDIZED PRIMITIVES
// =============================================================================

class BusinzLeaveBalanceCard extends StatelessWidget {
  const BusinzLeaveBalanceCard({
    super.key,
    required this.title,
    required this.quotaLabel,
    required this.remainingValue,
    required this.unitLabel,
    required this.pastelColor,
    required this.accentColor,
    this.icon = Icons.event_available_rounded,
  });

  final String title;
  final String quotaLabel;
  final String remainingValue;
  final String unitLabel;
  final Color pastelColor;
  final Color accentColor;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final iconBg = AppTokens.pastelFor(context, pastelColor);
    return BusinzGlossCard(
      borderRadius: 16,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      glossStrength: 0.85,
      child: Row(
        children: [
          BusinzGlossIconBadge(
            icon: icon,
            iconColor: accentColor,
            tintColor: iconBg,
            size: 38,
            iconSize: 18,
            radius: 12,
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: const TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  quotaLabel,
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Text(
                remainingValue,
                style: AppTokens.kpiStyle(
                  context,
                  size: 20,
                  color: accentColor,
                ),
              ),
              Text(
                unitLabel,
                style: Theme.of(context).textTheme.labelSmall,
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// Primary gradient pill CTA button matching the Login & action reference.
class BusinzPrimaryButton extends StatelessWidget {
  const BusinzPrimaryButton({
    super.key,
    required this.label,
    required this.onPressed,
    this.icon,
    this.loading = false,
    this.trailingIcon,
  });

  final String label;
  final VoidCallback? onPressed;
  final IconData? icon;
  final IconData? trailingIcon;
  final bool loading;

  @override
  Widget build(BuildContext context) {
    final disabled = onPressed == null || loading;
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: disabled
            ? null
            : const LinearGradient(
                colors: AppTokens.glossyBrandGradient,
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
              ),
        color: disabled
            ? Theme.of(context).colorScheme.surfaceContainerHighest
            : null,
        borderRadius: BorderRadius.circular(AppTokens.radiusButton),
        boxShadow: disabled
            ? null
            : AppTokens.glossyButtonShadow(AppTokens.brandPrimary),
      ),
      child: CustomPaint(
        foregroundPainter: disabled
            ? null
            : const AppleSpecularRimPainter(
                borderRadius: AppTokens.radiusButton,
                isDark: false,
                isColoredSurface: true,
                glossStrength: 1.25,
              ),
        child: Material(
          color: Colors.transparent,
          borderRadius: BorderRadius.circular(AppTokens.radiusButton),
          child: InkWell(
            onTap: disabled ? null : onPressed,
            borderRadius: BorderRadius.circular(AppTokens.radiusButton),
            splashColor: Colors.white.withValues(alpha: 0.16),
            child: SizedBox(
              height: 52,
              child: Center(
                child: loading
                    ? const SizedBox.square(
                        dimension: 20,
                        child: CircularProgressIndicator(
                          strokeWidth: 2.3,
                          color: Colors.white,
                        ),
                      )
                    : Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 14),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (icon != null) ...[
                              Icon(icon, color: Colors.white, size: 19),
                              const SizedBox(width: 8),
                            ],
                            Flexible(
                              child: Text(
                                label,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  color: disabled
                                      ? Theme.of(context)
                                          .colorScheme
                                          .onSurfaceVariant
                                      : Colors.white,
                                  fontSize: 15,
                                  fontWeight: FontWeight.w800,
                                  letterSpacing: -0.1,
                                ),
                              ),
                            ),
                            if (trailingIcon != null) ...[
                              const SizedBox(width: 8),
                              Icon(trailingIcon, color: Colors.white, size: 19),
                            ],
                          ],
                        ),
                      ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class BusinzSearchBar extends StatelessWidget {
  const BusinzSearchBar({
    super.key,
    required this.hintText,
    required this.onChanged,
    this.controller,
  });

  final String hintText;
  final ValueChanged<String> onChanged;
  final TextEditingController? controller;

  @override
  Widget build(BuildContext context) => TextField(
        controller: controller,
        onChanged: onChanged,
        decoration: InputDecoration(
          hintText: hintText,
          prefixIcon: const Icon(Icons.search_rounded, size: 20),
        ),
      );
}

class BusinzFormField extends StatelessWidget {
  const BusinzFormField({
    super.key,
    required this.controller,
    required this.label,
    this.prefixIcon,
    this.suffixIcon,
    this.obscureText = false,
    this.enabled = true,
    this.keyboardType,
    this.textInputAction,
    this.validator,
    this.onFieldSubmitted,
    this.autofillHints,
  });

  final TextEditingController controller;
  final String label;
  final IconData? prefixIcon;
  final Widget? suffixIcon;
  final bool obscureText;
  final bool enabled;
  final TextInputType? keyboardType;
  final TextInputAction? textInputAction;
  final FormFieldValidator<String>? validator;
  final ValueChanged<String>? onFieldSubmitted;
  final Iterable<String>? autofillHints;

  @override
  Widget build(BuildContext context) => TextFormField(
        controller: controller,
        enabled: enabled,
        obscureText: obscureText,
        keyboardType: keyboardType,
        textInputAction: textInputAction,
        autofillHints: autofillHints,
        onFieldSubmitted: onFieldSubmitted,
        validator: validator,
        decoration: InputDecoration(
          hintText: label,
          prefixIcon: prefixIcon != null ? Icon(prefixIcon, size: 20) : null,
          suffixIcon: suffixIcon,
        ),
      );
}

Future<T?> showBusinzBottomSheet<T>({
  required BuildContext context,
  required WidgetBuilder builder,
}) =>
    showModalBottomSheet<T>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: builder,
    );

// Semantic aliases preserving backwards compatibility across every existing module
typedef BusinzStatusChip = StatusPill;
typedef BusinzEmptyState = EmptyState;
typedef BusinzErrorState = AppErrorView;
typedef BusinzLoadingSkeleton = AppSkeletonList;
