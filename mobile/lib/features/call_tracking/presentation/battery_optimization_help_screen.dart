import 'package:flutter/material.dart';

import '../../../core/theme/app_tokens.dart';
import '../../../core/widgets/apple_glass.dart';
import '../../../core/widgets/businz_design_system.dart';

class _BrandBatteryGuide {
  const _BrandBatteryGuide({
    required this.brand,
    required this.osLabel,
    required this.keywords,
    required this.steps,
  });

  final String brand;
  final String osLabel;
  final List<String> keywords;
  final List<String> steps;
}

const _batteryGuides = <_BrandBatteryGuide>[
  _BrandBatteryGuide(
    brand: 'Vivo',
    osLabel: 'Funtouch OS / OriginOS / iQOO',
    keywords: ['vivo', 'iqoo'],
    steps: [
      'Open Phone Settings → Battery → Background power consumption management.',
      'Find BUSINZ HRMS and select "Don\'t restrict background power usage" (or "High background power consumption").',
      'Open Settings → Apps → BUSINZ HRMS → Battery → select "Unrestricted".',
      'If available, open iManager → App management → Autostart → turn ON BUSINZ HRMS.',
    ],
  ),
  _BrandBatteryGuide(
    brand: 'Oppo',
    osLabel: 'ColorOS',
    keywords: ['oppo'],
    steps: [
      'Open Settings → Apps → App management → BUSINZ HRMS → Battery usage.',
      'Turn ON "Allow background activity" and "Allow auto-launch".',
      'Turn OFF "Optimize battery use" (or set to "Don\'t optimize").',
      'Open Recent Apps, swipe down or tap the 3-dot menu on BUSINZ HRMS, and tap "Lock" if available.',
    ],
  ),
  _BrandBatteryGuide(
    brand: 'Redmi',
    osLabel: 'MIUI / HyperOS (Xiaomi / POCO)',
    keywords: ['xiaomi', 'redmi', 'poco'],
    steps: [
      'Open Settings → Apps → Manage apps → BUSINZ HRMS.',
      'Tap "Autostart" (or "Background autostart") and turn it ON.',
      'Tap "Battery saver" and select "No restrictions".',
      'In Recent Apps, long-press BUSINZ HRMS and tap the Lock icon so the system does not close background sync.',
    ],
  ),
  _BrandBatteryGuide(
    brand: 'Realme',
    osLabel: 'Realme UI',
    keywords: ['realme'],
    steps: [
      'Open Settings → Apps → App management → BUSINZ HRMS → Battery usage.',
      'Enable "Allow foreground activity", "Allow background activity", and "Allow auto-launch".',
      'Open Settings → Battery → More settings → Optimize battery use → set BUSINZ HRMS to "Don\'t optimize".',
    ],
  ),
  _BrandBatteryGuide(
    brand: 'Samsung',
    osLabel: 'One UI',
    keywords: ['samsung'],
    steps: [
      'Open Settings → Apps → BUSINZ HRMS → Battery → select "Unrestricted".',
      'Open Settings → Battery and device care → Battery → Background usage limits.',
      'Tap "Never sleeping apps", tap "+", and add BUSINZ HRMS.',
    ],
  ),
];

class BatteryOptimizationHelpScreen extends StatelessWidget {
  const BatteryOptimizationHelpScreen({
    super.key,
    required this.onOpenBatterySettings,
    required this.onOpenAppSettings,
    this.detectedManufacturer = '',
  });

  final VoidCallback onOpenBatterySettings;
  final VoidCallback onOpenAppSettings;
  final String detectedManufacturer;

  @override
  Widget build(BuildContext context) {
    final mfgLower = detectedManufacturer.trim().toLowerCase();
    final orderedGuides = [..._batteryGuides]..sort((a, b) {
        final aMatch = a.keywords.any(mfgLower.contains) ? 0 : 1;
        final bMatch = b.keywords.any(mfgLower.contains) ? 0 : 1;
        return aMatch.compareTo(bMatch);
      });

    return Scaffold(
      appBar: AppBar(
        title: const Text('Battery Settings Help'),
      ),
      body: BusinzGlassBackdrop(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
          children: [
            BusinzGlossCard(
              borderRadius: AppTokens.radiusCard,
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      BusinzGlossIconBadge(
                        icon: Icons.battery_saver_rounded,
                        iconColor: AppTokens.brandPrimary,
                        tintColor: AppTokens.pastelFor(
                            context, AppTokens.pastelMint),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            const Text(
                              'Keep 15-Minute Sync Reliable',
                              style: TextStyle(
                                fontSize: 16,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              'Some Android phones pause background sync to save battery. Allow Unrestricted battery for BUSINZ HRMS.',
                              style: Theme.of(context).textTheme.bodySmall,
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      Expanded(
                        child: FilledButton.icon(
                          onPressed: onOpenBatterySettings,
                          icon: const Icon(Icons.settings_outlined, size: 18),
                          label: const Text('Battery Settings'),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: onOpenAppSettings,
                          icon: const Icon(Icons.tune_rounded, size: 18),
                          label: const Text('App Info'),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),
            for (final guide in orderedGuides) ...[
              _BrandGuideCard(
                guide: guide,
                isDetectedPhone: guide.keywords.any(mfgLower.contains),
              ),
              const SizedBox(height: 10),
            ],
          ],
        ),
      ),
    );
  }
}

class _BrandGuideCard extends StatelessWidget {
  const _BrandGuideCard({
    required this.guide,
    required this.isDetectedPhone,
  });

  final _BrandBatteryGuide guide;
  final bool isDetectedPhone;

  @override
  Widget build(BuildContext context) {
    return BusinzGlossCard(
      borderRadius: AppTokens.radiusCard,
      borderColor: isDetectedPhone
          ? AppTokens.brandPrimary.withValues(alpha: 0.45)
          : null,
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  '${guide.brand} (${guide.osLabel})',
                  style: const TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
              if (isDetectedPhone)
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 3,
                  ),
                  decoration: BoxDecoration(
                    color: AppTokens.pastelFor(context, AppTokens.pastelMint),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: const Text(
                    'Your Phone',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w800,
                      color: AppTokens.brandDeep,
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 10),
          for (var i = 0; i < guide.steps.length; i++)
            Padding(
              padding: EdgeInsets.only(bottom: i == guide.steps.length - 1 ? 0 : 7),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 22,
                    height: 22,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: AppTokens.pastelFor(context, AppTokens.pastelBlue),
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      '${i + 1}',
                      style: const TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w800,
                        color: AppTokens.brandPrimary,
                      ),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      guide.steps[i],
                      style: const TextStyle(fontSize: 13.5, height: 1.38),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
