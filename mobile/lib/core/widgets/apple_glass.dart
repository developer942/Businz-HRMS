import 'dart:ui' show ImageFilter;

import 'package:flutter/material.dart';

import '../theme/app_tokens.dart';

/// Apple Liquid Glass / iOS 26 luminous ambient mesh backdrop.
/// Provides subtle soft cyan, sky, and mint light pools behind frosted glass
/// surfaces so translucent cards, pills, and the floating dock genuinely refract
/// and glow with crisp glossy depth in both light and dark modes.
class BusinzGlassBackdrop extends StatelessWidget {
  const BusinzGlassBackdrop({
    super.key,
    required this.child,
    this.intensity = 1.0,
  });

  final Widget child;
  final double intensity;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return Stack(
      fit: StackFit.expand,
      children: [
        // Cache static gradient + 4 ambient radial shaders in their own GPU layer
        // so scrolling and tap ripples NEVER repaint the full-screen background.
        RepaintBoundary(
          child: DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: isDark
                    ? const [
                        Color(0xFF071018),
                        Color(0xFF0B1622),
                        Color(0xFF08131D),
                      ]
                    : const [
                        Color(0xFFEAF5F8),
                        Color(0xFFF3F8FC),
                        Color(0xFFECF4FA),
                      ],
              ),
            ),
            child: CustomPaint(
              isComplex: true,
              willChange: false,
              painter: _AppleAmbientMeshPainter(
                isDark: isDark,
                intensity: intensity,
              ),
            ),
          ),
        ),
        child,
      ],
    );
  }
}

class _AppleAmbientMeshPainter extends CustomPainter {
  const _AppleAmbientMeshPainter({
    required this.isDark,
    this.intensity = 1.0,
  });

  final bool isDark;
  final double intensity;

  @override
  void paint(Canvas canvas, Size size) {
    final k = intensity.clamp(0.4, 1.5);

    void drawOrb(Offset center, double radius, Color color) {
      final rect = Rect.fromCircle(center: center, radius: radius);
      final paint = Paint()
        ..shader = RadialGradient(
          colors: [color, color.withValues(alpha: 0)],
          stops: const [0.0, 1.0],
        ).createShader(rect);
      canvas.drawCircle(center, radius, paint);
    }

    if (isDark) {
      drawOrb(
        Offset(size.width * 0.88, size.height * 0.08),
        size.width * 0.68,
        const Color(0xFF0E7490).withValues(alpha: 0.24 * k),
      );
      drawOrb(
        Offset(size.width * 0.08, size.height * 0.36),
        size.width * 0.62,
        const Color(0xFF0284C7).withValues(alpha: 0.16 * k),
      );
      drawOrb(
        Offset(size.width * 0.78, size.height * 0.84),
        size.width * 0.70,
        const Color(0xFF0E9F8E).withValues(alpha: 0.18 * k),
      );
    } else {
      drawOrb(
        Offset(size.width * 0.88, size.height * 0.07),
        size.width * 0.72,
        const Color(0xFF7CE3DE).withValues(alpha: 0.32 * k),
      );
      drawOrb(
        Offset(size.width * 0.06, size.height * 0.34),
        size.width * 0.64,
        const Color(0xFF93D5FA).withValues(alpha: 0.28 * k),
      );
      drawOrb(
        Offset(size.width * 0.82, size.height * 0.78),
        size.width * 0.74,
        const Color(0xFF8BE8D5).withValues(alpha: 0.26 * k),
      );
      drawOrb(
        Offset(size.width * 0.22, size.height * 0.92),
        size.width * 0.56,
        const Color(0xFFAAD8FF).withValues(alpha: 0.22 * k),
      );
    }
  }

  @override
  bool shouldRepaint(covariant _AppleAmbientMeshPainter oldDelegate) =>
      oldDelegate.isDark != isDark || oldDelegate.intensity != intensity;
}

/// Reusable Apple Liquid Glass container featuring:
/// - Translucent frosted glass gradient fill
/// - Optional real BackdropFilter Gaussian blur for hero surfaces & floating chrome
/// - Curved top-edge specular gloss reflection + bright crystal bevel rim
/// - Soft layered Apple elevation shadows
class BusinzGlossCard extends StatelessWidget {
  const BusinzGlossCard({
    super.key,
    required this.child,
    this.borderRadius = AppTokens.radiusCard,
    this.padding,
    this.margin,
    this.tintColor,
    this.blur = false,
    this.blurSigma = 18,
    this.glossStrength = 1.0,
    this.onTap,
    this.borderColor,
    this.shadows,
  });

  final Widget child;
  final double borderRadius;
  final EdgeInsetsGeometry? padding;
  final EdgeInsetsGeometry? margin;
  final Color? tintColor;
  final bool blur;
  final double blurSigma;
  final double glossStrength;
  final VoidCallback? onTap;
  final Color? borderColor;
  final List<BoxShadow>? shadows;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final radius = BorderRadius.circular(borderRadius);

    final Color topFill;
    final Color bottomFill;
    if (isDark) {
      final base = tintColor != null
          ? Color.lerp(const Color(0xFF13202C), tintColor, 0.22)!
          : const Color(0xFF14212D);
      topFill = base.withValues(alpha: blur ? 0.74 : 0.88);
      bottomFill =
          const Color(0xFF0E1924).withValues(alpha: blur ? 0.64 : 0.84);
    } else {
      final bottomBase = tintColor != null
          ? Color.lerp(Colors.white, tintColor, 0.34)!
          : const Color(0xFFF6FBFC);
      topFill = Colors.white.withValues(alpha: blur ? 0.78 : 0.90);
      bottomFill = bottomBase.withValues(alpha: blur ? 0.58 : 0.76);
    }

    Widget inner = CustomPaint(
      foregroundPainter: AppleSpecularRimPainter(
        borderRadius: borderRadius,
        isDark: isDark,
        glossStrength: glossStrength,
        overrideBorderColor: borderColor,
      ),
      child: padding != null ? Padding(padding: padding!, child: child) : child,
    );

    if (onTap != null) {
      inner = Material(
        color: Colors.transparent,
        borderRadius: radius,
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          borderRadius: radius,
          splashColor: AppTokens.brandPrimary.withValues(alpha: 0.08),
          highlightColor: Colors.white.withValues(alpha: isDark ? 0.06 : 0.28),
          child: inner,
        ),
      );
    }

    Widget surface = Container(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [topFill, bottomFill],
        ),
        borderRadius: radius,
      ),
      child: inner,
    );

    if (blur) {
      surface = ClipRRect(
        borderRadius: radius,
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: blurSigma, sigmaY: blurSigma),
          child: surface,
        ),
      );
    } else {
      surface = ClipRRect(borderRadius: radius, child: surface);
    }

    return Container(
      margin: margin,
      decoration: BoxDecoration(
        borderRadius: radius,
        boxShadow: shadows ?? AppTokens.glassCardShadow(context),
      ),
      child: surface,
    );
  }
}

/// Paints Apple's signature Liquid Glass top specular reflection sheen
/// and luminous top-left → bottom-right crystal bevel rim stroke.
class AppleSpecularRimPainter extends CustomPainter {
  const AppleSpecularRimPainter({
    required this.borderRadius,
    required this.isDark,
    this.glossStrength = 1.0,
    this.isColoredSurface = false,
    this.overrideBorderColor,
  });

  final double borderRadius;
  final bool isDark;
  final double glossStrength;
  final bool isColoredSurface;
  final Color? overrideBorderColor;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.width <= 2 || size.height <= 2) return;

    final rect = Offset.zero & size;
    final rrect = RRect.fromRectAndRadius(rect, Radius.circular(borderRadius));

    // 1. Subtle curved top specular sheen (Apple glossy reflection highlight)
    if (glossStrength > 0) {
      canvas.save();
      canvas.clipRRect(rrect);

      final sheenHeight = (size.height * 0.44).clamp(16.0, 68.0);
      final sheenAlphaTop = isColoredSurface
          ? (0.28 * glossStrength).clamp(0.0, 0.45)
          : (isDark ? 0.11 * glossStrength : 0.62 * glossStrength)
              .clamp(0.0, 0.78);
      final sheenAlphaMid = isColoredSurface
          ? (0.08 * glossStrength).clamp(0.0, 0.2)
          : (isDark ? 0.03 * glossStrength : 0.16 * glossStrength)
              .clamp(0.0, 0.3);

      final sheenPaint = Paint()
        ..shader = LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [
            Colors.white.withValues(alpha: sheenAlphaTop),
            Colors.white.withValues(alpha: sheenAlphaMid),
            Colors.white.withValues(alpha: 0.0),
          ],
          stops: const [0.0, 0.55, 1.0],
        ).createShader(Rect.fromLTWH(0, 0, size.width, sheenHeight));

      final sheenPath = Path()
        ..moveTo(0, 0)
        ..lineTo(size.width, 0)
        ..lineTo(size.width, sheenHeight * 0.72)
        ..quadraticBezierTo(
          size.width * 0.5,
          sheenHeight * 1.12,
          0,
          sheenHeight * 0.72,
        )
        ..close();

      canvas.drawPath(sheenPath, sheenPaint);
      canvas.restore();
    }

    // 2. Luminous crystal gradient border rim (bright specular top-left, soft bottom-right)
    final strokeRect = rect.deflate(0.6);
    final strokeRRect = RRect.fromRectAndRadius(
      strokeRect,
      Radius.circular((borderRadius - 0.6).clamp(0, borderRadius)),
    );

    final borderPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.2;

    if (overrideBorderColor != null) {
      borderPaint.shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [
          Colors.white.withValues(alpha: isDark ? 0.28 : 0.92),
          overrideBorderColor!,
        ],
      ).createShader(rect);
    } else if (isColoredSurface) {
      borderPaint.shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [
          Colors.white.withValues(alpha: 0.48),
          Colors.white.withValues(alpha: 0.12),
          Colors.white.withValues(alpha: 0.04),
        ],
        stops: const [0.0, 0.45, 1.0],
      ).createShader(rect);
    } else if (isDark) {
      borderPaint.shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [
          Colors.white.withValues(alpha: 0.24),
          const Color(0xFF2DD4BF).withValues(alpha: 0.14),
          Colors.white.withValues(alpha: 0.06),
        ],
        stops: const [0.0, 0.48, 1.0],
      ).createShader(rect);
    } else {
      borderPaint.shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [
          Colors.white.withValues(alpha: 0.98),
          const Color(0xFFE0F1F5).withValues(alpha: 0.85),
          const Color(0xFFBFDCE4).withValues(alpha: 0.65),
        ],
        stops: const [0.0, 0.52, 1.0],
      ).createShader(rect);
    }

    canvas.drawRRect(strokeRRect, borderPaint);
  }

  @override
  bool shouldRepaint(covariant AppleSpecularRimPainter oldDelegate) =>
      oldDelegate.borderRadius != borderRadius ||
      oldDelegate.isDark != isDark ||
      oldDelegate.glossStrength != glossStrength ||
      oldDelegate.isColoredSurface != isColoredSurface ||
      oldDelegate.overrideBorderColor != overrideBorderColor;
}

/// Jewel-like Apple glossy icon squircle with subtle top shine & crystal rim.
class BusinzGlossIconBadge extends StatelessWidget {
  const BusinzGlossIconBadge({
    super.key,
    required this.icon,
    required this.iconColor,
    required this.tintColor,
    this.size = 40,
    this.iconSize = 20,
    this.radius = 13,
  });

  final IconData icon;
  final Color iconColor;
  final Color tintColor;
  final double size;
  final double iconSize;
  final double radius;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final topColor = isDark
        ? Color.lerp(tintColor, Colors.white, 0.12)!
        : Color.lerp(Colors.white, tintColor, 0.55)!;
    final bottomColor = isDark
        ? tintColor
        : Color.lerp(tintColor, iconColor, 0.10)!;

    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [topColor, bottomColor],
        ),
        borderRadius: BorderRadius.circular(radius),
        boxShadow: isDark
            ? null
            : [
                BoxShadow(
                  color: iconColor.withValues(alpha: 0.12),
                  blurRadius: 8,
                  offset: const Offset(0, 3),
                ),
              ],
      ),
      child: CustomPaint(
        foregroundPainter: AppleSpecularRimPainter(
          borderRadius: radius,
          isDark: isDark,
          glossStrength: 0.85,
        ),
        child: Center(
          child: Icon(icon, size: iconSize, color: iconColor),
        ),
      ),
    );
  }
}
