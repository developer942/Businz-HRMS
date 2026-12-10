import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../app/providers.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/widgets/apple_glass.dart';
import '../../shared/presentation/async_content.dart';
import 'ceo_settings_widgets.dart';

class CeoIntegrationsScreen extends ConsumerStatefulWidget {
  const CeoIntegrationsScreen({super.key});

  @override
  ConsumerState<CeoIntegrationsScreen> createState() =>
      _CeoIntegrationsScreenState();
}

class _CeoIntegrationsScreenState extends ConsumerState<CeoIntegrationsScreen> {
  late Future<_IntegrationsStatusBundle> _future;

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  Map<String, dynamic> _unwrap(Map<String, dynamic> raw) {
    final data = raw['data'];
    return data is Map ? Map<String, dynamic>.from(data) : raw;
  }

  Future<_IntegrationsStatusBundle> _load() async {
    final repo = ref.read(hrmsRepositoryProvider);
    final res = await Future.wait<Map<String, dynamic>>([
      repo.whatsappConfig().catchError((_) => <String, dynamic>{}),
      repo.smtpConfig().catchError((_) => <String, dynamic>{}),
      repo.aiStatus().catchError((_) => <String, dynamic>{}),
      repo.metaAdsConfig().catchError((_) => <String, dynamic>{}),
      repo.accountingConfig().catchError((_) => <String, dynamic>{}),
      repo.biometricsConfig().catchError((_) => <String, dynamic>{}),
      repo.smsOtpConfig().catchError((_) => <String, dynamic>{}),
    ]);

    return _IntegrationsStatusBundle(
      whatsapp: _unwrap(res[0]),
      smtp: _unwrap(res[1]),
      gemini: _unwrap(res[2]),
      metaAds: _unwrap(res[3]),
      accounting: _unwrap(res[4]),
      biometrics: _unwrap(res[5]),
      smsOtp: _unwrap(res[6]),
    );
  }

  void _reload() => setState(() => _future = _load());

  Future<void> _openSheet(Widget sheet) async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => sheet,
    );
    if (saved == true && mounted) {
      _reload();
    }
  }

  @override
  Widget build(BuildContext context) {
    return CeoOnlyGuard(
      featureTitle: 'Integrations',
      child: FutureBuilder<_IntegrationsStatusBundle>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.hasError) {
            return AppErrorView(error: snapshot.error!, onRetry: _reload);
          }
          final b = snapshot.data!;
          // Strict parity with Web IntegrationsSettings.tsx:
          // Only treat an integration as Connected when the backend explicitly
          // reports `isConfigured: true` (or `configured: true` for SMTP).
          final waConnected = b.whatsapp['isConfigured'] == true;
          final smtpConnected =
              b.smtp['configured'] == true || b.smtp['isConfigured'] == true;
          final aiConnected = b.gemini['isConfigured'] == true;
          final metaConnected = b.metaAds['isConfigured'] == true;
          final accConnected = b.accounting['isConfigured'] == true;
          final bioConnected = b.biometrics['isConfigured'] == true;
          final smsConnected = b.smsOtp['isConfigured'] == true;

          final connectedCount = [
            waConnected,
            smtpConnected,
            aiConnected,
            metaConnected,
            accConnected,
            bioConnected,
            smsConnected,
          ].where((v) => v).length;

          final waPhone = (b.whatsapp['phoneNumberId'] ?? '').toString().trim();
          final waWaba = (b.whatsapp['wabaId'] ?? '').toString().trim();
          final aiModel =
              (b.gemini['model'] ?? 'gemini-3.5-flash-lite').toString().trim();
          final aiMaskedKey =
              (b.gemini['maskedApiKey'] ?? '').toString().trim();
          final smtpEmail = (b.smtp['senderEmail'] ?? '').toString().trim();
          final smtpHost =
              (b.smtp['smtpHost'] ?? 'smtp.gmail.com').toString().trim();
          final smtpPort = (b.smtp['smtpPort'] ?? 587).toString().trim();

          return RefreshIndicator(
            onRefresh: () async {
              _reload();
              await _future;
            },
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 40),
              children: [
                CeoGlassPanel(
                  margin: const EdgeInsets.only(bottom: 14),
                  child: Row(
                    children: [
                      Expanded(
                        child: CeoMetricTile(
                          label: 'Connected',
                          value: '$connectedCount / 7',
                          accent: const Color(0xFF22C55E),
                        ),
                      ),
                      const SizedBox(width: 10),
                      const Expanded(
                        child: CeoMetricTile(
                          label: 'Encryption',
                          value: 'AES-256',
                        ),
                      ),
                    ],
                  ),
                ),
                _IntegrationTileCard(
                  icon: Icons.forum_rounded,
                  tint: const Color(0xFF22C55E),
                  title: 'WhatsApp Cloud API',
                  subtitle: waConnected
                      ? 'Phone ID: $waPhone${waWaba.isNotEmpty ? '\nWABA ID: $waWaba • Token saved' : ' • Token saved'}'
                      : 'CRM inbox, templates & bulk broadcasts',
                  connected: waConnected,
                  onConfigure: () => _openSheet(
                    _WhatsAppConfigSheet(initial: b.whatsapp),
                  ),
                ),
                _IntegrationTileCard(
                  icon: Icons.smart_toy_rounded,
                  tint: const Color(0xFF0EA5E9),
                  title: 'Google Gemini AI',
                  subtitle: aiConnected
                      ? 'Model: $aiModel${aiMaskedKey.isNotEmpty ? '\nAPI Key: $aiMaskedKey' : ' • API Key saved'}'
                      : 'CEO Chat Bot & Contact Card OCR scanner',
                  connected: aiConnected,
                  onConfigure: () => _openSheet(
                    _GeminiConfigSheet(initial: b.gemini),
                  ),
                ),
                _IntegrationTileCard(
                  icon: Icons.mail_outline_rounded,
                  tint: const Color(0xFFEF4444),
                  title: 'Gmail / SMTP Mail',
                  subtitle: smtpConnected
                      ? '$smtpEmail\n$smtpHost:$smtpPort • Password saved'
                      : 'Login OTP, payslip emails & automated alerts',
                  connected: smtpConnected,
                  onConfigure: () => _openSheet(
                    _SmtpConfigSheet(initial: b.smtp),
                  ),
                ),
                _IntegrationTileCard(
                  icon: Icons.sms_outlined,
                  tint: const Color(0xFFF59E0B),
                  title: 'DLT SMS OTP Gateway',
                  subtitle: smsConnected
                      ? '${b.smsOtp['provider'] ?? 'MSG91'} • Sender: ${b.smsOtp['senderId'] ?? '—'}'
                      : 'MSG91 / Fast2SMS / DLT compliant OTP delivery',
                  connected: smsConnected,
                  onConfigure: () => _openSheet(
                    _SmsOtpConfigSheet(initial: b.smsOtp),
                  ),
                ),
                _IntegrationTileCard(
                  icon: Icons.campaign_outlined,
                  tint: const Color(0xFF6366F1),
                  title: 'Meta Ads Lead Sync',
                  subtitle: metaConnected
                      ? 'Business: ${b.metaAds['businessId'] ?? '—'} • Ad Acc: ${b.metaAds['adAccountId'] ?? '—'}'
                      : 'Auto-ingest hiring & sales leads from Meta',
                  connected: metaConnected,
                  onConfigure: () => _openSheet(
                    _MetaAdsConfigSheet(initial: b.metaAds),
                  ),
                ),
                _IntegrationTileCard(
                  icon: Icons.account_balance_outlined,
                  tint: const Color(0xFF14B8A6),
                  title: 'Tally & Zoho Books',
                  subtitle: accConnected
                      ? '${b.accounting['accountingProvider'] ?? 'Accounting Sync'} • ${b.accounting['autoSyncFrequency'] ?? ''}'
                      : 'Sync payroll ledgers & finance vouchers',
                  connected: accConnected,
                  onConfigure: () => _openSheet(
                    _AccountingConfigSheet(initial: b.accounting),
                  ),
                ),
                _IntegrationTileCard(
                  icon: Icons.fingerprint_rounded,
                  tint: const Color(0xFFF97316),
                  title: 'Biometric Gateway',
                  subtitle: bioConnected
                      ? '${b.biometrics['deviceBrand'] ?? 'Device'} • ${b.biometrics['deviceIp'] ?? ''}:${b.biometrics['devicePort'] ?? 4370}'
                      : 'LAN biometric punch & muster roll sync',
                  connected: bioConnected,
                  onConfigure: () => _openSheet(
                    _BiometricsConfigSheet(initial: b.biometrics),
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}

class _IntegrationsStatusBundle {
  const _IntegrationsStatusBundle({
    required this.whatsapp,
    required this.smtp,
    required this.gemini,
    required this.metaAds,
    required this.accounting,
    required this.biometrics,
    required this.smsOtp,
  });

  final Map<String, dynamic> whatsapp;
  final Map<String, dynamic> smtp;
  final Map<String, dynamic> gemini;
  final Map<String, dynamic> metaAds;
  final Map<String, dynamic> accounting;
  final Map<String, dynamic> biometrics;
  final Map<String, dynamic> smsOtp;
}

class _IntegrationTileCard extends StatelessWidget {
  const _IntegrationTileCard({
    required this.icon,
    required this.tint,
    required this.title,
    required this.subtitle,
    required this.connected,
    required this.onConfigure,
  });

  final IconData icon;
  final Color tint;
  final String title;
  final String subtitle;
  final bool connected;
  final VoidCallback onConfigure;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return CeoGlassPanel(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              BusinzGlossIconBadge(
                icon: icon,
                iconColor: tint,
                tintColor: tint.withValues(alpha: isDark ? 0.22 : 0.14),
                size: 40,
                iconSize: 20,
                radius: 12,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: FittedBox(
                            fit: BoxFit.scaleDown,
                            alignment: Alignment.centerLeft,
                            child: Text(
                              title,
                              maxLines: 1,
                              style: const TextStyle(
                                fontWeight: FontWeight.w800,
                                fontSize: 14.5,
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        CeoStatusChip(
                          label: connected ? 'Connected' : 'Not Set',
                          tone: connected ? 'success' : 'muted',
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      subtitle,
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.bodySmall?.copyWith(
                            height: 1.35,
                          ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          SizedBox(
            width: double.infinity,
            child: OutlinedButton.icon(
              onPressed: onConfigure,
              icon: const Icon(Icons.settings_outlined, size: 16),
              label: Text(connected ? 'Manage & Test' : 'Configure'),
            ),
          ),
        ],
      ),
    );
  }
}

class _SavedCredentialsBanner extends StatelessWidget {
  const _SavedCredentialsBanner({required this.lines});
  final List<String> lines;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final green = isDark ? const Color(0xFF4ADE80) : const Color(0xFF15803D);
    return Container(
      margin: const EdgeInsets.only(bottom: 14),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: green.withValues(alpha: isDark ? 0.12 : 0.08),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: green.withValues(alpha: 0.35)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.verified_user_rounded, size: 16, color: green),
              const SizedBox(width: 6),
              Text(
                'Connected · Encrypted on Server',
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w800,
                  color: green,
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          for (final line in lines)
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Text(
                line,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      height: 1.3,
                    ),
              ),
            ),
        ],
      ),
    );
  }
}

// =============================================================================
// 1. WhatsApp Cloud API Sheet
// =============================================================================

class _WhatsAppConfigSheet extends ConsumerStatefulWidget {
  const _WhatsAppConfigSheet({required this.initial});
  final Map<String, dynamic> initial;

  @override
  ConsumerState<_WhatsAppConfigSheet> createState() =>
      _WhatsAppConfigSheetState();
}

class _WhatsAppConfigSheetState extends ConsumerState<_WhatsAppConfigSheet> {
  late final TextEditingController _phoneIdCtrl;
  late final TextEditingController _wabaIdCtrl;
  final _tokenCtrl = TextEditingController();
  late final TextEditingController _webhookCtrl;
  bool _obscure = true;
  bool _busy = false;
  String? _statusMsg;
  bool _statusErr = false;

  bool get _isConfigured => widget.initial['isConfigured'] == true;

  @override
  void initState() {
    super.initState();
    _phoneIdCtrl = TextEditingController(
      text: (widget.initial['phoneNumberId'] ?? '').toString(),
    );
    _wabaIdCtrl = TextEditingController(
      text: (widget.initial['wabaId'] ?? '').toString(),
    );
    final rawWebhook = (widget.initial['webhookSecret'] ?? '').toString();
    _webhookCtrl = TextEditingController(
      text: rawWebhook == '••••••••' ? '' : rawWebhook,
    );
  }

  @override
  void dispose() {
    _phoneIdCtrl.dispose();
    _wabaIdCtrl.dispose();
    _tokenCtrl.dispose();
    _webhookCtrl.dispose();
    super.dispose();
  }

  Map<String, dynamic> _payload() => {
        'phoneNumberId': _phoneIdCtrl.text.trim(),
        'wabaId': _wabaIdCtrl.text.trim(),
        if (_tokenCtrl.text.trim().isNotEmpty)
          'accessToken': _tokenCtrl.text.trim(),
        if (_webhookCtrl.text.trim().isNotEmpty)
          'webhookSecret': _webhookCtrl.text.trim(),
      };

  Future<void> _test() async {
    if (_tokenCtrl.text.trim().isEmpty || _webhookCtrl.text.trim().isEmpty) {
      setState(() {
        _statusErr = true;
        _statusMsg =
            'Enter the Access Token and Webhook Verify Secret to run a live Meta handshake test.';
      });
      return;
    }
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      final res =
          await ref.read(hrmsRepositoryProvider).testWhatsappConnection(_payload());
      setState(() {
        _statusErr = false;
        _statusMsg =
            (res['message'] ?? 'WhatsApp handshake verified!').toString();
      });
    } catch (e) {
      setState(() {
        _statusErr = true;
        _statusMsg = e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      await ref.read(hrmsRepositoryProvider).saveWhatsappConfig(_payload());
      if (mounted) {
        showCeoToast(context, 'WhatsApp Cloud API saved & verified.');
        Navigator.pop(context, true);
      }
    } catch (e) {
      setState(() {
        _statusErr = true;
        _statusMsg = e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final savedWebhook =
        (widget.initial['webhookSecret'] ?? '').toString().isNotEmpty;
    return _IntegrationSheetFrame(
      title: 'WhatsApp Cloud API',
      busy: _busy,
      statusMessage: _statusMsg,
      statusIsError: _statusErr,
      onTest: _test,
      onSave: _save,
      children: [
        if (_isConfigured)
          _SavedCredentialsBanner(
            lines: [
              'Phone Number ID: ${widget.initial['phoneNumberId'] ?? '—'}',
              'WABA ID: ${widget.initial['wabaId'] ?? '—'}',
              'Access Token: •••••••••••••••• (Encrypted)',
              if (savedWebhook) 'Webhook Secret: •••••••• (Encrypted)',
            ],
          ),
        TextField(
          controller: _phoneIdCtrl,
          keyboardType: TextInputType.number,
          decoration: ceoFieldDecoration(context, label: 'Phone Number ID'),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _wabaIdCtrl,
          keyboardType: TextInputType.number,
          decoration: ceoFieldDecoration(context, label: 'WABA ID'),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _tokenCtrl,
          obscureText: _obscure,
          decoration: ceoFieldDecoration(
            context,
            label: 'Permanent Access Token',
            floatingLabelBehavior: FloatingLabelBehavior.always,
            hint: _isConfigured
                ? '•••••••••••••••• (Saved — paste new to update)'
                : 'EAAG…',
            helperText: _isConfigured
                ? 'Stored encrypted (AES-256). Re-enter only to rotate or test.'
                : null,
            suffixIcon: IconButton(
              onPressed: () => setState(() => _obscure = !_obscure),
              icon: Icon(
                _obscure
                    ? Icons.visibility_outlined
                    : Icons.visibility_off_outlined,
              ),
            ),
          ),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _webhookCtrl,
          decoration: ceoFieldDecoration(
            context,
            label: 'Webhook Verify Secret',
            floatingLabelBehavior: FloatingLabelBehavior.always,
            hint: savedWebhook
                ? '•••••••• (Saved — enter new to update)'
                : 'Enter webhook verify token',
          ),
        ),
      ],
    );
  }
}

// =============================================================================
// 2. Google Gemini AI Sheet
// =============================================================================

class _GeminiConfigSheet extends ConsumerStatefulWidget {
  const _GeminiConfigSheet({required this.initial});
  final Map<String, dynamic> initial;

  @override
  ConsumerState<_GeminiConfigSheet> createState() => _GeminiConfigSheetState();
}

class _GeminiConfigSheetState extends ConsumerState<_GeminiConfigSheet> {
  final _keyCtrl = TextEditingController();
  late String _chatModel;
  late String _ocrModel;
  List<String> _models = [
    'gemini-3.5-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-2.0-flash',
  ];
  bool _obscure = true;
  bool _busy = false;
  String? _statusMsg;
  bool _statusErr = false;

  bool get _isConfigured => widget.initial['isConfigured'] == true;

  @override
  void initState() {
    super.initState();
    _chatModel =
        (widget.initial['model'] ?? 'gemini-3.5-flash-lite').toString();
    _ocrModel =
        (widget.initial['ocrModel'] ?? 'gemini-3.5-flash-lite').toString();
    if (!_models.contains(_chatModel)) _models.insert(0, _chatModel);
    if (!_models.contains(_ocrModel)) _models.insert(0, _ocrModel);
  }

  @override
  void dispose() {
    _keyCtrl.dispose();
    super.dispose();
  }

  Future<void> _fetchModels() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      final res = await ref.read(hrmsRepositoryProvider).aiModels(
            apiKey: _keyCtrl.text.trim().isEmpty ? null : _keyCtrl.text.trim(),
          );
      final data = res['data'] is Map ? res['data'] as Map : res;
      final list = (data['models'] is List ? data['models'] as List : const [])
          .map((e) =>
              e is Map ? (e['id'] ?? e['name'] ?? '').toString() : e.toString())
          .where((s) => s.isNotEmpty)
          .toList();
      if (mounted) {
        setState(() {
          if (list.isNotEmpty) {
            _models = list.toSet().toList();
            if (!_models.contains(_chatModel)) _chatModel = _models.first;
            if (!_models.contains(_ocrModel)) _ocrModel = _models.first;
          }
          _statusErr = false;
          _statusMsg = 'Verified! Loaded ${_models.length} Gemini model(s).';
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _statusErr = true;
          _statusMsg = e.toString();
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      await ref.read(hrmsRepositoryProvider).saveAiConfig({
        if (_keyCtrl.text.trim().isNotEmpty) 'apiKey': _keyCtrl.text.trim(),
        'model': _chatModel,
        'ocrModel': _ocrModel,
      });
      if (mounted) {
        showCeoToast(context, 'Gemini AI configuration saved.');
        Navigator.pop(context, true);
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _statusErr = true;
          _statusMsg = e.toString();
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final maskedKey = (widget.initial['maskedApiKey'] ?? '').toString().trim();
    return _IntegrationSheetFrame(
      title: 'Google Gemini AI',
      busy: _busy,
      statusMessage: _statusMsg,
      statusIsError: _statusErr,
      testLabel: 'Test & Models',
      onTest: _fetchModels,
      onSave: _save,
      children: [
        if (_isConfigured)
          _SavedCredentialsBanner(
            lines: [
              'API Key: ${maskedKey.isNotEmpty ? maskedKey : '•••••••••••••••• (Saved)'}',
              'Chat Bot Model: $_chatModel',
              'Card OCR Model: $_ocrModel',
            ],
          ),
        TextField(
          controller: _keyCtrl,
          obscureText: _obscure,
          decoration: ceoFieldDecoration(
            context,
            label: 'Gemini API Key',
            floatingLabelBehavior: FloatingLabelBehavior.always,
            hint: _isConfigured
                ? '${maskedKey.isNotEmpty ? maskedKey : '••••••••••••'} (Leave blank to keep)'
                : 'AIza…',
            suffixIcon: IconButton(
              onPressed: () => setState(() => _obscure = !_obscure),
              icon: Icon(
                _obscure
                    ? Icons.visibility_outlined
                    : Icons.visibility_off_outlined,
              ),
            ),
          ),
        ),
        const SizedBox(height: 10),
        DropdownButtonFormField<String>(
          initialValue: _chatModel,
          decoration: ceoFieldDecoration(context, label: 'Chat Bot Model'),
          items: _models
              .map((m) => DropdownMenuItem(value: m, child: Text(m)))
              .toList(),
          onChanged: (v) {
            if (v != null) setState(() => _chatModel = v);
          },
        ),
        const SizedBox(height: 10),
        DropdownButtonFormField<String>(
          initialValue: _ocrModel,
          decoration:
              ceoFieldDecoration(context, label: 'Card Scanner OCR Model'),
          items: _models
              .map((m) => DropdownMenuItem(value: m, child: Text(m)))
              .toList(),
          onChanged: (v) {
            if (v != null) setState(() => _ocrModel = v);
          },
        ),
      ],
    );
  }
}

// =============================================================================
// 3. Google Workspace / Gmail SMTP Sheet
// =============================================================================

class _SmtpConfigSheet extends ConsumerStatefulWidget {
  const _SmtpConfigSheet({required this.initial});
  final Map<String, dynamic> initial;

  @override
  ConsumerState<_SmtpConfigSheet> createState() => _SmtpConfigSheetState();
}

class _SmtpConfigSheetState extends ConsumerState<_SmtpConfigSheet> {
  late final TextEditingController _hostCtrl;
  late final TextEditingController _portCtrl;
  late final TextEditingController _emailCtrl;
  late final TextEditingController _nameCtrl;
  final _passCtrl = TextEditingController();
  final _testToCtrl = TextEditingController();
  bool _obscure = true;
  bool _busy = false;
  String? _statusMsg;
  bool _statusErr = false;

  bool get _isConfigured =>
      widget.initial['configured'] == true ||
      widget.initial['isConfigured'] == true;

  @override
  void initState() {
    super.initState();
    _hostCtrl = TextEditingController(
      text: (widget.initial['smtpHost'] ?? 'smtp.gmail.com').toString(),
    );
    _portCtrl = TextEditingController(
      text: '${(widget.initial['smtpPort'] as num?)?.toInt() ?? 587}',
    );
    _emailCtrl = TextEditingController(
      text: (widget.initial['senderEmail'] ?? '').toString(),
    );
    _nameCtrl = TextEditingController(
      text: (widget.initial['senderName'] ?? 'Businz HRMS').toString(),
    );
  }

  @override
  void dispose() {
    _hostCtrl.dispose();
    _portCtrl.dispose();
    _emailCtrl.dispose();
    _nameCtrl.dispose();
    _passCtrl.dispose();
    _testToCtrl.dispose();
    super.dispose();
  }

  Map<String, dynamic> _payload({bool includeTest = false}) {
    final port = int.tryParse(_portCtrl.text.trim()) ?? 587;
    return {
      'smtpHost': _hostCtrl.text.trim(),
      'smtpPort': port,
      'secure': port == 465,
      'senderEmail': _emailCtrl.text.trim(),
      'senderName': _nameCtrl.text.trim(),
      if (_passCtrl.text.trim().isNotEmpty)
        'appPassword': _passCtrl.text.replaceAll(' ', ''),
      if (includeTest && _testToCtrl.text.trim().isNotEmpty)
        'testRecipientEmail': _testToCtrl.text.trim(),
    };
  }

  Future<void> _test() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      final res = await ref
          .read(hrmsRepositoryProvider)
          .testSmtpConnection(_payload(includeTest: true));
      setState(() {
        _statusErr = false;
        _statusMsg =
            (res['message'] ?? 'SMTP connection succeeded!').toString();
      });
    } catch (e) {
      setState(() {
        _statusErr = true;
        _statusMsg = e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      await ref.read(hrmsRepositoryProvider).saveSmtpConfig(_payload());
      if (mounted) {
        showCeoToast(context, 'SMTP configuration saved.');
        Navigator.pop(context, true);
      }
    } catch (e) {
      setState(() {
        _statusErr = true;
        _statusMsg = e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final hasPassword = widget.initial['hasPassword'] == true;
    final maskedPass =
        (widget.initial['maskedPassword'] ?? '•••• •••• •••• ••••').toString();
    return _IntegrationSheetFrame(
      title: 'Gmail / SMTP Server',
      busy: _busy,
      statusMessage: _statusMsg,
      statusIsError: _statusErr,
      onTest: _test,
      onSave: _save,
      children: [
        if (_isConfigured)
          _SavedCredentialsBanner(
            lines: [
              'Sender: ${widget.initial['senderEmail'] ?? '—'}',
              'Host: ${widget.initial['smtpHost'] ?? 'smtp.gmail.com'}:${widget.initial['smtpPort'] ?? 587}',
              if (hasPassword) 'App Password: $maskedPass (Encrypted)',
            ],
          ),
        Row(
          children: [
            Expanded(
              flex: 2,
              child: TextField(
                controller: _hostCtrl,
                decoration: ceoFieldDecoration(context, label: 'SMTP Host'),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: TextField(
                controller: _portCtrl,
                keyboardType: TextInputType.number,
                decoration: ceoFieldDecoration(context, label: 'Port'),
              ),
            ),
          ],
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _emailCtrl,
          keyboardType: TextInputType.emailAddress,
          decoration: ceoFieldDecoration(context, label: 'Sender Email'),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _nameCtrl,
          decoration: ceoFieldDecoration(context, label: 'Sender Name'),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _passCtrl,
          obscureText: _obscure,
          decoration: ceoFieldDecoration(
            context,
            label: '16-Digit App Password',
            floatingLabelBehavior: FloatingLabelBehavior.always,
            hint: hasPassword
                ? '$maskedPass (Leave blank to keep)'
                : 'xxxx xxxx xxxx xxxx',
            suffixIcon: IconButton(
              onPressed: () => setState(() => _obscure = !_obscure),
              icon: Icon(
                _obscure
                    ? Icons.visibility_outlined
                    : Icons.visibility_off_outlined,
              ),
            ),
          ),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _testToCtrl,
          keyboardType: TextInputType.emailAddress,
          decoration: ceoFieldDecoration(
            context,
            label: 'Test Recipient Email (Optional)',
          ),
        ),
      ],
    );
  }
}

// =============================================================================
// 4. Indian DLT SMS OTP Sheet
// =============================================================================

class _SmsOtpConfigSheet extends ConsumerStatefulWidget {
  const _SmsOtpConfigSheet({required this.initial});
  final Map<String, dynamic> initial;

  @override
  ConsumerState<_SmsOtpConfigSheet> createState() => _SmsOtpConfigSheetState();
}

class _SmsOtpConfigSheetState extends ConsumerState<_SmsOtpConfigSheet> {
  static const _providers = [
    'MSG91',
    'Fast2SMS',
    'Textlocal',
    'Twilio',
    'Custom_DLT',
  ];
  late String _provider;
  late final TextEditingController _endpointCtrl;
  late final TextEditingController _senderIdCtrl;
  late final TextEditingController _entityIdCtrl;
  late final TextEditingController _templateIdCtrl;
  final _apiKeyCtrl = TextEditingController();
  late bool _enabled;
  bool _obscure = true;
  bool _busy = false;
  String? _statusMsg;
  bool _statusErr = false;

  bool get _isConfigured => widget.initial['isConfigured'] == true;

  @override
  void initState() {
    super.initState();
    final rawProv = (widget.initial['provider'] ?? 'MSG91').toString();
    _provider = _providers.contains(rawProv) ? rawProv : 'MSG91';
    _endpointCtrl = TextEditingController(
      text: (widget.initial['apiEndpoint'] ??
              'https://control.msg91.com/api/v5/otp')
          .toString(),
    );
    _senderIdCtrl = TextEditingController(
      text: (widget.initial['senderId'] ?? '').toString(),
    );
    _entityIdCtrl = TextEditingController(
      text: (widget.initial['dltEntityId'] ?? '').toString(),
    );
    _templateIdCtrl = TextEditingController(
      text: (widget.initial['dltTemplateId'] ?? '').toString(),
    );
    _enabled = widget.initial['enabled'] == true;
  }

  @override
  void dispose() {
    _endpointCtrl.dispose();
    _senderIdCtrl.dispose();
    _entityIdCtrl.dispose();
    _templateIdCtrl.dispose();
    _apiKeyCtrl.dispose();
    super.dispose();
  }

  Map<String, dynamic> _payload() => {
        'provider': _provider,
        'apiEndpoint': _endpointCtrl.text.trim(),
        'senderId': _senderIdCtrl.text.trim().toUpperCase(),
        'dltEntityId': _entityIdCtrl.text.trim(),
        'dltTemplateId': _templateIdCtrl.text.trim(),
        if (_apiKeyCtrl.text.trim().isNotEmpty)
          'apiKey': _apiKeyCtrl.text.trim(),
        'enabled': _enabled,
      };

  Future<void> _test() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      final res = await ref
          .read(hrmsRepositoryProvider)
          .testSmsOtpConnection(_payload());
      setState(() {
        _statusErr = false;
        _statusMsg = (res['message'] ?? 'SMS OTP gateway verified!').toString();
      });
    } catch (e) {
      setState(() {
        _statusErr = true;
        _statusMsg = e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      await ref.read(hrmsRepositoryProvider).saveSmsOtpConfig(_payload());
      if (mounted) {
        showCeoToast(context, 'SMS OTP gateway saved.');
        Navigator.pop(context, true);
      }
    } catch (e) {
      setState(() {
        _statusErr = true;
        _statusMsg = e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final hasKey = widget.initial['hasApiKey'] == true;
    final maskedKey =
        (widget.initial['maskedApiKey'] ?? '••••••••').toString();
    return _IntegrationSheetFrame(
      title: 'DLT SMS OTP Gateway',
      busy: _busy,
      statusMessage: _statusMsg,
      statusIsError: _statusErr,
      onTest: _test,
      onSave: _save,
      children: [
        if (_isConfigured)
          _SavedCredentialsBanner(
            lines: [
              'Provider: $_provider · Sender: ${widget.initial['senderId'] ?? '—'}',
              if (hasKey) 'API Key: $maskedKey (Encrypted)',
            ],
          ),
        DropdownButtonFormField<String>(
          initialValue: _provider,
          decoration: ceoFieldDecoration(context, label: 'SMS Provider'),
          items: _providers
              .map((p) => DropdownMenuItem(value: p, child: Text(p)))
              .toList(),
          onChanged: (v) {
            if (v != null) setState(() => _provider = v);
          },
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _endpointCtrl,
          decoration: ceoFieldDecoration(context, label: 'HTTPS API Endpoint'),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _senderIdCtrl,
          textCapitalization: TextCapitalization.characters,
          decoration:
              ceoFieldDecoration(context, label: 'DLT Sender ID (3–6 chars)'),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _entityIdCtrl,
          keyboardType: TextInputType.number,
          decoration: ceoFieldDecoration(context, label: 'DLT Entity ID'),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _templateIdCtrl,
          keyboardType: TextInputType.number,
          decoration: ceoFieldDecoration(context, label: 'DLT Template ID'),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _apiKeyCtrl,
          obscureText: _obscure,
          decoration: ceoFieldDecoration(
            context,
            label: 'Provider API Key',
            floatingLabelBehavior: FloatingLabelBehavior.always,
            hint: hasKey
                ? '$maskedKey (Leave blank to keep)'
                : 'Enter API Key',
            suffixIcon: IconButton(
              onPressed: () => setState(() => _obscure = !_obscure),
              icon: Icon(
                _obscure
                    ? Icons.visibility_outlined
                    : Icons.visibility_off_outlined,
              ),
            ),
          ),
        ),
        SwitchListTile.adaptive(
          contentPadding: EdgeInsets.zero,
          title: const Text('Enable SMS OTP Delivery'),
          value: _enabled,
          onChanged: (v) => setState(() => _enabled = v),
        ),
      ],
    );
  }
}

// =============================================================================
// 5. Meta Ads Sheet
// =============================================================================

class _MetaAdsConfigSheet extends ConsumerStatefulWidget {
  const _MetaAdsConfigSheet({required this.initial});
  final Map<String, dynamic> initial;

  @override
  ConsumerState<_MetaAdsConfigSheet> createState() =>
      _MetaAdsConfigSheetState();
}

class _MetaAdsConfigSheetState extends ConsumerState<_MetaAdsConfigSheet> {
  late final TextEditingController _bizIdCtrl;
  late final TextEditingController _adAccCtrl;
  final _tokenCtrl = TextEditingController();
  late final TextEditingController _pixelCtrl;
  late bool _autoIngest;
  bool _obscure = true;
  bool _busy = false;
  String? _statusMsg;
  bool _statusErr = false;

  bool get _isConfigured => widget.initial['isConfigured'] == true;

  @override
  void initState() {
    super.initState();
    _bizIdCtrl = TextEditingController(
      text: (widget.initial['businessId'] ?? '').toString(),
    );
    _adAccCtrl = TextEditingController(
      text: (widget.initial['adAccountId'] ?? '').toString(),
    );
    _pixelCtrl = TextEditingController(
      text: (widget.initial['pixelId'] ?? '').toString(),
    );
    _autoIngest = widget.initial['autoIngestCandidates'] == true;
  }

  @override
  void dispose() {
    _bizIdCtrl.dispose();
    _adAccCtrl.dispose();
    _tokenCtrl.dispose();
    _pixelCtrl.dispose();
    super.dispose();
  }

  Map<String, dynamic> _payload() => {
        'businessId': _bizIdCtrl.text.trim(),
        'adAccountId': _adAccCtrl.text.trim(),
        if (_tokenCtrl.text.trim().isNotEmpty)
          'pageAccessToken': _tokenCtrl.text.trim(),
        if (_pixelCtrl.text.trim().isNotEmpty) 'pixelId': _pixelCtrl.text.trim(),
        'autoIngestCandidates': _autoIngest,
      };

  Future<void> _test() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      final res = await ref
          .read(hrmsRepositoryProvider)
          .testMetaAdsConnection(_payload());
      setState(() {
        _statusErr = false;
        _statusMsg = (res['message'] ?? 'Meta Ads connected!').toString();
      });
    } catch (e) {
      setState(() {
        _statusErr = true;
        _statusMsg = e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      await ref.read(hrmsRepositoryProvider).saveMetaAdsConfig(_payload());
      if (mounted) {
        showCeoToast(context, 'Meta Ads config saved.');
        Navigator.pop(context, true);
      }
    } catch (e) {
      setState(() {
        _statusErr = true;
        _statusMsg = e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return _IntegrationSheetFrame(
      title: 'Meta Ads Lead Sync',
      busy: _busy,
      statusMessage: _statusMsg,
      statusIsError: _statusErr,
      onTest: _test,
      onSave: _save,
      children: [
        if (_isConfigured)
          _SavedCredentialsBanner(
            lines: [
              'Business ID: ${widget.initial['businessId'] ?? '—'}',
              'Ad Account: ${widget.initial['adAccountId'] ?? '—'}',
              'Page Token: •••••••••••• (Encrypted)',
            ],
          ),
        TextField(
          controller: _bizIdCtrl,
          keyboardType: TextInputType.number,
          decoration: ceoFieldDecoration(context, label: 'Business ID'),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _adAccCtrl,
          decoration:
              ceoFieldDecoration(context, label: 'Ad Account ID (act_...)'),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _tokenCtrl,
          obscureText: _obscure,
          decoration: ceoFieldDecoration(
            context,
            label: 'Page Access Token',
            floatingLabelBehavior: FloatingLabelBehavior.always,
            hint: _isConfigured
                ? '•••••••••••• (Leave blank to keep)'
                : 'Enter Meta Page Access Token',
            suffixIcon: IconButton(
              onPressed: () => setState(() => _obscure = !_obscure),
              icon: Icon(
                _obscure
                    ? Icons.visibility_outlined
                    : Icons.visibility_off_outlined,
              ),
            ),
          ),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _pixelCtrl,
          keyboardType: TextInputType.number,
          decoration:
              ceoFieldDecoration(context, label: 'Meta Pixel ID (Optional)'),
        ),
        SwitchListTile.adaptive(
          contentPadding: EdgeInsets.zero,
          title: const Text('Auto-Ingest Hiring Leads'),
          value: _autoIngest,
          onChanged: (v) => setState(() => _autoIngest = v),
        ),
      ],
    );
  }
}

// =============================================================================
// 6. Accounting (Tally / Zoho) Sheet
// =============================================================================

class _AccountingConfigSheet extends ConsumerStatefulWidget {
  const _AccountingConfigSheet({required this.initial});
  final Map<String, dynamic> initial;

  @override
  ConsumerState<_AccountingConfigSheet> createState() =>
      _AccountingConfigSheetState();
}

class _AccountingConfigSheetState
    extends ConsumerState<_AccountingConfigSheet> {
  static const _providers = [
    'Tally Prime XML Server',
    'Zoho Books Cloud API',
    'QuickBooks Online',
  ];
  static const _frequencies = [
    'Monthly on Payroll Close',
    'Weekly Ledger Update',
    'Manual',
  ];
  late String _provider;
  late String _frequency;
  late final TextEditingController _endpointCtrl;
  late final TextEditingController _companyCtrl;
  late final TextEditingController _orgIdCtrl;
  final _tokenCtrl = TextEditingController();
  bool _obscure = true;
  bool _busy = false;
  String? _statusMsg;
  bool _statusErr = false;

  bool get _isConfigured => widget.initial['isConfigured'] == true;

  @override
  void initState() {
    super.initState();
    final p =
        (widget.initial['accountingProvider'] ?? _providers.first).toString();
    _provider = _providers.contains(p) ? p : _providers.first;
    final f =
        (widget.initial['autoSyncFrequency'] ?? _frequencies.first).toString();
    _frequency = _frequencies.contains(f) ? f : _frequencies.first;
    _endpointCtrl = TextEditingController(
      text: (widget.initial['serverEndpoint'] ?? 'http://192.168.1.100:9000')
          .toString(),
    );
    _companyCtrl = TextEditingController(
      text: (widget.initial['companyNameInTally'] ?? '').toString(),
    );
    _orgIdCtrl = TextEditingController(
      text: (widget.initial['organizationId'] ?? '').toString(),
    );
  }

  @override
  void dispose() {
    _endpointCtrl.dispose();
    _companyCtrl.dispose();
    _orgIdCtrl.dispose();
    _tokenCtrl.dispose();
    super.dispose();
  }

  Map<String, dynamic> _payload() => {
        'accountingProvider': _provider,
        'autoSyncFrequency': _frequency,
        if (_provider.contains('Tally')) ...{
          'serverEndpoint': _endpointCtrl.text.trim(),
          'companyNameInTally': _companyCtrl.text.trim(),
        } else ...{
          'organizationId': _orgIdCtrl.text.trim(),
        },
        if (_tokenCtrl.text.trim().isNotEmpty)
          'authToken': _tokenCtrl.text.trim(),
      };

  Future<void> _test() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      final res = await ref
          .read(hrmsRepositoryProvider)
          .testAccountingConnection(_payload());
      setState(() {
        _statusErr = false;
        _statusMsg = (res['message'] ?? 'Accounting sync verified!').toString();
      });
    } catch (e) {
      setState(() {
        _statusErr = true;
        _statusMsg = e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      await ref.read(hrmsRepositoryProvider).saveAccountingConfig(_payload());
      if (mounted) {
        showCeoToast(context, 'Accounting integration saved.');
        Navigator.pop(context, true);
      }
    } catch (e) {
      setState(() {
        _statusErr = true;
        _statusMsg = e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isTally = _provider.contains('Tally');
    return _IntegrationSheetFrame(
      title: 'Tally & Zoho Books',
      busy: _busy,
      statusMessage: _statusMsg,
      statusIsError: _statusErr,
      onTest: _test,
      onSave: _save,
      children: [
        if (_isConfigured)
          _SavedCredentialsBanner(
            lines: [
              'Provider: $_provider',
              'Schedule: $_frequency',
            ],
          ),
        DropdownButtonFormField<String>(
          initialValue: _provider,
          decoration: ceoFieldDecoration(context, label: 'Accounting System'),
          items: _providers
              .map((p) => DropdownMenuItem(value: p, child: Text(p)))
              .toList(),
          onChanged: (v) {
            if (v != null) setState(() => _provider = v);
          },
        ),
        const SizedBox(height: 10),
        if (isTally) ...[
          TextField(
            controller: _endpointCtrl,
            decoration: ceoFieldDecoration(
              context,
              label: 'Tally XML Server Endpoint',
            ),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _companyCtrl,
            decoration:
                ceoFieldDecoration(context, label: 'Company Name in Tally'),
          ),
        ] else
          TextField(
            controller: _orgIdCtrl,
            decoration: ceoFieldDecoration(context, label: 'Organization ID'),
          ),
        const SizedBox(height: 10),
        DropdownButtonFormField<String>(
          initialValue: _frequency,
          decoration: ceoFieldDecoration(context, label: 'Auto Sync Frequency'),
          items: _frequencies
              .map((f) => DropdownMenuItem(value: f, child: Text(f)))
              .toList(),
          onChanged: (v) {
            if (v != null) setState(() => _frequency = v);
          },
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _tokenCtrl,
          obscureText: _obscure,
          decoration: ceoFieldDecoration(
            context,
            label: 'Auth Token / Secret (Optional)',
            floatingLabelBehavior: FloatingLabelBehavior.always,
            hint: _isConfigured
                ? '•••••••••••• (Leave blank to keep)'
                : 'Optional auth secret',
            suffixIcon: IconButton(
              onPressed: () => setState(() => _obscure = !_obscure),
              icon: Icon(
                _obscure
                    ? Icons.visibility_outlined
                    : Icons.visibility_off_outlined,
              ),
            ),
          ),
        ),
      ],
    );
  }
}

// =============================================================================
// 7. Biometric Hardware Gateway Sheet
// =============================================================================

class _BiometricsConfigSheet extends ConsumerStatefulWidget {
  const _BiometricsConfigSheet({required this.initial});
  final Map<String, dynamic> initial;

  @override
  ConsumerState<_BiometricsConfigSheet> createState() =>
      _BiometricsConfigSheetState();
}

class _BiometricsConfigSheetState
    extends ConsumerState<_BiometricsConfigSheet> {
  late final TextEditingController _ipCtrl;
  late final TextEditingController _portCtrl;
  late final TextEditingController _brandCtrl;
  late int _syncInterval;
  late bool _autoSync;
  bool _busy = false;
  String? _statusMsg;
  bool _statusErr = false;

  bool get _isConfigured => widget.initial['isConfigured'] == true;

  @override
  void initState() {
    super.initState();
    _ipCtrl = TextEditingController(
      text: (widget.initial['deviceIp'] ?? '').toString(),
    );
    _portCtrl = TextEditingController(
      text: '${(widget.initial['devicePort'] as num?)?.toInt() ?? 4370}',
    );
    _brandCtrl = TextEditingController(
      text: (widget.initial['deviceBrand'] ?? 'eSSL / ZKTeco').toString(),
    );
    final iv = (widget.initial['syncIntervalMins'] as num?)?.toInt() ?? 15;
    _syncInterval = const [5, 15, 30, 60].contains(iv) ? iv : 15;
    _autoSync = widget.initial['autoSyncMusterRoll'] == true;
  }

  @override
  void dispose() {
    _ipCtrl.dispose();
    _portCtrl.dispose();
    _brandCtrl.dispose();
    super.dispose();
  }

  Map<String, dynamic> _payload() => {
        'deviceIp': _ipCtrl.text.trim(),
        'devicePort': int.tryParse(_portCtrl.text.trim()) ?? 4370,
        'syncIntervalMins': _syncInterval,
        'deviceBrand': _brandCtrl.text.trim(),
        'autoSyncMusterRoll': _autoSync,
      };

  Future<void> _test() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      final res = await ref
          .read(hrmsRepositoryProvider)
          .testBiometricsConnection(_payload());
      setState(() {
        _statusErr = false;
        _statusMsg = (res['message'] ?? 'Biometric device verified!').toString();
      });
    } catch (e) {
      setState(() {
        _statusErr = true;
        _statusMsg = e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() async {
    setState(() {
      _busy = true;
      _statusMsg = null;
    });
    try {
      await ref.read(hrmsRepositoryProvider).saveBiometricsConfig(_payload());
      if (mounted) {
        showCeoToast(context, 'Biometric gateway saved.');
        Navigator.pop(context, true);
      }
    } catch (e) {
      setState(() {
        _statusErr = true;
        _statusMsg = e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return _IntegrationSheetFrame(
      title: 'Biometric Gateway',
      busy: _busy,
      statusMessage: _statusMsg,
      statusIsError: _statusErr,
      onTest: _test,
      onSave: _save,
      children: [
        if (_isConfigured)
          _SavedCredentialsBanner(
            lines: [
              'Device: ${widget.initial['deviceBrand'] ?? '—'}',
              'Host: ${widget.initial['deviceIp'] ?? '—'}:${widget.initial['devicePort'] ?? 4370}',
            ],
          ),
        Row(
          children: [
            Expanded(
              flex: 2,
              child: TextField(
                controller: _ipCtrl,
                decoration:
                    ceoFieldDecoration(context, label: 'Device IP / Host'),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: TextField(
                controller: _portCtrl,
                keyboardType: TextInputType.number,
                decoration: ceoFieldDecoration(context, label: 'Port'),
              ),
            ),
          ],
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _brandCtrl,
          decoration: ceoFieldDecoration(context, label: 'Device Brand / Model'),
        ),
        const SizedBox(height: 10),
        DropdownButtonFormField<int>(
          initialValue: _syncInterval,
          decoration: ceoFieldDecoration(context, label: 'Sync Interval'),
          items: const [5, 15, 30, 60]
              .map((m) => DropdownMenuItem(value: m, child: Text('Every $m min')))
              .toList(),
          onChanged: (v) {
            if (v != null) setState(() => _syncInterval = v);
          },
        ),
        SwitchListTile.adaptive(
          contentPadding: EdgeInsets.zero,
          title: const Text('Auto-Sync Attendance Muster Roll'),
          value: _autoSync,
          onChanged: (v) => setState(() => _autoSync = v),
        ),
      ],
    );
  }
}

// =============================================================================
// Shared Integration Sheet Container
// =============================================================================

class _IntegrationSheetFrame extends StatelessWidget {
  const _IntegrationSheetFrame({
    required this.title,
    required this.busy,
    required this.onTest,
    required this.onSave,
    required this.children,
    this.statusMessage,
    this.statusIsError = false,
    this.testLabel = 'Test',
  });

  final String title;
  final bool busy;
  final VoidCallback onTest;
  final VoidCallback onSave;
  final List<Widget> children;
  final String? statusMessage;
  final bool statusIsError;
  final String testLabel;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        12,
        20,
        MediaQuery.viewInsetsOf(context).bottom + 24,
      ),
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              title,
              style: Theme.of(context)
                  .textTheme
                  .titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 14),
            ...children,
            if (statusMessage != null) ...[
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(11),
                decoration: BoxDecoration(
                  color: (statusIsError
                          ? AppTokens.danger
                          : const Color(0xFF22C55E))
                      .withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Text(
                  statusMessage!,
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w600,
                    color: statusIsError
                        ? AppTokens.danger
                        : const Color(0xFF22C55E),
                  ),
                ),
              ),
            ],
            const SizedBox(height: 16),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: busy ? null : onTest,
                    icon: const Icon(Icons.wifi_tethering_rounded, size: 17),
                    label: FittedBox(
                      fit: BoxFit.scaleDown,
                      child: Text(testLabel, maxLines: 1),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: FilledButton.icon(
                    onPressed: busy ? null : onSave,
                    icon: const Icon(Icons.save_rounded, size: 17),
                    label: Text(busy ? 'Saving…' : 'Save'),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
