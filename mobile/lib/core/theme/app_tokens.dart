import 'package:flutter/material.dart';

/// Centralized BUSINZ HRMS 2026 Soft-Glass Design Tokens.
/// Minimal Apple-inspired light surfaces, calm teal / blue-green brand family
/// (#0E7490 / #0E9F8E), subtle tonal accents, and clean typography.
class AppTokens {
  const AppTokens._();

  // Official Font Families (bundled OFL local assets with SF-Pro-like clarity)
  static const String fontBody = 'PlusJakartaSans';
  static const String fontKpi = 'Manrope';

  // Brand Palette — Calm Teal / Blue-Green Family (derived from BUSINZ logo)
  static const Color brandPrimary = Color(0xFF0E7490);
  static const Color brandDeep = Color(0xFF0A5C73);
  static const Color brandSecondary = Color(0xFF0E9F8E);
  static const Color brandOcean = Color(0xFF0284C7);
  static const Color brandEmerald = Color(0xFF10B981);
  static const Color brand = brandPrimary;
  static const Color brandHover = Color(0xFF0891B2);
  static const Color brandTint = Color(0xFFE7F6F5);
  static const Color brandSoft = Color(0xFFD2F0ED);
  static const Color cobaltAccent = Color(0xFF0E7490);
  static const Color cobaltDeep = Color(0xFF0A5C73);
  static const Color solarAccent = Color(0xFFF39C12);

  // Neutral Light Surfaces (Airy Cool-White / Frosted Mist Canvas)
  static const Color bgLight = Color(0xFFF4F8FA);
  static const Color surfaceLight = Color(0xFFFFFFFF);
  static const Color surfaceGlassLight = Color(0xEBFFFFFF);
  static const Color surfaceSubtleLight = Color(0xFFEEF4F7);
  static const Color borderLight = Color(0xFFE5EEF2);
  static const Color textPrimaryLight = Color(0xFF0F172A);
  static const Color textSecondaryLight = Color(0xFF64748B);
  static const Color textMutedLight = textSecondaryLight;

  // Neutral Dark Surfaces
  static const Color bgDark = Color(0xFF0B1117);
  static const Color surfaceDark = Color(0xFF121B24);
  static const Color surfaceGlassDark = Color(0xE0121B24);
  static const Color surfaceSubtleDark = Color(0xFF1A2633);
  static const Color borderDark = Color(0xFF253445);
  static const Color textPrimaryDark = Color(0xFFF1F5F9);
  static const Color textSecondaryDark = Color(0xFF94A3B8);

  // Calm Minimal Tonal Accents (Light Mint, Soft Blue, Pale Lavender, Pale Beige)
  static const Color pastelMint = Color(0xFFE6F6F3);
  static const Color pastelMintDark = Color(0xFF102A27);
  static const Color pastelBlue = Color(0xFFEAF5FA);
  static const Color pastelBlueDark = Color(0xFF112636);
  static const Color pastelLavender = Color(0xFFF1F0FA);
  static const Color pastelLavenderDark = Color(0xFF1F1C33);
  static const Color pastelAmber = Color(0xFFF7F2E7);
  static const Color pastelAmberDark = Color(0xFF2E2516);
  static const Color pastelRose = Color(0xFFFCEEEF);
  static const Color pastelRoseDark = Color(0xFF331A21);

  // Semantic Status Colors (Calm, Readable, High Contrast)
  static const Color success = Color(0xFF15803D);
  static const Color successBg = Color(0xFFDCFCE7);
  static const Color warning = Color(0xFFD97706);
  static const Color warningBg = Color(0xFFFEF3C7);
  static const Color danger = Color(0xFFDC2626);
  static const Color dangerBg = Color(0xFFFEE2E2);
  static const Color info = Color(0xFF0284C7);
  static const Color infoBg = Color(0xFFE0F2FE);
  static const Color violet = Color(0xFF0E7490);
  static const Color violetBg = Color(0xFFE7F6F5);

  // Spacing Scale: 4, 8, 12, 16, 20, 24, 32
  static const double spaceXs = 4;
  static const double spaceSm = 8;
  static const double spaceMd = 12;
  static const double spaceLg = 16;
  static const double spaceXl = 20;
  static const double space2xl = 24;
  static const double space3xl = 32;

  // Geometry / Corner Radii (Apple-like soft generous rounding)
  static const double radiusSm = 10;
  static const double radiusInput = 14;
  static const double radiusButton = 14;
  static const double radiusCard = 20;
  static const double radiusCardLg = 24;
  static const double radiusDialog = 22;
  static const double radiusSheet = 26;
  static const double radiusPill = 999;

  // Responsive Breakpoints
  static const double tabletBreakpoint = 700;
  static const double desktopBreakpoint = 1024;

  // Floating Frosted Bottom Navigation Clearance (zero overlap)
  static const double floatingNavClearance = 96;

  // Ultra-Soft Apple-Style Ambient Shadows
  static List<BoxShadow> cardShadow(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    if (isDark) return const [];
    return const [
      BoxShadow(
        color: Color(0x090F172A),
        blurRadius: 20,
        offset: Offset(0, 6),
      ),
      BoxShadow(
        color: Color(0x050E7490),
        blurRadius: 4,
        offset: Offset(0, 1),
      ),
    ];
  }

  static List<BoxShadow> floatingNavShadow(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return [
      BoxShadow(
        color: isDark ? const Color(0x66000000) : const Color(0x140F172A),
        blurRadius: 30,
        offset: const Offset(0, 10),
      ),
      BoxShadow(
        color: isDark ? const Color(0x33000000) : const Color(0x0A0E7490),
        blurRadius: 8,
        offset: const Offset(0, 2),
      ),
    ];
  }

  /// Tabular KPI typography using Manrope.
  static TextStyle kpiStyle(
    BuildContext context, {
    double size = 24,
    Color? color,
  }) =>
      TextStyle(
        fontFamily: fontKpi,
        fontSize: size,
        fontWeight: FontWeight.w800,
        letterSpacing: -0.5,
        height: 1.12,
        color: color ?? Theme.of(context).colorScheme.onSurface,
        fontFeatures: const [FontFeature.tabularFigures()],
      );

  static Color pastelFor(BuildContext context, Color lightPastel) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    if (!isDark) return lightPastel;
    if (lightPastel == pastelMint) return pastelMintDark;
    if (lightPastel == pastelBlue) return pastelBlueDark;
    if (lightPastel == pastelLavender) return pastelLavenderDark;
    if (lightPastel == pastelAmber) return pastelAmberDark;
    if (lightPastel == pastelRose) return pastelRoseDark;
    return surfaceSubtleDark;
  }
}
