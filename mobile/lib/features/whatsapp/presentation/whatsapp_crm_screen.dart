import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import 'package:intl/intl.dart';

import '../../../app/providers.dart';
import '../../../core/config/app_config.dart';
import '../../../core/theme/app_tokens.dart';
import '../../shared/presentation/async_content.dart';

const MethodChannel _kDocumentPickerChannel =
    MethodChannel('com.businz.hrms/document_picker');

const String kDefaultCrmHeaderImageUrl =
    'https://hrms.businz.com/vrm-banner.png';
const String kDefaultCrmHeaderDocumentUrl =
    'https://hrms.businz.com/VRM_Product_Catalogue.pdf';

/// Picked template header media file ready for base64 Data URL encoding.
class PickedTemplateMedia {
  const PickedTemplateMedia({
    required this.fileName,
    required this.bytes,
    required this.headerType,
  });

  final String fileName;
  final Uint8List bytes;
  final String headerType;
}

typedef TemplateMediaPickerFn = Future<PickedTemplateMedia?> Function(
  String headerType,
  String source,
);

/// Maximum allowed raw byte size for WhatsApp template header media uploads.
/// Matches Meta Cloud API limits (5MB image, 16MB video) and keeps documents
/// safely within the backend's 50MB JSON body limit after base64 expansion.
int maxTemplateHeaderBytes(String headerType) =>
    switch (headerType.toUpperCase()) {
      'IMAGE' => 5 * 1024 * 1024,
      'VIDEO' => 16 * 1024 * 1024,
      'DOCUMENT' => 25 * 1024 * 1024,
      _ => 5 * 1024 * 1024,
    };

/// Detects the exact MIME type for a picked WhatsApp template header file.
String detectTemplateHeaderMimeType(String fileName, String headerType) {
  final lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.3gp') || lower.endsWith('.3gpp')) return 'video/3gpp';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.doc')) return 'application/msword';
  if (lower.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  return switch (headerType.toUpperCase()) {
    'VIDEO' => 'video/mp4',
    'DOCUMENT' => 'application/pdf',
    _ => 'image/jpeg',
  };
}

/// Encodes a picked media file into the `data:<mime>;base64,...` format that
/// the backend's `metaApiClient.uploadMediaHandle` uploads via Meta's
/// Resumable Upload API.
String buildTemplateHeaderDataUrl({
  required Uint8List bytes,
  required String fileName,
  required String headerType,
}) {
  final mime = detectTemplateHeaderMimeType(fileName, headerType);
  return 'data:$mime;base64,${base64Encode(bytes)}';
}

String formatMediaFileSize(int bytes) {
  if (bytes >= 1024 * 1024) {
    return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
  }
  final kb = (bytes / 1024).ceil();
  return '${kb < 1 ? 1 : kb} KB';
}

/// Decodes a `data:image/...;base64,...` URI into raw image bytes.
Uint8List? decodeCrmDataImageBytes(String? raw) {
  final clean = (raw ?? '').trim();
  if (!clean.startsWith('data:image/')) return null;
  final comma = clean.indexOf(',');
  if (comma <= 0 || comma >= clean.length - 1) return null;
  try {
    final encoded = clean.substring(comma + 1).replaceAll(RegExp(r'\s+'), '');
    return base64Decode(encoded);
  } catch (_) {
    return null;
  }
}

/// Returns true for Meta WhatsApp CDN sample URLs (e.g. scontent.whatsapp.net)
/// that always return HTTP 403 Forbidden (error 131053) when passed back to
/// Meta Cloud API as a template header media link or rendered directly.
bool isForbiddenMetaMediaUrl(String? raw) {
  final clean = (raw ?? '').trim();
  if (clean.isEmpty) return true;
  if (clean.startsWith('data:image/')) return false;
  final isRelativeMedia = clean.startsWith('/api/') ||
      clean.startsWith('/uploads/') ||
      clean.startsWith('/vrm-') ||
      clean.startsWith('/static/') ||
      clean.startsWith('/images/');
  if (!isRelativeMedia &&
      !clean.startsWith('http://') &&
      !clean.startsWith('https://')) {
    return true;
  }
  final lower = clean.toLowerCase();
  return lower.contains('scontent.whatsapp.net') ||
      lower.contains('scontent.') ||
      lower.contains('fbcdn.net') ||
      lower.contains('lookaside.fbsbx.com') ||
      lower.contains('brand-logo.png');
}

/// Normalizes a CRM media URL so Android `Image.network` / `Image.memory` can
/// always load it reliably:
/// - Keeps valid `data:image/...;base64,...` URIs intact (when [allowDataUrl]).
/// - Resolves relative server paths (`/api/v1/crm/public-media/...`, `/uploads/...`)
///   against [apiOrigin] (defaults to [AppConfig.apiOrigin]).
/// - Upgrades cleartext `http://` public hosts (like `http://hrms.businz.com/...`
///   saved by older reverse-proxy uploads) to `https://` because Android 9+
///   blocks cleartext HTTP traffic in release builds.
/// - Drops broken Meta CDN (`scontent.whatsapp.net` / `fbcdn.net`) URLs.
String normalizeCrmMediaUrl(
  String? raw, {
  String? apiOrigin,
  bool allowDataUrl = true,
}) {
  final clean = (raw ?? '').trim();
  if (clean.isEmpty) return '';
  if (clean.startsWith('data:image/')) {
    return allowDataUrl && decodeCrmDataImageBytes(clean) != null ? clean : '';
  }
  if (isForbiddenMetaMediaUrl(clean)) return '';

  final origin =
      (apiOrigin ?? AppConfig.apiOrigin).trim().replaceAll(RegExp(r'/+$'), '');

  if (clean.startsWith('/')) {
    return '$origin$clean';
  }

  final parsed = Uri.tryParse(clean);
  if (parsed == null || !parsed.hasScheme || parsed.host.isEmpty) {
    return '';
  }
  final hostLower = parsed.host.toLowerCase();
  final isLocal = hostLower == 'localhost' ||
      hostLower == '127.0.0.1' ||
      hostLower == '10.0.2.2';
  if (parsed.scheme.toLowerCase() == 'http' && !isLocal) {
    return parsed.replace(scheme: 'https').toString();
  }
  return clean;
}

/// Resolves a public, Meta-accessible header media URL for a template.
/// Prefers `headerContent` over `headerExample`, normalizes `http://` and
/// relative `/api/v1/crm/public-media/...` paths to HTTPS, skips Meta CDN 403
/// URLs, and falls back to the company's public HTTPS banner/catalogue URL.
String resolveSafeTemplateHeaderMedia(
  Map<String, dynamic> template, {
  String? userOverride,
  String? apiOrigin,
  bool allowDataUrl = false,
}) {
  final headerType =
      _text(template, ['headerType', 'header_type'], 'NONE').toUpperCase();
  if (!['IMAGE', 'VIDEO', 'DOCUMENT'].contains(headerType)) return '';

  final headerContent = _text(template, ['headerContent', 'header_content']);
  final headerExamples = template['headerExample'] is List
      ? List<dynamic>.from(template['headerExample'] as List)
      : template['header_example'] is List
          ? List<dynamic>.from(template['header_example'] as List)
          : const <dynamic>[];
  final exampleUrl = headerExamples.isEmpty
      ? ''
      : headerExamples.first?.toString().trim() ?? '';

  for (final candidate in [userOverride, headerContent, exampleUrl]) {
    final normalized = normalizeCrmMediaUrl(
      candidate,
      apiOrigin: apiOrigin,
      allowDataUrl: allowDataUrl,
    );
    if (normalized.isNotEmpty) {
      return normalized;
    }
  }
  if (headerType == 'IMAGE') return kDefaultCrmHeaderImageUrl;
  if (headerType == 'DOCUMENT') return kDefaultCrmHeaderDocumentUrl;
  return '';
}

bool _looksLikeNonImageAssetUrl(String url) {
  final lower = url.toLowerCase().split('?').first;
  return lower.endsWith('.pdf') ||
      lower.endsWith('.doc') ||
      lower.endsWith('.docx') ||
      lower.endsWith('.mp4') ||
      lower.endsWith('.3gp') ||
      lower.endsWith('.mov') ||
      lower.endsWith('.mp3') ||
      lower.endsWith('.ogg') ||
      lower.endsWith('.wav');
}

/// Resolves the renderable image URL (HTTPS or `data:image/...`) for a chat
/// message bubble — covering direct image messages and WhatsApp template
/// messages with IMAGE headers (including legacy `http://hrms.businz.com/...`,
/// relative `/api/v1/crm/public-media/...`, nested Meta component links, and
/// fallback to the matched template's header media when a historical row lacks
/// `media_url`).
String resolveMessageHeaderImageUrl(
  Map<String, dynamic> message, {
  Map<String, Map<String, dynamic>> templatesByName = const {},
  String? apiOrigin,
}) {
  final contentType =
      _text(message, ['contentType', 'content_type'], 'text').toLowerCase();
  final templateName = _text(message, ['templateName', 'template_name']);
  final variables =
      _map(message['templateVariables'] ?? message['template_variables']);
  final interactive =
      _map(message['interactivePayload'] ?? message['interactive_payload']);

  String extractHeaderImageFromComponents(dynamic rawComponents) {
    final components = _maps(rawComponents);
    for (final component in components) {
      if (_text(component, ['type']).toLowerCase() != 'header') continue;
      for (final param in _maps(component['parameters'])) {
        final imageMap = _map(param['image']);
        final link = _text(imageMap, ['link', 'url']);
        if (link.isNotEmpty) return link;
      }
    }
    return '';
  }

  final interactiveHeader = _map(interactive['header']);
  final interactiveHeaderImage =
      _text(_map(interactiveHeader['image']), ['link', 'url']);

  final explicitHeaderType = _text(
    variables,
    ['headerType', 'header_type'],
    _text(interactiveHeader, ['type']),
  ).toUpperCase();

  final candidates = <String>[
    _text(message, ['mediaUrl', 'media_url']),
    _text(variables, [
      'headerUrl',
      'header_url',
      'headerImageUrl',
      'header_image_url',
      'mediaUrl',
      'media_url',
    ]),
    extractHeaderImageFromComponents(variables['components']),
    extractHeaderImageFromComponents(interactive['components']),
    interactiveHeaderImage,
  ];

  // Skip image rendering when the message is explicitly a non-image media type
  // without an image header.
  final isNonImageMedia = (contentType == 'video' ||
          contentType == 'document' ||
          contentType == 'audio') &&
      explicitHeaderType != 'IMAGE';

  if (!isNonImageMedia) {
    for (final candidate in candidates) {
      if (candidate.isEmpty) continue;
      final normalized = normalizeCrmMediaUrl(candidate, apiOrigin: apiOrigin);
      if (normalized.isNotEmpty && !_looksLikeNonImageAssetUrl(normalized)) {
        return normalized;
      }
    }
  }

  if (templateName.isNotEmpty) {
    final matched = templatesByName[templateName.trim().toLowerCase()];
    if (matched != null) {
      final tmplHeaderType =
          _text(matched, ['headerType', 'header_type'], 'NONE').toUpperCase();
      if (tmplHeaderType == 'IMAGE') {
        final safe = resolveSafeTemplateHeaderMedia(
          matched,
          apiOrigin: apiOrigin,
          allowDataUrl: true,
        );
        if (safe.isNotEmpty) return safe;
      }
    } else if (explicitHeaderType == 'IMAGE') {
      return kDefaultCrmHeaderImageUrl;
    }
  }

  return '';
}

/// Translates raw Meta Cloud API JSON error payloads (e.g., 131047, 131049)
/// into clear, actionable human messages instead of leaking raw JSON in chat bubbles.
String formatMetaFailureReason(String raw) {
  final cleaned = raw.trim();
  if (cleaned.isEmpty) return '';

  String? code;
  String? detail;
  try {
    final decoded = jsonDecode(cleaned);
    Map<String, dynamic>? errObj;
    if (decoded is List && decoded.isNotEmpty && decoded.first is Map) {
      errObj = Map<String, dynamic>.from(decoded.first as Map);
    } else if (decoded is Map) {
      errObj = Map<String, dynamic>.from(decoded);
    }
    if (errObj != null) {
      code = errObj['code']?.toString();
      final errData = errObj['error_data'];
      detail = (errData is Map ? errData['details'] : null)?.toString() ??
          errObj['message']?.toString() ??
          errObj['title']?.toString();
    }
  } catch (_) {
    final match = RegExp(r'\b(1310\d{2}|130\d{3})\b').firstMatch(cleaned);
    code = match?.group(1);
  }

  return switch (code) {
    '131047' =>
      '24-hour customer reply window closed — use an Approved Template to re-engage.',
    '131049' =>
      'Meta frequency limit reached for this contact — retry later or use a Utility template.',
    '131053' =>
      'Template media URL could not be downloaded by Meta (HTTP 403) — resend using a public HTTPS URL.',
    '131026' =>
      'Recipient could not receive this WhatsApp message (invalid number or not on WhatsApp).',
    '131031' => 'WhatsApp Business Account is restricted or locked.',
    '132000' =>
      'Template variable count mismatch — verify template parameters.',
    '132001' => 'Template does not exist or is not approved in this language.',
    '131051' => 'Unsupported WhatsApp message type.',
    _ => (detail != null && detail.trim().isNotEmpty)
        ? detail.trim()
        : cleaned.startsWith('[') || cleaned.startsWith('{')
            ? 'WhatsApp delivery failed — check template status or retry.'
            : cleaned,
  };
}

bool isMetaReengagementWindowError(String raw) =>
    raw.contains('131047') ||
    raw.toLowerCase().contains('more than 24 hours') ||
    raw.toLowerCase().contains('re-engagement');

const Color _kWaHeaderLight = Color(0xFF075E54);
const Color _kWaHeaderDark = Color(0xFF1F2C34);
const Color _kWaAccentGreen = Color(0xFF00A884);
const Color _kWaUnreadGreen = Color(0xFF25D366);
const Color _kWaWallpaperLight = Color(0xFFEFEAE2);
const Color _kWaWallpaperDark = Color(0xFF0B141A);
const Color _kWaOutgoingLight = Color(0xFFD9FDD3);
const Color _kWaOutgoingDark = Color(0xFF005C4B);
const Color _kWaIncomingLight = Color(0xFFFFFFFF);
const Color _kWaIncomingDark = Color(0xFF202C33);
const Color _kWaBlueTick = Color(0xFF53BDEB);

class WhatsAppCrmScreen extends ConsumerStatefulWidget {
  const WhatsAppCrmScreen({super.key});

  @override
  ConsumerState<WhatsAppCrmScreen> createState() => _WhatsAppCrmScreenState();
}

class _WhatsAppCrmScreenState extends ConsumerState<WhatsAppCrmScreen> {
  static const int _kPageSize = 200;

  String _section = 'Inbox';
  String _inboxFilter = 'All';
  String _templateFilter = 'All';
  String _search = '';
  bool _syncing = false;
  String? _busyTemplateId;
  final _searchCtrl = TextEditingController();
  final _scrollCtrl = ScrollController();
  Timer? _searchDebounce;

  int _loadSeq = 0;
  bool _loading = true;
  bool _loadingMore = false;
  Object? _error;
  List<Map<String, dynamic>> _items = const [];
  int _totalCount = 0;
  int? _inboxAllCount;
  int? _inboxUnreadCount;
  int? _inboxOpenCount;
  int? _inboxClosedCount;

  bool get _isPaginatedSection =>
      _section == 'Inbox' || _section == 'Contacts';

  bool get _hasMore => _isPaginatedSection && _items.length < _totalCount;

  @override
  void initState() {
    super.initState();
    _scrollCtrl.addListener(_onScroll);
    _loadFirstPage();
  }

  @override
  void dispose() {
    _searchDebounce?.cancel();
    _scrollCtrl.removeListener(_onScroll);
    _scrollCtrl.dispose();
    _searchCtrl.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (!_isPaginatedSection || _loading || _loadingMore || !_hasMore) return;
    if (!_scrollCtrl.hasClients) return;
    final pos = _scrollCtrl.position;
    if (pos.pixels >= pos.maxScrollExtent - 260) {
      _loadMore();
    }
  }

  Future<void> _loadFirstPage({bool showSpinner = true}) async {
    final seq = ++_loadSeq;
    final section = _section;
    final filter = _inboxFilter;
    final search = _search.trim();
    if (mounted) {
      setState(() {
        if (showSpinner) _loading = true;
        _loadingMore = false;
        _error = null;
      });
    }
    try {
      final repository = ref.read(hrmsRepositoryProvider);
      if (section == 'Inbox') {
        final page = await repository.crmConversationsPage(
          search: search,
          status: filter == 'All' ? null : filter.toLowerCase(),
          limit: _kPageSize,
          offset: 0,
        );
        if (!mounted || seq != _loadSeq) return;
        setState(() {
          _items = page.items;
          _totalCount = page.total;
          if (page.allCount != null) _inboxAllCount = page.allCount;
          if (page.unreadCount != null) _inboxUnreadCount = page.unreadCount;
          if (page.openCount != null) _inboxOpenCount = page.openCount;
          if (page.closedCount != null) _inboxClosedCount = page.closedCount;
          _loading = false;
          _error = null;
        });
      } else if (section == 'Contacts') {
        final page = await repository.crmContactsPage(
          search: search,
          limit: _kPageSize,
          offset: 0,
        );
        if (!mounted || seq != _loadSeq) return;
        setState(() {
          _items = page.items;
          _totalCount = page.total;
          _loading = false;
          _error = null;
        });
      } else if (section == 'Templates') {
        final rows = await repository.crmTemplates();
        if (!mounted || seq != _loadSeq) return;
        setState(() {
          _items = rows;
          _totalCount = rows.length;
          _loading = false;
          _error = null;
        });
      } else {
        final rows = await repository.crmBroadcasts();
        if (!mounted || seq != _loadSeq) return;
        setState(() {
          _items = rows;
          _totalCount = rows.length;
          _loading = false;
          _error = null;
        });
      }
    } catch (err) {
      if (!mounted || seq != _loadSeq) return;
      setState(() {
        _loading = false;
        _error = err;
      });
    }
  }

  Future<void> _loadMore() async {
    if (!_isPaginatedSection || _loading || _loadingMore || !_hasMore) return;
    final seq = _loadSeq;
    final section = _section;
    final filter = _inboxFilter;
    final search = _search.trim();
    final nextOffset = _items.length;

    setState(() => _loadingMore = true);
    try {
      final repository = ref.read(hrmsRepositoryProvider);
      List<Map<String, dynamic>> nextItems;
      int nextTotal;
      int? allCnt;
      int? unreadCnt;
      int? openCnt;
      int? closedCnt;

      if (section == 'Inbox') {
        final page = await repository.crmConversationsPage(
          search: search,
          status: filter == 'All' ? null : filter.toLowerCase(),
          limit: _kPageSize,
          offset: nextOffset,
        );
        nextItems = page.items;
        nextTotal = page.total;
        allCnt = page.allCount;
        unreadCnt = page.unreadCount;
        openCnt = page.openCount;
        closedCnt = page.closedCount;
      } else {
        final page = await repository.crmContactsPage(
          search: search,
          limit: _kPageSize,
          offset: nextOffset,
        );
        nextItems = page.items;
        nextTotal = page.total;
      }

      if (!mounted || seq != _loadSeq) return;
      final existingIds = <String>{
        for (final row in _items)
          if (_text(row, ['id']).isNotEmpty) _text(row, ['id']),
      };
      final merged = List<Map<String, dynamic>>.from(_items);
      var added = 0;
      for (final row in nextItems) {
        final id = _text(row, ['id']);
        if (id.isNotEmpty && !existingIds.add(id)) continue;
        merged.add(row);
        added++;
      }
      final reachedEnd =
          nextItems.isEmpty || added == 0 || nextItems.length < _kPageSize;
      setState(() {
        _items = merged;
        _totalCount = reachedEnd ? merged.length : nextTotal;
        if (allCnt != null) _inboxAllCount = allCnt;
        if (unreadCnt != null) _inboxUnreadCount = unreadCnt;
        if (openCnt != null) _inboxOpenCount = openCnt;
        if (closedCnt != null) _inboxClosedCount = closedCnt;
        _loadingMore = false;
      });
    } catch (_) {
      if (!mounted || seq != _loadSeq) return;
      setState(() => _loadingMore = false);
    }
  }

  void _scheduleSearchReload() {
    _searchDebounce?.cancel();
    _searchDebounce = Timer(const Duration(milliseconds: 250), () {
      if (!mounted) return;
      _loadFirstPage();
    });
  }

  Future<void> _syncTemplates() async {
    if (_syncing) return;
    setState(() => _syncing = true);
    try {
      await ref.read(hrmsRepositoryProvider).syncCrmTemplates();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Synced Meta WhatsApp templates.')),
      );
      _reload();
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(_safeError(error))));
    } finally {
      if (mounted) setState(() => _syncing = false);
    }
  }

  void _changeSection(String value) {
    if (_section == value) return;
    _searchDebounce?.cancel();
    setState(() {
      _section = value;
      _items = const [];
      _totalCount = 0;
    });
    _loadFirstPage();
  }

  void _changeInboxFilter(String value) {
    if (_inboxFilter == value) return;
    _searchDebounce?.cancel();
    setState(() {
      _inboxFilter = value;
    });
    _loadFirstPage();
  }

  void _reload() {
    _loadFirstPage();
  }

  Future<void> _openConversation(Map<String, dynamic> conversation) async {
    final id = _text(conversation, ['id']);
    if (id.isEmpty) return;
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => WhatsAppChatScreen(conversation: conversation),
      ),
    );
    if (mounted) _reload();
  }

  Future<void> _openProfileFromConversation(
      Map<String, dynamic> conversation) async {
    final contactId = _text(
      conversation,
      ['contactId', 'contact_id'],
      _text(_map(conversation['contact']), ['id']),
    );
    final phone = _text(
      conversation,
      ['contactPhone', 'contact_phone', 'phone'],
      _text(_map(conversation['contact']), ['phone', 'phoneNormalized']),
    );
    final name = _text(
      conversation,
      ['contactName', 'contact_name', 'name'],
      _text(_map(conversation['contact']), ['name'], 'WhatsApp contact'),
    );
    final updated = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => WhatsAppContactProfileScreen(
          contactId: contactId,
          initialContact: {
            ..._map(conversation['contact']),
            if (contactId.isNotEmpty) 'id': contactId,
            'name': name,
            if (phone.isNotEmpty) 'phone': phone,
            if (_text(conversation, ['contactAvatarUrl', 'contact_avatar_url'])
                .isNotEmpty)
              'avatarUrl': _text(
                  conversation, ['contactAvatarUrl', 'contact_avatar_url']),
            if (_text(conversation, ['contactCategory', 'contact_category'])
                .isNotEmpty)
              'category':
                  _text(conversation, ['contactCategory', 'contact_category']),
            if (_text(conversation, ['contactConsent', 'contact_consent'])
                .isNotEmpty)
              'consentStatus':
                  _text(conversation, ['contactConsent', 'contact_consent']),
          },
          conversation: conversation,
          openedFromChat: false,
          onOpenChat: () => _openConversation(conversation),
        ),
      ),
    );
    if (updated == true && mounted) _reload();
  }

  Future<void> _openContactProfile(Map<String, dynamic> contact) async {
    final id = _text(contact, ['id']);
    final updated = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => WhatsAppContactProfileScreen(
          contactId: id,
          initialContact: contact,
          openedFromChat: false,
          onOpenChat: () => _openContact(contact),
        ),
      ),
    );
    if (updated == true && mounted) _reload();
  }

  Future<void> _openContact(Map<String, dynamic> contact) async {
    final id = _text(contact, ['id']);
    if (id.isEmpty) return;
    try {
      final conversation =
          await ref.read(hrmsRepositoryProvider).startCrmConversation(id);
      if (mounted) {
        final merged = <String, dynamic>{
          ...conversation,
          if (_text(conversation, ['contactName', 'contact_name']).isEmpty)
            'contactName': _text(contact, ['name'], 'WhatsApp contact'),
          if (_text(conversation, ['contactPhone', 'contact_phone']).isEmpty)
            'contactPhone': _text(contact, ['phone', 'phoneNormalized']),
          if (_text(conversation, ['contactId', 'contact_id']).isEmpty)
            'contactId': id,
          'contact': {
            ...contact,
            ..._map(conversation['contact']),
          },
        };
        await _openConversation(merged);
      }
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(_safeError(error))));
      }
    }
  }

  Future<void> _createTemplate() async {
    final saved = await Navigator.of(context).push<bool>(
      MaterialPageRoute(builder: (_) => const WhatsAppTemplateBuilderScreen()),
    );
    if (saved == true) _reload();
  }

  Future<void> _openTemplatePreview(Map<String, dynamic> template) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _TemplateDetailPreviewSheet(template: template),
    );
  }

  Future<void> _changeTemplateHeaderImage(Map<String, dynamic> template) async {
    final id = _text(template, ['id']);
    if (id.isEmpty) return;
    final updated = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _TemplateHeaderImageSheet(template: template),
    );
    if (updated == true && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Template header image updated.')),
      );
      _reload();
    }
  }

  Future<void> _submitTemplate(Map<String, dynamic> template) async {
    final id = _text(template, ['id']);
    final name = _text(template, ['name'], 'template');
    if (id.isEmpty || _busyTemplateId != null) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Submit template to Meta?'),
        content: Text(
          'Submit "$name" to Meta WhatsApp for review and approval?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Submit'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() => _busyTemplateId = id);
    try {
      await ref.read(hrmsRepositoryProvider).submitCrmTemplate(id);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Submitted "$name" to Meta for approval.')),
      );
      _reload();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(_safeError(error))));
      }
    } finally {
      if (mounted) setState(() => _busyTemplateId = null);
    }
  }

  Future<void> _duplicateTemplate(Map<String, dynamic> template) async {
    final id = _text(template, ['id']);
    if (id.isEmpty || _busyTemplateId != null) return;
    setState(() => _busyTemplateId = id);
    try {
      await ref.read(hrmsRepositoryProvider).duplicateCrmTemplate(id);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Template duplicated as a draft.')),
      );
      _reload();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(_safeError(error))));
      }
    } finally {
      if (mounted) setState(() => _busyTemplateId = null);
    }
  }

  Future<void> _deleteTemplate(Map<String, dynamic> template) async {
    final id = _text(template, ['id']);
    final name = _text(template, ['name'], 'template');
    if (id.isEmpty || _busyTemplateId != null) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delete template?'),
        content: Text(
          'Delete "$name"? This removes it from your WhatsApp CRM template library.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: Theme.of(ctx).colorScheme.error,
              foregroundColor: Colors.white,
            ),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() => _busyTemplateId = id);
    try {
      await ref.read(hrmsRepositoryProvider).deleteCrmTemplate(id);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Deleted "$name".')),
      );
      _reload();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(_safeError(error))));
      }
    } finally {
      if (mounted) setState(() => _busyTemplateId = null);
    }
  }

  Future<void> _createCampaign() async {
    final saved = await Navigator.of(context).push<bool>(
      MaterialPageRoute(builder: (_) => const WhatsAppCampaignBuilderScreen()),
    );
    if (saved == true) _reload();
  }

  Future<void> _openCampaignDetail(Map<String, dynamic> campaign) async {
    final id = _text(campaign, ['id']);
    if (id.isEmpty) return;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _CampaignDetailSheet(campaign: campaign),
    );
    _reload();
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final permissions = ref.watch(permissionProvider).value;
    final canRunCampaigns = permissions == null ||
        permissions.can('whatsapp_crm', 'edit') ||
        permissions.can('whatsapp_crm', 'create') ||
        permissions.can('whatsapp_crm', 'view');
    final canCreateTemplate = permissions == null ||
        permissions.can('whatsapp_crm', 'create') ||
        permissions.can('whatsapp_crm', 'edit');
    final createAction = _section == 'Templates' && canCreateTemplate
        ? _createTemplate
        : _section == 'Campaigns' && canRunCampaigns
            ? _createCampaign
            : null;
    return Scaffold(
      backgroundColor: isDark ? const Color(0xFF111B21) : Colors.white,
      floatingActionButton: createAction != null
          ? FloatingActionButton.extended(
              backgroundColor: _kWaAccentGreen,
              foregroundColor: Colors.white,
              onPressed: createAction,
              icon: Icon(_section == 'Campaigns'
                  ? Icons.campaign_rounded
                  : Icons.add_rounded),
              label: Text(
                  _section == 'Templates' ? 'Create template' : 'New campaign'),
            )
          : null,
      body: Column(
        children: [
          Container(
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
            decoration: BoxDecoration(
              color: isDark ? const Color(0xFF111B21) : Colors.white,
              border: Border(
                bottom: BorderSide(
                  color: isDark
                      ? Colors.white.withValues(alpha: 0.08)
                      : const Color(0xFFE9EDEF),
                ),
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: ['Inbox', 'Contacts', 'Templates', 'Campaigns']
                        .map((section) {
                      final selected = _section == section;
                      return Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: Material(
                          color: selected
                              ? _kWaHeaderLight
                              : (isDark
                                  ? const Color(0xFF202C33)
                                  : const Color(0xFFF0F2F5)),
                          borderRadius: BorderRadius.circular(999),
                          child: InkWell(
                            borderRadius: BorderRadius.circular(999),
                            onTap: () => _changeSection(section),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 14,
                                vertical: 9,
                              ),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Icon(
                                    _sectionIcon(section),
                                    size: 17,
                                    color: selected
                                        ? Colors.white
                                        : (isDark
                                            ? const Color(0xFF8696A0)
                                            : _kWaHeaderLight),
                                  ),
                                  const SizedBox(width: 7),
                                  Text(
                                    section,
                                    style: TextStyle(
                                      fontSize: 13,
                                      fontWeight: FontWeight.w700,
                                      color: selected
                                          ? Colors.white
                                          : (isDark
                                              ? const Color(0xFFE9EDEF)
                                              : const Color(0xFF111B21)),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      );
                    }).toList(),
                  ),
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _searchCtrl,
                        onChanged: (value) {
                          setState(() => _search = value);
                          if (_section == 'Inbox' || _section == 'Contacts') {
                            _scheduleSearchReload();
                          }
                        },
                        decoration: InputDecoration(
                          isDense: true,
                          filled: true,
                          fillColor: isDark
                              ? const Color(0xFF202C33)
                              : const Color(0xFFF0F2F5),
                          contentPadding: const EdgeInsets.symmetric(
                            horizontal: 14,
                            vertical: 11,
                          ),
                          hintText: _section == 'Inbox'
                              ? 'Search chats or phone numbers…'
                              : 'Search ${_section.toLowerCase()}…',
                          prefixIcon: Icon(
                            Icons.search_rounded,
                            size: 20,
                            color: isDark
                                ? const Color(0xFF8696A0)
                                : const Color(0xFF54656F),
                          ),
                          suffixIcon: _search.isNotEmpty
                              ? IconButton(
                                  icon:
                                      const Icon(Icons.close_rounded, size: 18),
                                  onPressed: () {
                                    _searchDebounce?.cancel();
                                    _searchCtrl.clear();
                                    setState(() => _search = '');
                                    if (_section == 'Inbox' ||
                                        _section == 'Contacts') {
                                      _loadFirstPage();
                                    }
                                  },
                                )
                              : null,
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(24),
                            borderSide: BorderSide.none,
                          ),
                          enabledBorder: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(24),
                            borderSide: BorderSide.none,
                          ),
                          focusedBorder: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(24),
                            borderSide: const BorderSide(
                              color: _kWaAccentGreen,
                              width: 1.2,
                            ),
                          ),
                        ),
                      ),
                    ),
                    if (_section == 'Templates') ...[
                      const SizedBox(width: 8),
                      IconButton.filledTonal(
                        tooltip: 'Sync from Meta',
                        onPressed: _syncing ? null : _syncTemplates,
                        icon: _syncing
                            ? const SizedBox.square(
                                dimension: 18,
                                child:
                                    CircularProgressIndicator(strokeWidth: 2),
                              )
                            : const Icon(Icons.sync_rounded),
                      ),
                    ],
                    if (_section == 'Campaigns' && canRunCampaigns) ...[
                      const SizedBox(width: 8),
                      FilledButton.icon(
                        onPressed: _createCampaign,
                        style: FilledButton.styleFrom(
                          backgroundColor: _kWaAccentGreen,
                          foregroundColor: Colors.white,
                          padding: const EdgeInsets.symmetric(
                            horizontal: 14,
                            vertical: 12,
                          ),
                          minimumSize: const Size(0, 44),
                        ),
                        icon: const Icon(Icons.send_rounded, size: 16),
                        label: const Text('Bulk Send'),
                      ),
                    ],
                  ],
                ),
                if (_section == 'Inbox') ...[
                  const SizedBox(height: 9),
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: ['All', 'Unread', 'Open', 'Closed'].map((f) {
                        final active = _inboxFilter == f;
                        final count = switch (f) {
                          'All' => _inboxAllCount,
                          'Unread' => _inboxUnreadCount,
                          'Open' => _inboxOpenCount,
                          'Closed' => _inboxClosedCount,
                          _ => null,
                        };
                        return Padding(
                          padding: const EdgeInsets.only(right: 6),
                          child: InkWell(
                            borderRadius: BorderRadius.circular(999),
                            onTap: () => _changeInboxFilter(f),
                            child: Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 12,
                                vertical: 5,
                              ),
                              decoration: BoxDecoration(
                                color: active
                                    ? (isDark
                                        ? const Color(0xFF0A332C)
                                        : const Color(0xFFD8FDD2))
                                    : (isDark
                                        ? const Color(0xFF202C33)
                                        : const Color(0xFFF0F2F5)),
                                borderRadius: BorderRadius.circular(999),
                              ),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Text(
                                    f,
                                    style: TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.w700,
                                      color: active
                                          ? (isDark
                                              ? _kWaUnreadGreen
                                              : const Color(0xFF0A5C36))
                                          : (isDark
                                              ? const Color(0xFF8696A0)
                                              : const Color(0xFF54656F)),
                                    ),
                                  ),
                                  if (count != null && count > 0) ...[
                                    const SizedBox(width: 5),
                                    Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 6,
                                        vertical: 1,
                                      ),
                                      decoration: BoxDecoration(
                                        color: active
                                            ? (isDark
                                                ? _kWaUnreadGreen
                                                    .withValues(alpha: 0.22)
                                                : const Color(0xFF0A5C36)
                                                    .withValues(alpha: 0.14))
                                            : (isDark
                                                ? Colors.white
                                                    .withValues(alpha: 0.08)
                                                : Colors.black
                                                    .withValues(alpha: 0.06)),
                                        borderRadius:
                                            BorderRadius.circular(999),
                                      ),
                                      child: Text(
                                        '$count',
                                        style: TextStyle(
                                          fontSize: 10.5,
                                          fontWeight: FontWeight.w800,
                                          color: active
                                              ? (isDark
                                                  ? _kWaUnreadGreen
                                                  : const Color(0xFF0A5C36))
                                              : (isDark
                                                  ? const Color(0xFFCBD5E1)
                                                  : const Color(0xFF475569)),
                                        ),
                                      ),
                                    ),
                                  ],
                                ],
                              ),
                            ),
                          ),
                        );
                      }).toList(),
                    ),
                  ),
                ],
                if (_section == 'Templates') ...[
                  const SizedBox(height: 9),
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: [
                        'All',
                        'Approved',
                        'Pending',
                        'Draft',
                        'Rejected',
                      ].map((f) {
                        final active = _templateFilter == f;
                        return Padding(
                          padding: const EdgeInsets.only(right: 6),
                          child: InkWell(
                            borderRadius: BorderRadius.circular(999),
                            onTap: () => setState(() => _templateFilter = f),
                            child: Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 12,
                                vertical: 5,
                              ),
                              decoration: BoxDecoration(
                                color: active
                                    ? (isDark
                                        ? const Color(0xFF0A332C)
                                        : const Color(0xFFD8FDD2))
                                    : (isDark
                                        ? const Color(0xFF202C33)
                                        : const Color(0xFFF0F2F5)),
                                borderRadius: BorderRadius.circular(999),
                              ),
                              child: Text(
                                f,
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                  color: active
                                      ? (isDark
                                          ? _kWaUnreadGreen
                                          : const Color(0xFF0A5C36))
                                      : (isDark
                                          ? const Color(0xFF8696A0)
                                          : const Color(0xFF54656F)),
                                ),
                              ),
                            ),
                          ),
                        );
                      }).toList(),
                    ),
                  ),
                ],
              ],
            ),
          ),
          Expanded(
            child: Builder(
              builder: (context) {
                if (_loading) {
                  return const Center(child: CircularProgressIndicator());
                }
                if (_error != null) {
                  return AppErrorView(error: _error!, onRetry: _reload);
                }
                final rawItems = _items;
                final q = _search.trim().toLowerCase();
                List<Map<String, dynamic>> items;
                if (_section == 'Inbox') {
                  items = rawItems.where((row) {
                    final unread =
                        _number(row, ['unreadCount', 'unread_count']);
                    final st = _text(row, ['status'], 'open').toLowerCase();
                    if (_inboxFilter == 'Unread' && unread <= 0) return false;
                    if (_inboxFilter == 'Open' && st == 'closed') return false;
                    if (_inboxFilter == 'Closed' && st != 'closed') {
                      return false;
                    }
                    return true;
                  }).toList(growable: false);
                } else if (_section == 'Templates') {
                  items = rawItems.where((row) {
                    final st = _text(row, ['status'], 'DRAFT').toUpperCase();
                    if (_templateFilter != 'All' &&
                        st != _templateFilter.toUpperCase()) {
                      return false;
                    }
                    if (q.isEmpty) return true;
                    return _text(row, ['name', 'templateName', 'category'])
                            .toLowerCase()
                            .contains(q) ||
                        _text(row, ['bodyText', 'body_text', 'status'])
                            .toLowerCase()
                            .contains(q);
                  }).toList(growable: false);
                } else if (q.isEmpty || _section == 'Contacts') {
                  items = rawItems;
                } else {
                  items = rawItems.where((row) {
                    return _text(row, ['name', 'templateName', 'campaignName'])
                            .toLowerCase()
                            .contains(q) ||
                        _text(row, ['bodyText', 'body_text', 'status'])
                            .toLowerCase()
                            .contains(q);
                  }).toList(growable: false);
                }
                if (items.isEmpty) {
                  final hasFilter =
                      (_section == 'Inbox' && _inboxFilter != 'All') ||
                          (_section == 'Templates' && _templateFilter != 'All');
                  final activeFilterName =
                      _section == 'Templates' ? _templateFilter : _inboxFilter;
                  return EmptyState(
                    icon: _sectionIcon(_section),
                    title: hasFilter
                        ? 'No ${activeFilterName.toLowerCase()} ${_section.toLowerCase()}'
                        : 'No ${_section.toLowerCase()} found',
                    message: hasFilter
                        ? 'Switch to All to see every ${_section == 'Templates' ? 'WhatsApp template' : 'WhatsApp conversation'}.'
                        : 'Records synchronized from the existing WhatsApp Cloud API backend will appear here.',
                  );
                }
                final isFlatList =
                    _section == 'Inbox' || _section == 'Contacts';
                final showPaginationFooter = isFlatList &&
                    (_hasMore || _loadingMore || _items.length > 50);
                final canEditTemplate = permissions == null ||
                    permissions.can('whatsapp_crm', 'edit');
                final canDeleteTemplate = permissions == null ||
                    permissions.can('whatsapp_crm', 'delete');
                final approvedTemplateCount = _section == 'Templates'
                    ? rawItems
                        .where((r) =>
                            _text(r, ['status']).toUpperCase() == 'APPROVED')
                        .length
                    : 0;
                final pendingTemplateCount = _section == 'Templates'
                    ? rawItems
                        .where((r) =>
                            _text(r, ['status']).toUpperCase() == 'PENDING')
                        .length
                    : 0;
                final draftTemplateCount = _section == 'Templates'
                    ? rawItems
                        .where((r) =>
                            _text(r, ['status']).toUpperCase() == 'DRAFT')
                        .length
                    : 0;
                final headerOffset = _section == 'Templates' ? 1 : 0;
                final totalListCount =
                    items.length + headerOffset + (showPaginationFooter ? 1 : 0);
                return RefreshIndicator(
                  color: _kWaAccentGreen,
                  onRefresh: () => _loadFirstPage(showSpinner: false),
                  child: ListView.separated(
                    controller: _scrollCtrl,
                    padding: isFlatList
                        ? const EdgeInsets.only(bottom: 32)
                        : EdgeInsets.fromLTRB(
                            14,
                            10,
                            14,
                            createAction != null ? 96 : 32,
                          ),
                    itemCount: totalListCount,
                    separatorBuilder: (_, index) {
                      if (showPaginationFooter &&
                          index >= items.length + headerOffset - 1) {
                        return const SizedBox.shrink();
                      }
                      return isFlatList
                          ? Divider(
                              height: 0.6,
                              thickness: 0.6,
                              indent: 76,
                              endIndent: 16,
                              color: isDark
                                  ? Colors.white.withValues(alpha: 0.08)
                                  : const Color(0xFFE9EDEF),
                            )
                          : const SizedBox(height: 12);
                    },
                    itemBuilder: (context, index) {
                      if (_section == 'Templates' && index == 0) {
                        return _TemplatesSummaryStrip(
                          total: rawItems.length,
                          approved: approvedTemplateCount,
                          pending: pendingTemplateCount,
                          drafts: draftTemplateCount,
                        );
                      }
                      final dataIndex = index - headerOffset;
                      if (showPaginationFooter && dataIndex >= items.length) {
                        final noun =
                            _section == 'Inbox' ? 'chats' : 'contacts';
                        return Padding(
                          padding: const EdgeInsets.fromLTRB(16, 14, 16, 20),
                          child: Center(
                            child: _hasMore || _loadingMore
                                ? OutlinedButton.icon(
                                    onPressed: _loadingMore ? null : _loadMore,
                                    style: OutlinedButton.styleFrom(
                                      foregroundColor: _kWaHeaderLight,
                                      side: const BorderSide(
                                        color: Color(0xFFCBD5E1),
                                      ),
                                      shape: const StadiumBorder(),
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 18,
                                        vertical: 10,
                                      ),
                                    ),
                                    icon: _loadingMore
                                        ? const SizedBox.square(
                                            dimension: 15,
                                            child: CircularProgressIndicator(
                                              strokeWidth: 2,
                                              color: _kWaAccentGreen,
                                            ),
                                          )
                                        : const Icon(
                                            Icons.expand_more_rounded,
                                            size: 18,
                                          ),
                                    label: Text(
                                      _loadingMore
                                          ? 'Loading more $noun…'
                                          : 'Load more $noun (${_items.length} of $_totalCount)',
                                      style: const TextStyle(
                                        fontSize: 12.5,
                                        fontWeight: FontWeight.w700,
                                      ),
                                    ),
                                  )
                                : Text(
                                    'Showing all ${_items.length} $noun',
                                    style: TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.w600,
                                      color: isDark
                                          ? const Color(0xFF8696A0)
                                          : const Color(0xFF667781),
                                    ),
                                  ),
                          ),
                        );
                      }
                      final item = items[dataIndex];
                      return switch (_section) {
                        'Contacts' => _ContactTile(
                            contact: item,
                            onTap: () => _openContact(item),
                            onOpenProfile: () => _openContactProfile(item),
                          ),
                        'Templates' => _TemplateCard(
                            template: item,
                            busy: _busyTemplateId == _text(item, ['id']),
                            canEdit: canEditTemplate,
                            canCreate: canCreateTemplate,
                            canDelete: canDeleteTemplate,
                            onPreview: () => _openTemplatePreview(item),
                            onChangeImage: () =>
                                _changeTemplateHeaderImage(item),
                            onSubmit: () => _submitTemplate(item),
                            onDuplicate: () => _duplicateTemplate(item),
                            onDelete: () => _deleteTemplate(item),
                          ),
                        'Campaigns' => _CampaignCard(
                            campaign: item,
                            onTap: () => _openCampaignDetail(item),
                          ),
                        _ => _ConversationTile(
                            conversation: item,
                            onTap: () => _openConversation(item),
                            onAvatarTap: () =>
                                _openProfileFromConversation(item),
                          ),
                      };
                    },
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _ConversationTile extends StatelessWidget {
  const _ConversationTile({
    required this.conversation,
    required this.onTap,
    required this.onAvatarTap,
  });
  final Map<String, dynamic> conversation;
  final VoidCallback onTap;
  final VoidCallback onAvatarTap;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final name = _text(conversation, ['contactName', 'contact_name', 'name'],
        'WhatsApp contact');
    final phone = _text(conversation, ['contactPhone', 'contact_phone']);
    final avatarUrl = _text(
      conversation,
      ['contactAvatarUrl', 'contact_avatar_url', 'avatarUrl'],
      _text(_map(conversation['contact']), ['avatarUrl', 'avatar_url']),
    );
    final rawLast =
        _text(conversation, ['lastMessageText', 'last_message_text']);
    final lastPreview = rawLast.isNotEmpty
        ? rawLast.replaceAll(RegExp(r'\s+'), ' ').trim()
        : (phone.isNotEmpty ? phone : 'Tap to start chatting');
    final tsRaw = _text(conversation, [
      'lastMessageAt',
      'last_message_at',
      'lastMessageTimestamp',
      'updatedAt',
      'updated_at',
    ]);
    final tsLabel = _formatInboxTimestamp(tsRaw);
    final unread = int.tryParse(
            '${conversation['unreadCount'] ?? conversation['unread_count'] ?? 0}') ??
        0;
    final status = _text(conversation, ['status'], 'open').toLowerCase();

    return Material(
      color: isDark ? const Color(0xFF111B21) : Colors.white,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
          child: Row(
            children: [
              GestureDetector(
                onTap: onAvatarTap,
                child: _WhatsAppAvatar(
                  name: name,
                  avatarUrl: avatarUrl,
                  radius: 25,
                ),
              ),
              const SizedBox(width: 13),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 15.5,
                              fontWeight: unread > 0
                                  ? FontWeight.w800
                                  : FontWeight.w700,
                              color: isDark
                                  ? const Color(0xFFE9EDEF)
                                  : const Color(0xFF111B21),
                            ),
                          ),
                        ),
                        if (tsLabel.isNotEmpty) ...[
                          const SizedBox(width: 8),
                          Text(
                            tsLabel,
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: unread > 0
                                  ? FontWeight.w700
                                  : FontWeight.w500,
                              color: unread > 0
                                  ? _kWaUnreadGreen
                                  : (isDark
                                      ? const Color(0xFF8696A0)
                                      : const Color(0xFF667781)),
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 3.5),
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            lastPreview,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13.5,
                              fontWeight: unread > 0
                                  ? FontWeight.w600
                                  : FontWeight.w400,
                              color: unread > 0
                                  ? (isDark
                                      ? const Color(0xFFD1D7DB)
                                      : const Color(0xFF3B4A54))
                                  : (isDark
                                      ? const Color(0xFF8696A0)
                                      : const Color(0xFF667781)),
                            ),
                          ),
                        ),
                        if (status == 'closed' && unread == 0) ...[
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 7,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: isDark
                                  ? const Color(0xFF202C33)
                                  : const Color(0xFFF0F2F5),
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: Text(
                              'Closed',
                              style: TextStyle(
                                fontSize: 10,
                                fontWeight: FontWeight.w700,
                                color: isDark
                                    ? const Color(0xFF8696A0)
                                    : const Color(0xFF667781),
                              ),
                            ),
                          ),
                        ],
                        if (unread > 0) ...[
                          const SizedBox(width: 8),
                          Container(
                            constraints: const BoxConstraints(
                              minWidth: 21,
                              minHeight: 21,
                            ),
                            padding: const EdgeInsets.symmetric(
                              horizontal: 6,
                              vertical: 2,
                            ),
                            alignment: Alignment.center,
                            decoration: const BoxDecoration(
                              color: _kWaUnreadGreen,
                              shape: BoxShape.rectangle,
                              borderRadius:
                                  BorderRadius.all(Radius.circular(999)),
                            ),
                            child: Text(
                              unread > 99 ? '99+' : '$unread',
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 11,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ContactTile extends StatelessWidget {
  const _ContactTile({
    required this.contact,
    required this.onTap,
    required this.onOpenProfile,
  });
  final Map<String, dynamic> contact;
  final VoidCallback onTap;
  final VoidCallback onOpenProfile;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final name = _text(contact, ['name'], 'Contact');
    final phone = _text(contact, ['phone', 'phoneNormalized']);
    final company = _text(contact, ['companyName', 'company_name']);
    final avatarUrl = _text(contact, ['avatarUrl', 'avatar_url']);
    final consent =
        _text(contact, ['consentStatus', 'consent_status'], 'Unknown');

    return Material(
      color: isDark ? const Color(0xFF111B21) : Colors.white,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          child: Row(
            children: [
              GestureDetector(
                onTap: onOpenProfile,
                child: _WhatsAppAvatar(
                  name: name,
                  avatarUrl: avatarUrl,
                  radius: 23,
                ),
              ),
              const SizedBox(width: 13),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w700,
                        color: isDark
                            ? const Color(0xFFE9EDEF)
                            : const Color(0xFF111B21),
                      ),
                    ),
                    const SizedBox(height: 2.5),
                    Text(
                      [company, phone].where((v) => v.isNotEmpty).join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 13,
                        color: isDark
                            ? const Color(0xFF8696A0)
                            : const Color(0xFF667781),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 6),
              StatusPill(consent, compact: true),
              const SizedBox(width: 2),
              IconButton(
                tooltip: 'View profile',
                onPressed: onOpenProfile,
                visualDensity: VisualDensity.compact,
                icon: Icon(
                  Icons.info_outline_rounded,
                  size: 20,
                  color: isDark ? const Color(0xFF8696A0) : _kWaHeaderLight,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TemplatesSummaryStrip extends StatelessWidget {
  const _TemplatesSummaryStrip({
    required this.total,
    required this.approved,
    required this.pending,
    required this.drafts,
  });

  final int total;
  final int approved;
  final int pending;
  final int drafts;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return Row(
      children: [
        _TemplateStatPill(
          label: 'Total',
          value: total,
          color: AppTokens.brand,
          isDark: isDark,
        ),
        const SizedBox(width: 8),
        _TemplateStatPill(
          label: 'Approved',
          value: approved,
          color: _kWaAccentGreen,
          isDark: isDark,
        ),
        const SizedBox(width: 8),
        _TemplateStatPill(
          label: 'Pending',
          value: pending,
          color: AppTokens.warning,
          isDark: isDark,
        ),
        const SizedBox(width: 8),
        _TemplateStatPill(
          label: 'Drafts',
          value: drafts,
          color: AppTokens.textSecondaryLight,
          isDark: isDark,
        ),
      ],
    );
  }
}

class _TemplateStatPill extends StatelessWidget {
  const _TemplateStatPill({
    required this.label,
    required this.value,
    required this.color,
    required this.isDark,
  });

  final String label;
  final int value;
  final Color color;
  final bool isDark;

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
        decoration: BoxDecoration(
          color: isDark ? const Color(0xFF1F2C34) : const Color(0xFFF8FAFC),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
            color: isDark
                ? Colors.white.withValues(alpha: 0.08)
                : const Color(0xFFE7ECF3),
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '$value',
              style: TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w800,
                color: color,
                height: 1.1,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
            const SizedBox(height: 2),
            Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 10.5,
                fontWeight: FontWeight.w700,
                color:
                    isDark ? const Color(0xFF8696A0) : const Color(0xFF64748B),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _TemplateCard extends StatelessWidget {
  const _TemplateCard({
    required this.template,
    this.busy = false,
    this.canEdit = true,
    this.canCreate = true,
    this.canDelete = true,
    this.onPreview,
    this.onChangeImage,
    this.onSubmit,
    this.onDuplicate,
    this.onDelete,
  });

  final Map<String, dynamic> template;
  final bool busy;
  final bool canEdit;
  final bool canCreate;
  final bool canDelete;
  final VoidCallback? onPreview;
  final VoidCallback? onChangeImage;
  final VoidCallback? onSubmit;
  final VoidCallback? onDuplicate;
  final VoidCallback? onDelete;

  static (Color bg, Color fg, IconData icon) _statusStyle(String status) {
    return switch (status.toUpperCase()) {
      'APPROVED' => (
          const Color(0xFFDCFCE7),
          const Color(0xFF15803D),
          Icons.verified_rounded,
        ),
      'PENDING' => (
          const Color(0xFFFEF3C7),
          const Color(0xFFB45309),
          Icons.schedule_rounded,
        ),
      'REJECTED' => (
          const Color(0xFFFEE2E2),
          const Color(0xFFB91C1C),
          Icons.error_outline_rounded,
        ),
      _ => (
          const Color(0xFFF1F5F9),
          const Color(0xFF475569),
          Icons.edit_note_rounded,
        ),
    };
  }

  static (Color bg, Color fg) _categoryStyle(String category) {
    return switch (category.toUpperCase()) {
      'MARKETING' => (const Color(0xFFF3E8FF), const Color(0xFF7E22CE)),
      'AUTHENTICATION' => (const Color(0xFFDBEAFE), const Color(0xFF1D4ED8)),
      _ => (const Color(0xFFCFFAFE), const Color(0xFF0E7490)),
    };
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final rawName = _text(template, ['name', 'templateName'], 'template');
    final displayName = rawName
        .replaceAll('_', ' ')
        .trim()
        .split(RegExp(r'\s+'))
        .map((w) => w.isEmpty
            ? ''
            : '${w[0].toUpperCase()}${w.length > 1 ? w.substring(1) : ''}')
        .join(' ');
    final body = _text(template, ['bodyText', 'body_text'], 'No preview');
    final category = _text(template, ['category'], 'UTILITY').toUpperCase();
    final language = _text(template, ['language'], 'en').toUpperCase();
    final status = _text(template, ['status'], 'DRAFT').toUpperCase();
    final headerType =
        _text(template, ['headerType', 'header_type'], 'NONE').toUpperCase();
    final headerContent = _text(template, ['headerContent', 'header_content']);
    final headerUrl = resolveSafeTemplateHeaderMedia(
      template,
      allowDataUrl: true,
    );
    final footer = _text(template, ['footerText', 'footer_text']);
    final buttons = _maps(template['buttons']);
    final rejection = _text(template, ['rejectionReason', 'rejection_reason']);
    final varCount = RegExp(r'\{\{\d+\}\}').allMatches(body).length;
    final (stBg, stFg, stIcon) = _statusStyle(status);
    final (catBg, catFg) = _categoryStyle(category);
    final canSubmitStatus = status == 'DRAFT' || status == 'REJECTED';

    return Container(
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF1A252C) : Colors.white,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(
          color: isDark
              ? Colors.white.withValues(alpha: 0.08)
              : const Color(0xFFE7ECF3),
        ),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: isDark ? 0.22 : 0.04),
            blurRadius: 10,
            offset: const Offset(0, 3),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 14, 10, 10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      width: 38,
                      height: 38,
                      decoration: BoxDecoration(
                        color: headerType == 'IMAGE'
                            ? const Color(0xFFDCFCE7)
                            : headerType == 'DOCUMENT'
                                ? const Color(0xFFDBEAFE)
                                : headerType == 'VIDEO'
                                    ? const Color(0xFFFEF3C7)
                                    : const Color(0xFFCFFAFE),
                        borderRadius: BorderRadius.circular(11),
                      ),
                      child: Icon(
                        headerType == 'IMAGE'
                            ? Icons.image_outlined
                            : headerType == 'DOCUMENT'
                                ? Icons.picture_as_pdf_outlined
                                : headerType == 'VIDEO'
                                    ? Icons.videocam_outlined
                                    : Icons.chat_outlined,
                        size: 20,
                        color: headerType == 'IMAGE'
                            ? const Color(0xFF15803D)
                            : headerType == 'DOCUMENT'
                                ? const Color(0xFF1D4ED8)
                                : headerType == 'VIDEO'
                                    ? const Color(0xFFB45309)
                                    : const Color(0xFF0E7490),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            displayName.isEmpty ? rawName : displayName,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w800,
                              color: isDark
                                  ? const Color(0xFFE9EDEF)
                                  : const Color(0xFF1E293B),
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            rawName,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 11.5,
                              fontFamily: 'monospace',
                              color: isDark
                                  ? const Color(0xFF8696A0)
                                  : const Color(0xFF64748B),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 9,
                        vertical: 4,
                      ),
                      decoration: BoxDecoration(
                        color: stBg,
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(stIcon, size: 13, color: stFg),
                          const SizedBox(width: 4),
                          Text(
                            status,
                            style: TextStyle(
                              fontSize: 10.5,
                              fontWeight: FontWeight.w800,
                              color: stFg,
                            ),
                          ),
                        ],
                      ),
                    ),
                    PopupMenuButton<String>(
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(minWidth: 165),
                      icon: Icon(
                        Icons.more_vert_rounded,
                        size: 20,
                        color: isDark
                            ? const Color(0xFF8696A0)
                            : const Color(0xFF64748B),
                      ),
                      onSelected: (action) {
                        switch (action) {
                          case 'preview':
                            onPreview?.call();
                          case 'image':
                            onChangeImage?.call();
                          case 'submit':
                            onSubmit?.call();
                          case 'duplicate':
                            onDuplicate?.call();
                          case 'copy':
                            _copyToClipboard(
                              context,
                              rawName,
                              'Template name copied',
                            );
                          case 'delete':
                            onDelete?.call();
                        }
                      },
                      itemBuilder: (_) => [
                        const PopupMenuItem(
                          value: 'preview',
                          child: Row(
                            children: [
                              Icon(Icons.visibility_outlined, size: 18),
                              SizedBox(width: 10),
                              Text('Full Preview'),
                            ],
                          ),
                        ),
                        if (headerType == 'IMAGE' && canEdit)
                          const PopupMenuItem(
                            value: 'image',
                            child: Row(
                              children: [
                                Icon(Icons.photo_library_outlined, size: 18),
                                SizedBox(width: 10),
                                Text('Change Header Image'),
                              ],
                            ),
                          ),
                        if (canSubmitStatus && canCreate)
                          const PopupMenuItem(
                            value: 'submit',
                            child: Row(
                              children: [
                                Icon(Icons.cloud_upload_outlined, size: 18),
                                SizedBox(width: 10),
                                Text('Submit to Meta'),
                              ],
                            ),
                          ),
                        if (canCreate)
                          const PopupMenuItem(
                            value: 'duplicate',
                            child: Row(
                              children: [
                                Icon(Icons.copy_all_outlined, size: 18),
                                SizedBox(width: 10),
                                Text('Duplicate as Draft'),
                              ],
                            ),
                          ),
                        const PopupMenuItem(
                          value: 'copy',
                          child: Row(
                            children: [
                              Icon(Icons.content_copy_rounded, size: 18),
                              SizedBox(width: 10),
                              Text('Copy Template ID'),
                            ],
                          ),
                        ),
                        if (canDelete)
                          PopupMenuItem(
                            value: 'delete',
                            child: Row(
                              children: [
                                Icon(
                                  Icons.delete_outline_rounded,
                                  size: 18,
                                  color: Theme.of(context).colorScheme.error,
                                ),
                                const SizedBox(width: 10),
                                Text(
                                  'Delete',
                                  style: TextStyle(
                                    color: Theme.of(context).colorScheme.error,
                                  ),
                                ),
                              ],
                            ),
                          ),
                      ],
                    ),
                  ],
                ),
                const SizedBox(height: 9),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    _MiniMetaBadge(label: category, bg: catBg, fg: catFg),
                    _MiniMetaBadge(
                      label: language,
                      bg: isDark
                          ? const Color(0xFF233138)
                          : const Color(0xFFF1F5F9),
                      fg: isDark
                          ? const Color(0xFFCBD5E1)
                          : const Color(0xFF475569),
                    ),
                    if (headerType != 'NONE')
                      _MiniMetaBadge(
                        label: '$headerType HEADER',
                        bg: isDark
                            ? const Color(0xFF0A332C)
                            : const Color(0xFFECFEFF),
                        fg: isDark ? _kWaUnreadGreen : const Color(0xFF0E7490),
                      ),
                    if (varCount > 0)
                      _MiniMetaBadge(
                        label: '$varCount ${varCount == 1 ? 'var' : 'vars'}',
                        bg: isDark
                            ? const Color(0xFF2B2416)
                            : const Color(0xFFFFFBEB),
                        fg: isDark
                            ? const Color(0xFFFBBF24)
                            : const Color(0xFFB45309),
                      ),
                  ],
                ),
              ],
            ),
          ),
          // Authentic WhatsApp message preview container
          Container(
            margin: const EdgeInsets.symmetric(horizontal: 12),
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: isDark ? _kWaWallpaperDark : _kWaWallpaperLight,
              borderRadius: BorderRadius.circular(14),
            ),
            child: Container(
              padding: const EdgeInsets.all(9),
              decoration: BoxDecoration(
                color: isDark ? _kWaIncomingDark : Colors.white,
                borderRadius: BorderRadius.circular(11),
                boxShadow: [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: isDark ? 0.24 : 0.06),
                    blurRadius: 4,
                    offset: const Offset(0, 1),
                  ),
                ],
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (headerType == 'TEXT' && headerContent.isNotEmpty) ...[
                    Text(
                      headerContent,
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w800,
                        color: isDark
                            ? const Color(0xFFE9EDEF)
                            : const Color(0xFF111B21),
                      ),
                    ),
                    const SizedBox(height: 6),
                  ],
                  if (headerType == 'IMAGE' && headerUrl.isNotEmpty) ...[
                    GestureDetector(
                      onTap: () => _openImageViewer(
                        context,
                        displayName.isEmpty ? rawName : displayName,
                        headerUrl,
                      ),
                      child: Stack(
                        children: [
                          ClipRRect(
                            borderRadius: BorderRadius.circular(8),
                            child: _CrmMediaImage(
                              url: headerUrl,
                              height: 168,
                              width: double.infinity,
                              fit: BoxFit.cover,
                              unavailableLabel:
                                  'Template header image unavailable',
                            ),
                          ),
                          Positioned(
                            top: 8,
                            right: 8,
                            child: Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 7,
                                vertical: 3,
                              ),
                              decoration: BoxDecoration(
                                color: Colors.black.withValues(alpha: 0.56),
                                borderRadius: BorderRadius.circular(999),
                              ),
                              child: const Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Icon(
                                    Icons.zoom_in_rounded,
                                    size: 12,
                                    color: Colors.white,
                                  ),
                                  SizedBox(width: 3),
                                  Text(
                                    'IMAGE',
                                    style: TextStyle(
                                      color: Colors.white,
                                      fontSize: 9.5,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 8),
                  ],
                  if (['VIDEO', 'DOCUMENT'].contains(headerType)) ...[
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 10,
                      ),
                      decoration: BoxDecoration(
                        color: isDark
                            ? const Color(0xFF182229)
                            : const Color(0xFFF0F2F5),
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Row(
                        children: [
                          Icon(
                            headerType == 'VIDEO'
                                ? Icons.play_circle_fill_rounded
                                : Icons.description_rounded,
                            color: _kWaAccentGreen,
                            size: 24,
                          ),
                          const SizedBox(width: 9),
                          Expanded(
                            child: Text(
                              headerContent.isNotEmpty &&
                                      !headerContent.startsWith('http')
                                  ? headerContent
                                  : '$headerType header attachment',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 12.5,
                                fontWeight: FontWeight.w700,
                                color: isDark
                                    ? const Color(0xFFE9EDEF)
                                    : const Color(0xFF111B21),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 8),
                  ],
                  _TemplateBodyRichText(
                    body: body,
                    maxLines: 5,
                    isDark: isDark,
                  ),
                  if (footer.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(
                      footer,
                      style: TextStyle(
                        fontSize: 11.5,
                        color: isDark
                            ? const Color(0xFF8696A0)
                            : const Color(0xFF667781),
                      ),
                    ),
                  ],
                  for (final button in buttons)
                    Container(
                      width: double.infinity,
                      margin: const EdgeInsets.only(top: 7),
                      padding: const EdgeInsets.only(top: 7, bottom: 2),
                      decoration: BoxDecoration(
                        border: Border(
                          top: BorderSide(
                            color: isDark
                                ? Colors.white.withValues(alpha: 0.10)
                                : Colors.black.withValues(alpha: 0.08),
                          ),
                        ),
                      ),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(
                            _buttonIcon(_text(button, ['type'])),
                            size: 15,
                            color:
                                isDark ? _kWaBlueTick : const Color(0xFF007BFC),
                          ),
                          const SizedBox(width: 6),
                          Flexible(
                            child: Text(
                              _text(button, ['text', 'title'], 'Action'),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                                color: isDark
                                    ? _kWaBlueTick
                                    : const Color(0xFF007BFC),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ),
          if (rejection.isNotEmpty)
            Container(
              margin: const EdgeInsets.fromLTRB(12, 10, 12, 0),
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: const Color(0xFFFEE2E2),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Icon(
                    Icons.warning_amber_rounded,
                    size: 17,
                    color: Color(0xFFB91C1C),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      'Rejection reason: $rejection',
                      style: const TextStyle(
                        fontSize: 12,
                        color: Color(0xFF991B1B),
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
            child: busy
                ? const Center(
                    child: Padding(
                      padding: EdgeInsets.symmetric(vertical: 6),
                      child: SizedBox(
                        width: 20,
                        height: 20,
                        child: CircularProgressIndicator(
                          strokeWidth: 2.2,
                          color: _kWaAccentGreen,
                        ),
                      ),
                    ),
                  )
                : Row(
                    children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          style: OutlinedButton.styleFrom(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 8,
                            ),
                            minimumSize: const Size(0, 36),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                          onPressed: onPreview,
                          icon: const Icon(Icons.visibility_outlined, size: 16),
                          label: const Text(
                            'Preview',
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ),
                      if (headerType == 'IMAGE' && canEdit) ...[
                        const SizedBox(width: 8),
                        Expanded(
                          child: FilledButton.tonalIcon(
                            style: FilledButton.styleFrom(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 10,
                                vertical: 8,
                              ),
                              minimumSize: const Size(0, 36),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(10),
                              ),
                            ),
                            onPressed: onChangeImage,
                            icon: const Icon(
                              Icons.photo_camera_back_outlined,
                              size: 16,
                            ),
                            label: const Text(
                              'Header Image',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 12.5,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ),
                      ],
                      if (canSubmitStatus && canCreate) ...[
                        const SizedBox(width: 8),
                        Expanded(
                          child: FilledButton.icon(
                            style: FilledButton.styleFrom(
                              backgroundColor: _kWaAccentGreen,
                              foregroundColor: Colors.white,
                              padding: const EdgeInsets.symmetric(
                                horizontal: 10,
                                vertical: 8,
                              ),
                              minimumSize: const Size(0, 36),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(10),
                              ),
                            ),
                            onPressed: onSubmit,
                            icon: const Icon(Icons.cloud_upload_outlined,
                                size: 16),
                            label: const Text(
                              'Submit',
                              style: TextStyle(
                                fontSize: 12.5,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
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

class _MiniMetaBadge extends StatelessWidget {
  const _MiniMetaBadge({
    required this.label,
    required this.bg,
    required this.fg,
  });

  final String label;
  final Color bg;
  final Color fg;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(7),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 10.5,
          fontWeight: FontWeight.w700,
          color: fg,
        ),
      ),
    );
  }
}

class _TemplateBodyRichText extends StatelessWidget {
  const _TemplateBodyRichText({
    required this.body,
    required this.isDark,
    this.maxLines,
  });

  final String body;
  final bool isDark;
  final int? maxLines;

  @override
  Widget build(BuildContext context) {
    final baseStyle = TextStyle(
      fontSize: 13.5,
      height: 1.4,
      color: isDark ? const Color(0xFFE9EDEF) : const Color(0xFF111B21),
    );
    final varBg = isDark ? const Color(0xFF0A332C) : const Color(0xFFCFFAFE);
    final varFg = isDark ? _kWaUnreadGreen : const Color(0xFF0E7490);
    final regex = RegExp(r'\{\{\d+\}\}');
    final spans = <InlineSpan>[];
    var lastEnd = 0;
    for (final match in regex.allMatches(body)) {
      if (match.start > lastEnd) {
        spans.add(TextSpan(text: body.substring(lastEnd, match.start)));
      }
      spans.add(
        TextSpan(
          text: ' ${match.group(0)} ',
          style: TextStyle(
            backgroundColor: varBg,
            color: varFg,
            fontWeight: FontWeight.w800,
            fontSize: 12.5,
          ),
        ),
      );
      lastEnd = match.end;
    }
    if (lastEnd < body.length) {
      spans.add(TextSpan(text: body.substring(lastEnd)));
    }
    return Text.rich(
      TextSpan(style: baseStyle, children: spans),
      maxLines: maxLines,
      overflow: maxLines == null ? TextOverflow.visible : TextOverflow.ellipsis,
    );
  }
}

class _TemplateDetailPreviewSheet extends StatelessWidget {
  const _TemplateDetailPreviewSheet({required this.template});
  final Map<String, dynamic> template;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final name = _text(template, ['name', 'templateName'], 'Template');
    final status = _text(template, ['status'], 'DRAFT').toUpperCase();
    final category = _text(template, ['category'], 'UTILITY').toUpperCase();
    final language = _text(template, ['language'], 'en');
    final headerType =
        _text(template, ['headerType', 'header_type'], 'NONE').toUpperCase();
    final headerContent = _text(template, ['headerContent', 'header_content']);
    final headerUrl =
        resolveSafeTemplateHeaderMedia(template, allowDataUrl: true);
    final rawBody = _text(template, ['bodyText', 'body_text']);
    final sampleValues = template['bodyExampleValues'] is List
        ? (template['bodyExampleValues'] as List)
            .map((e) => e.toString())
            .toList()
        : template['body_example_values'] is List
            ? (template['body_example_values'] as List)
                .map((e) => e.toString())
                .toList()
            : const <String>[];
    final renderedBody = sampleValues.isNotEmpty
        ? _renderTemplateBody(rawBody, sampleValues)
        : rawBody;
    final footer = _text(template, ['footerText', 'footer_text']);
    final buttons = _maps(template['buttons'])
        .map((b) => b.map((k, v) => MapEntry(k, v.toString())))
        .toList();

    return FractionallySizedBox(
      heightFactor: 0.85,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 28),
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      name,
                      style: Theme.of(context)
                          .textTheme
                          .titleLarge
                          ?.copyWith(fontWeight: FontWeight.w800),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      '$category · Language: ${language.toUpperCase()}',
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ],
                ),
              ),
              StatusPill(status),
            ],
          ),
          const SizedBox(height: 16),
          _TemplatePreview(
            headerType: headerType,
            headerContent: headerContent,
            headerExample: headerUrl,
            body: renderedBody,
            footer: footer,
            buttons: buttons,
          ),
          if (sampleValues.isNotEmpty) ...[
            const SizedBox(height: 14),
            Text(
              'Sample Variables',
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w800,
                color:
                    isDark ? const Color(0xFF94A3B8) : const Color(0xFF475569),
              ),
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: [
                for (var i = 0; i < sampleValues.length; i++)
                  Chip(
                    visualDensity: VisualDensity.compact,
                    label: Text('{{${i + 1}}} = ${sampleValues[i]}'),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

class _TemplateHeaderImageSheet extends ConsumerStatefulWidget {
  const _TemplateHeaderImageSheet({required this.template});
  final Map<String, dynamic> template;

  @override
  ConsumerState<_TemplateHeaderImageSheet> createState() =>
      _TemplateHeaderImageSheetState();
}

class _TemplateHeaderImageSheetState
    extends ConsumerState<_TemplateHeaderImageSheet> {
  final _urlCtrl = TextEditingController();
  Uint8List? _pickedBytes;
  String _pickedFileName = '';
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _urlCtrl.text = resolveSafeTemplateHeaderMedia(widget.template);
  }

  @override
  void dispose() {
    _urlCtrl.dispose();
    super.dispose();
  }

  Future<void> _pickImage(ImageSource source) async {
    try {
      final picker = ImagePicker();
      final file = await picker.pickImage(
        source: source,
        maxWidth: 1600,
        imageQuality: 85,
      );
      if (file == null) return;
      final bytes = await file.readAsBytes();
      if (bytes.length > maxTemplateHeaderBytes('IMAGE')) {
        setState(() => _error = 'Image exceeds 5 MB WhatsApp limit.');
        return;
      }
      setState(() {
        _pickedBytes = bytes;
        _pickedFileName = file.name.isEmpty ? 'template-header.jpg' : file.name;
        _error = null;
      });
    } catch (error) {
      if (mounted) setState(() => _error = _safeError(error));
    }
  }

  Future<void> _save() async {
    if (_saving) return;
    final id = _text(widget.template, ['id']);
    if (id.isEmpty) return;
    final payload = <String, dynamic>{};
    if (_pickedBytes != null) {
      payload['dataUrl'] = buildTemplateHeaderDataUrl(
        bytes: _pickedBytes!,
        fileName: _pickedFileName,
        headerType: 'IMAGE',
      );
      payload['filename'] = _pickedFileName;
      payload['mimeType'] =
          detectTemplateHeaderMimeType(_pickedFileName, 'IMAGE');
    } else {
      final normalized = normalizeCrmMediaUrl(_urlCtrl.text.trim());
      if (normalized.isEmpty) {
        setState(() =>
            _error = 'Choose an image or enter a valid public HTTPS URL.');
        return;
      }
      payload['headerUrl'] = normalized;
    }

    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await ref
          .read(hrmsRepositoryProvider)
          .updateCrmTemplateHeaderMedia(id, payload);
      if (!mounted) return;
      Navigator.pop(context, true);
    } catch (error) {
      if (mounted) setState(() => _error = _safeError(error));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final name = _text(widget.template, ['name'], 'Template');
    final previewUrl = normalizeCrmMediaUrl(_urlCtrl.text.trim());
    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        4,
        20,
        MediaQuery.viewInsetsOf(context).bottom + 24,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Update Header Image',
              style: Theme.of(context)
                  .textTheme
                  .titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 4),
            Text(
              'Used when sending "$name" in chats and broadcasts.',
              style: Theme.of(context).textTheme.bodySmall,
            ),
            const SizedBox(height: 14),
            if (_pickedBytes != null)
              ClipRRect(
                borderRadius: BorderRadius.circular(12),
                child: Image.memory(
                  _pickedBytes!,
                  height: 170,
                  width: double.infinity,
                  fit: BoxFit.cover,
                ),
              )
            else if (previewUrl.isNotEmpty)
              ClipRRect(
                borderRadius: BorderRadius.circular(12),
                child: _CrmMediaImage(
                  url: previewUrl,
                  height: 170,
                  width: double.infinity,
                  fit: BoxFit.cover,
                  unavailableLabel: 'Header image preview unavailable',
                ),
              ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed:
                        _saving ? null : () => _pickImage(ImageSource.gallery),
                    icon: const Icon(Icons.photo_library_outlined, size: 18),
                    label: const Text('Gallery'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed:
                        _saving ? null : () => _pickImage(ImageSource.camera),
                    icon: const Icon(Icons.photo_camera_outlined, size: 18),
                    label: const Text('Camera'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _urlCtrl,
              enabled: !_saving,
              keyboardType: TextInputType.url,
              onChanged: (_) => setState(() {
                _pickedBytes = null;
              }),
              decoration: const InputDecoration(
                labelText: 'Or paste public HTTPS image URL',
                hintText: 'https://hrms.businz.com/...',
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: 10),
              Text(
                _error!,
                style: TextStyle(
                  color: Theme.of(context).colorScheme.error,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
            const SizedBox(height: 16),
            FilledButton.icon(
              style: FilledButton.styleFrom(
                backgroundColor: _kWaAccentGreen,
                foregroundColor: Colors.white,
              ),
              onPressed: _saving ? null : _save,
              icon: const Icon(Icons.save_rounded),
              label: Text(_saving ? 'Uploading…' : 'Save Header Image'),
            ),
          ],
        ),
      ),
    );
  }
}

class _CampaignCard extends StatelessWidget {
  const _CampaignCard({required this.campaign, required this.onTap});
  final Map<String, dynamic> campaign;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final name = _text(campaign, ['name', 'campaignName'], 'Campaign');
    final template = _text(campaign, ['templateName', 'template_name']);
    final status = _text(campaign, ['status'], 'draft');
    final total = _number(campaign, ['totalRecipients', 'total_recipients']);
    final sent = _number(campaign, ['sentCount', 'sent_count']);
    final delivered = _number(campaign, ['deliveredCount', 'delivered_count']);
    final read = _number(campaign, ['readCount', 'read_count']);
    final failed = _number(campaign, ['failedCount', 'failed_count']);
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  Expanded(
                    child: Text(
                      name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  StatusPill(status),
                ],
              ),
              if (template.isNotEmpty) ...[
                const SizedBox(height: 5),
                Text(
                  'Template: $template',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                        color: Theme.of(context).colorScheme.onSurfaceVariant,
                      ),
                ),
              ],
              const SizedBox(height: 14),
              Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 6, vertical: 10),
                decoration: BoxDecoration(
                  color: Theme.of(context)
                      .colorScheme
                      .surfaceContainerLowest
                      .withValues(alpha: 0.7),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: Theme.of(context)
                        .colorScheme
                        .outlineVariant
                        .withValues(alpha: 0.55),
                  ),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _CampaignMetric('Recipients', total),
                    _CampaignMetric('Sent', sent),
                    _CampaignMetric('Delivered', delivered),
                    _CampaignMetric('Read', read),
                    if (failed > 0) _CampaignMetric('Failed', failed),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _CampaignDetailSheet extends ConsumerStatefulWidget {
  const _CampaignDetailSheet({required this.campaign});
  final Map<String, dynamic> campaign;

  @override
  ConsumerState<_CampaignDetailSheet> createState() =>
      _CampaignDetailSheetState();
}

class _CampaignDetailSheetState extends ConsumerState<_CampaignDetailSheet> {
  late Future<Map<String, dynamic>> _future;

  @override
  void initState() {
    super.initState();
    final id = _text(widget.campaign, ['id']);
    _future = ref.read(hrmsRepositoryProvider).crmBroadcastDetail(id);
  }

  @override
  Widget build(BuildContext context) {
    final name = _text(widget.campaign, ['name', 'campaignName'], 'Campaign');
    return FractionallySizedBox(
      heightFactor: .88,
      child: FutureBuilder<Map<String, dynamic>>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.hasError) {
            return AppErrorView(
              error: snapshot.error!,
              onRetry: () => setState(() {
                _future = ref
                    .read(hrmsRepositoryProvider)
                    .crmBroadcastDetail(_text(widget.campaign, ['id']));
              }),
            );
          }
          final payload = snapshot.data ?? const {};
          final broadcast =
              payload['data'] is Map ? _map(payload['data']) : widget.campaign;
          final recipients = _maps(payload['recipients']);
          return ListView(
            padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      name,
                      style: Theme.of(context)
                          .textTheme
                          .titleLarge
                          ?.copyWith(fontWeight: FontWeight.w800),
                    ),
                  ),
                  StatusPill(_text(broadcast, ['status'], 'completed')),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                'Template: ${_text(broadcast, [
                      'templateName',
                      'template_name'
                    ], '-')}',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 14),
              Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 6, vertical: 10),
                decoration: BoxDecoration(
                  color: Theme.of(context)
                      .colorScheme
                      .surfaceContainerLowest
                      .withValues(alpha: 0.7),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: Theme.of(context)
                        .colorScheme
                        .outlineVariant
                        .withValues(alpha: 0.55),
                  ),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _CampaignMetric(
                        'Total',
                        _number(broadcast,
                            ['totalRecipients', 'total_recipients'])),
                    _CampaignMetric('Sent',
                        _number(broadcast, ['sentCount', 'sent_count'])),
                    _CampaignMetric(
                        'Delivered',
                        _number(
                            broadcast, ['deliveredCount', 'delivered_count'])),
                    _CampaignMetric('Failed',
                        _number(broadcast, ['failedCount', 'failed_count'])),
                  ],
                ),
              ),
              const SizedBox(height: 18),
              Text(
                'Recipients (${recipients.length})',
                style: Theme.of(context)
                    .textTheme
                    .titleMedium
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 8),
              if (recipients.isEmpty)
                const Text('No individual recipient logs recorded yet.')
              else
                for (final r in recipients)
                  Card(
                    margin: const EdgeInsets.only(bottom: 8),
                    child: ListTile(
                      title: Text(_text(r, ['contactName', 'phone'], 'Contact'),
                          style: const TextStyle(fontWeight: FontWeight.w700)),
                      subtitle: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(_text(r, ['phone'])),
                          if (_text(r, ['errorMessage', 'error_message'])
                              .isNotEmpty)
                            Text(
                              formatMetaFailureReason(
                                  _text(r, ['errorMessage', 'error_message'])),
                              style: TextStyle(
                                fontSize: 11.5,
                                color: Theme.of(context).colorScheme.error,
                              ),
                            ),
                        ],
                      ),
                      trailing: StatusPill(_text(r, ['status'], 'sent')),
                    ),
                  ),
            ],
          );
        },
      ),
    );
  }
}

class _CampaignMetric extends StatelessWidget {
  const _CampaignMetric(this.label, this.value);
  final String label;
  final int value;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Expanded(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 2),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            FittedBox(
              fit: BoxFit.scaleDown,
              child: Text(
                '$value',
                maxLines: 1,
                softWrap: false,
                style: const TextStyle(
                  fontSize: 17,
                  height: 1.15,
                  fontWeight: FontWeight.w800,
                ),
              ),
            ),
            const SizedBox(height: 3),
            FittedBox(
              fit: BoxFit.scaleDown,
              child: Text(
                label,
                maxLines: 1,
                softWrap: false,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      fontSize: 11,
                      height: 1.2,
                      color: scheme.onSurfaceVariant,
                      fontWeight: FontWeight.w500,
                    ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class WhatsAppTemplateBuilderScreen extends ConsumerStatefulWidget {
  const WhatsAppTemplateBuilderScreen({
    super.key,
    this.mediaPicker,
  });

  /// Optional test hook to simulate picking Image/Video/Document files.
  final TemplateMediaPickerFn? mediaPicker;

  @override
  ConsumerState<WhatsAppTemplateBuilderScreen> createState() =>
      _WhatsAppTemplateBuilderScreenState();
}

class _WhatsAppTemplateBuilderScreenState
    extends ConsumerState<WhatsAppTemplateBuilderScreen> {
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _body = TextEditingController();
  final _footer = TextEditingController();
  final _headerContent = TextEditingController();
  final _headerExample = TextEditingController();
  final _sampleValues = TextEditingController();
  final ImagePicker _imagePicker = ImagePicker();
  final List<Map<String, String>> _buttons = [];

  String _category = 'UTILITY';
  String _language = 'en';
  String _headerType = 'NONE';
  String _mediaInputMode = 'upload'; // 'upload' | 'url'
  String _headerFileName = '';
  String _headerFileSize = '';
  String _headerFileDataUrl = '';
  Uint8List? _headerImageBytes;
  bool _pickingMedia = false;
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    _body.dispose();
    _footer.dispose();
    _headerContent.dispose();
    _headerExample.dispose();
    _sampleValues.dispose();
    super.dispose();
  }

  void _clearUploadedHeaderFile() {
    _headerFileName = '';
    _headerFileSize = '';
    _headerFileDataUrl = '';
    _headerImageBytes = null;
  }

  Future<PickedTemplateMedia?> _pickMediaFromDevice(
    String headerType,
    String source,
  ) async {
    if (widget.mediaPicker != null) {
      return widget.mediaPicker!(headerType, source);
    }
    if (headerType == 'IMAGE' && (source == 'gallery' || source == 'camera')) {
      final picked = await _imagePicker.pickImage(
        source: source == 'camera' ? ImageSource.camera : ImageSource.gallery,
        maxWidth: 1920,
        imageQuality: 85,
      );
      if (picked == null) return null;
      final bytes = await picked.readAsBytes();
      final name = picked.name.trim().isNotEmpty
          ? picked.name.trim()
          : 'template_image.jpg';
      return PickedTemplateMedia(
        fileName: name,
        bytes: bytes,
        headerType: headerType,
      );
    }
    if (headerType == 'VIDEO' && source == 'gallery') {
      final picked = await _imagePicker.pickVideo(source: ImageSource.gallery);
      if (picked == null) return null;
      final bytes = await picked.readAsBytes();
      final name = picked.name.trim().isNotEmpty
          ? picked.name.trim()
          : 'template_video.mp4';
      return PickedTemplateMedia(
        fileName: name,
        bytes: bytes,
        headerType: headerType,
      );
    }

    final mimeTypes = switch (headerType) {
      'IMAGE' => const ['image/png', 'image/jpeg', 'image/webp', 'image/*'],
      'VIDEO' => const [
          'video/mp4',
          'video/3gpp',
          'video/quicktime',
          'video/*'
        ],
      'DOCUMENT' => const [
          'application/pdf',
          'application/msword',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ],
      _ => const ['*/*'],
    };

    final result =
        await _kDocumentPickerChannel.invokeMapMethod<String, dynamic>(
      'pickDocument',
      {'mimeTypes': mimeTypes},
    );
    if (result == null) return null;
    final filePath = (result['path'] ?? '').toString().trim();
    if (filePath.isEmpty) return null;
    final bytes = await File(filePath).readAsBytes();
    if (bytes.isEmpty) {
      throw Exception('Unable to read the selected file. Please try again.');
    }
    final pickedName = (result['name'] ?? '').toString().trim();
    return PickedTemplateMedia(
      fileName: pickedName.isNotEmpty
          ? pickedName
          : 'template_${headerType.toLowerCase()}',
      bytes: bytes,
      headerType: headerType,
    );
  }

  Future<void> _pickHeaderMedia(String source) async {
    if (_saving || _pickingMedia) return;
    setState(() {
      _pickingMedia = true;
      _error = null;
    });
    try {
      final picked = await _pickMediaFromDevice(_headerType, source);
      if (picked == null) return;
      final maxBytes = maxTemplateHeaderBytes(_headerType);
      if (picked.bytes.length > maxBytes) {
        final maxMb = (maxBytes / (1024 * 1024)).round();
        final msg =
            'File is too large (${formatMediaFileSize(picked.bytes.length)}). Max allowed for $_headerType is ${maxMb}MB.';
        if (mounted) {
          setState(() => _error = msg);
          ScaffoldMessenger.of(context)
              .showSnackBar(SnackBar(content: Text(msg)));
        }
        return;
      }
      final dataUrl = buildTemplateHeaderDataUrl(
        bytes: picked.bytes,
        fileName: picked.fileName,
        headerType: _headerType,
      );
      if (!mounted) return;
      setState(() {
        _headerFileName = picked.fileName;
        _headerFileSize = formatMediaFileSize(picked.bytes.length);
        _headerFileDataUrl = dataUrl;
        _headerImageBytes = _headerType == 'IMAGE' ? picked.bytes : null;
        _mediaInputMode = 'upload';
        _error = null;
      });
    } catch (error) {
      final msg = _safeError(error);
      if (mounted) {
        setState(() => _error = msg);
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(msg)));
      }
    } finally {
      if (mounted) setState(() => _pickingMedia = false);
    }
  }

  void _addVariable() {
    final variables = RegExp(r'\{\{(\d+)\}\}')
        .allMatches(_body.text)
        .map((match) => int.tryParse(match.group(1) ?? '') ?? 0)
        .toList();
    final next = variables.isEmpty
        ? 1
        : variables.reduce((value, item) => value > item ? value : item) + 1;
    final insertion = '{{${next.clamp(1, 20)}}}';
    final selection = _body.selection;
    final offset = selection.isValid ? selection.start : _body.text.length;
    _body.text = _body.text.replaceRange(offset, offset, insertion);
    _body.selection =
        TextSelection.collapsed(offset: offset + insertion.length);
    setState(() {});
  }

  Future<void> _addButton() async {
    final button = await showModalBottomSheet<Map<String, String>>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => const _TemplateButtonForm(),
    );
    if (button != null) setState(() => _buttons.add(button));
  }

  Future<void> _save({required bool submit}) async {
    if (!(_formKey.currentState?.validate() ?? false) || _saving) return;

    final isMediaHeader = ['IMAGE', 'VIDEO', 'DOCUMENT'].contains(_headerType);
    final headerSampleValue = isMediaHeader
        ? (_mediaInputMode == 'upload'
            ? _headerFileDataUrl
            : _headerExample.text.trim())
        : '';

    final samples = _sampleValues.text
        .split(RegExp(r'[\n,]'))
        .map((value) => value.trim())
        .where((value) => value.isNotEmpty)
        .toList(growable: false);

    if (submit) {
      if (isMediaHeader && headerSampleValue.isEmpty) {
        final msg =
            'Upload a sample ${_headerType.toLowerCase()} file or enter a direct URL before submitting to Meta.';
        setState(() => _error = msg);
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(msg)));
        return;
      }
      final bodyVarCount = RegExp(r'\{\{(\d+)\}\}')
          .allMatches(_body.text)
          .map((m) => m.group(0))
          .toSet()
          .length;
      if (bodyVarCount > 0 && samples.length < bodyVarCount) {
        final msg =
            'Enter $bodyVarCount variable sample value${bodyVarCount == 1 ? '' : 's'} (one per line) before submitting to Meta.';
        setState(() => _error = msg);
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(msg)));
        return;
      }
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Submit to Meta?'),
          content: const Text(
            'This uploads any attached header media and sends the template for Meta review. Submission does not guarantee approval.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('Submit'),
            ),
          ],
        ),
      );
      if (confirmed != true) return;
    }

    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final headerContentValue = _headerType == 'TEXT'
          ? _headerContent.text.trim()
          : isMediaHeader
              ? (_mediaInputMode == 'upload' && _headerFileName.isNotEmpty
                  ? _headerFileName
                  : _headerType)
              : null;
      final response =
          await ref.read(hrmsRepositoryProvider).saveCrmTemplateDraft({
        'name': _name.text.trim().toLowerCase().replaceAll(' ', '_'),
        'category': _category,
        'language': _language,
        'headerType': _headerType,
        'headerContent': headerContentValue,
        'headerExample':
            headerSampleValue.isEmpty ? <String>[] : [headerSampleValue],
        'bodyText': _body.text.trim(),
        'bodyExampleValues': samples,
        'footerText': _footer.text.trim(),
        'buttons': _buttons,
        'status': 'DRAFT',
      });
      if (submit) {
        final data = response['data'];
        final template =
            data is Map ? Map<String, dynamic>.from(data) : response;
        final id = _text(template, ['id']);
        if (id.isEmpty) {
          throw Exception('Template was saved but its server ID is missing.');
        }
        await ref.read(hrmsRepositoryProvider).submitCrmTemplate(id);
      }
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(submit
              ? 'Template submitted. Meta review status will update after processing.'
              : 'Template draft saved.'),
        ),
      );
      Navigator.pop(context, true);
    } catch (error) {
      if (mounted) setState(() => _error = _safeError(error));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Widget _buildMediaUploader(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final hintText = switch (_headerType) {
      'IMAGE' => 'PNG, JPG, JPEG or WEBP · Max 5 MB',
      'VIDEO' => 'MP4 or 3GP · Max 16 MB',
      'DOCUMENT' => 'PDF, DOC or DOCX · Max 25 MB',
      _ => '',
    };
    final mediaIcon = switch (_headerType) {
      'IMAGE' => Icons.image_outlined,
      'VIDEO' => Icons.videocam_outlined,
      _ => Icons.description_outlined,
    };

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerLowest,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: scheme.outlineVariant),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  'Header ${_headerType[0]}${_headerType.substring(1).toLowerCase()}',
                  style: Theme.of(context)
                      .textTheme
                      .titleSmall
                      ?.copyWith(fontWeight: FontWeight.w800),
                ),
              ),
              SegmentedButton<String>(
                showSelectedIcon: false,
                style: const ButtonStyle(
                  visualDensity: VisualDensity.compact,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                segments: const [
                  ButtonSegment(value: 'upload', label: Text('Upload')),
                  ButtonSegment(value: 'url', label: Text('URL')),
                ],
                selected: {_mediaInputMode},
                onSelectionChanged: _saving
                    ? null
                    : (selection) => setState(() {
                          _mediaInputMode = selection.first;
                          _error = null;
                        }),
              ),
            ],
          ),
          const SizedBox(height: 12),
          if (_mediaInputMode == 'url') ...[
            TextFormField(
              controller: _headerExample,
              enabled: !_saving,
              onChanged: (_) => setState(() {}),
              keyboardType: TextInputType.url,
              decoration: InputDecoration(
                labelText: '$_headerType public URL / Meta handle',
                hintText: _headerType == 'IMAGE'
                    ? 'https://hrms.businz.com/banner.png'
                    : _headerType == 'VIDEO'
                        ? 'https://example.com/promo.mp4'
                        : 'https://hrms.businz.com/catalogue.pdf',
                helperText: 'Required by Meta when submitting for review',
              ),
            ),
          ] else if (_headerFileDataUrl.isEmpty) ...[
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 16),
              decoration: BoxDecoration(
                color: const Color(0xFFECFEFF),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(
                  color: const Color(0xFF0E7490).withValues(alpha: 0.35),
                ),
              ),
              child: Column(
                children: [
                  Icon(mediaIcon, size: 30, color: const Color(0xFF0E7490)),
                  const SizedBox(height: 8),
                  Text(
                    _pickingMedia
                        ? 'Loading ${_headerType.toLowerCase()}…'
                        : 'Upload $_headerType file from device',
                    style: const TextStyle(
                      fontWeight: FontWeight.w700,
                      color: Color(0xFF0F172A),
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    hintText,
                    style: Theme.of(context).textTheme.bodySmall,
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 12),
                  if (_pickingMedia)
                    const SizedBox.square(
                      dimension: 22,
                      child: CircularProgressIndicator(strokeWidth: 2.2),
                    )
                  else
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      alignment: WrapAlignment.center,
                      children: [
                        if (_headerType == 'IMAGE') ...[
                          FilledButton.icon(
                            onPressed: _saving
                                ? null
                                : () => _pickHeaderMedia('gallery'),
                            icon: const Icon(Icons.photo_library_outlined,
                                size: 17),
                            label: const Text('Gallery'),
                          ),
                          OutlinedButton.icon(
                            onPressed: _saving
                                ? null
                                : () => _pickHeaderMedia('camera'),
                            icon:
                                const Icon(Icons.camera_alt_outlined, size: 17),
                            label: const Text('Camera'),
                          ),
                          OutlinedButton.icon(
                            onPressed:
                                _saving ? null : () => _pickHeaderMedia('file'),
                            icon:
                                const Icon(Icons.folder_open_rounded, size: 17),
                            label: const Text('Files'),
                          ),
                        ] else if (_headerType == 'VIDEO') ...[
                          FilledButton.icon(
                            onPressed: _saving
                                ? null
                                : () => _pickHeaderMedia('gallery'),
                            icon: const Icon(Icons.video_library_outlined,
                                size: 17),
                            label: const Text('Gallery Video'),
                          ),
                          OutlinedButton.icon(
                            onPressed:
                                _saving ? null : () => _pickHeaderMedia('file'),
                            icon:
                                const Icon(Icons.folder_open_rounded, size: 17),
                            label: const Text('Browse Video'),
                          ),
                        ] else ...[
                          FilledButton.icon(
                            onPressed:
                                _saving ? null : () => _pickHeaderMedia('file'),
                            icon:
                                const Icon(Icons.upload_file_rounded, size: 18),
                            label: const Text('Upload PDF / Document'),
                          ),
                        ],
                      ],
                    ),
                ],
              ),
            ),
          ] else ...[
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: const Color(0xFFF0FDF4),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(
                  color: const Color(0xFF16A34A).withValues(alpha: 0.35),
                ),
              ),
              child: Row(
                children: [
                  if (_headerType == 'IMAGE' && _headerImageBytes != null)
                    ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: Image.memory(
                        _headerImageBytes!,
                        width: 54,
                        height: 54,
                        fit: BoxFit.cover,
                        errorBuilder: (_, __, ___) => Container(
                          width: 54,
                          height: 54,
                          color: const Color(0xFFDCFCE7),
                          child:
                              Icon(mediaIcon, color: const Color(0xFF166534)),
                        ),
                      ),
                    )
                  else
                    Container(
                      width: 48,
                      height: 48,
                      decoration: BoxDecoration(
                        color: const Color(0xFFDCFCE7),
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Icon(mediaIcon, color: const Color(0xFF166534)),
                    ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          _headerFileName.isNotEmpty
                              ? _headerFileName
                              : 'Uploaded $_headerType',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                        const SizedBox(height: 3),
                        Row(
                          children: [
                            const Icon(Icons.check_circle_rounded,
                                size: 14, color: Color(0xFF16A34A)),
                            const SizedBox(width: 4),
                            Text(
                              '$_headerFileSize · Ready',
                              style: const TextStyle(
                                fontSize: 12,
                                color: Color(0xFF166534),
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                  TextButton(
                    onPressed: _saving
                        ? null
                        : () => _pickHeaderMedia(
                            _headerType == 'DOCUMENT' ? 'file' : 'gallery'),
                    child: const Text('Change'),
                  ),
                  IconButton(
                    tooltip: 'Remove file',
                    onPressed: _saving
                        ? null
                        : () => setState(_clearUploadedHeaderFile),
                    icon:
                        Icon(Icons.delete_outline_rounded, color: scheme.error),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final isMediaHeader = ['IMAGE', 'VIDEO', 'DOCUMENT'].contains(_headerType);
    return Scaffold(
      appBar: AppBar(title: const Text('Create template')),
      body: SafeArea(
        top: false,
        child: Form(
          key: _formKey,
          child: ListView(
            padding: const EdgeInsets.fromLTRB(18, 10, 18, 36),
            children: [
              TextFormField(
                controller: _name,
                enabled: !_saving,
                autocorrect: false,
                decoration: const InputDecoration(
                  labelText: 'Template name',
                  helperText: 'Lowercase letters, numbers and underscores',
                ),
                validator: (value) {
                  final clean =
                      (value ?? '').trim().toLowerCase().replaceAll(' ', '_');
                  if (clean.isEmpty) return 'Enter a template name.';
                  return RegExp(r'^[a-z0-9_]+$').hasMatch(clean)
                      ? null
                      : 'Use lowercase letters, numbers and underscores only.';
                },
              ),
              const SizedBox(height: 14),
              Row(
                children: [
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      initialValue: _category,
                      decoration: const InputDecoration(labelText: 'Category'),
                      items: ['MARKETING', 'UTILITY', 'AUTHENTICATION']
                          .map((value) => DropdownMenuItem(
                                value: value,
                                child: Text(value),
                              ))
                          .toList(),
                      onChanged: _saving
                          ? null
                          : (value) => setState(() => _category = value!),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      initialValue: _language,
                      decoration: const InputDecoration(labelText: 'Language'),
                      items: const [
                        DropdownMenuItem(value: 'en', child: Text('English')),
                        DropdownMenuItem(
                            value: 'en_US', child: Text('English US')),
                        DropdownMenuItem(value: 'ta', child: Text('Tamil')),
                        DropdownMenuItem(value: 'hi', child: Text('Hindi')),
                      ],
                      onChanged: _saving
                          ? null
                          : (value) => setState(() => _language = value!),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 14),
              DropdownButtonFormField<String>(
                initialValue: _headerType,
                decoration: const InputDecoration(labelText: 'Header type'),
                items: ['NONE', 'TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT']
                    .map((value) => DropdownMenuItem(
                          value: value,
                          child: Text(value),
                        ))
                    .toList(),
                onChanged: _saving
                    ? null
                    : (value) {
                        if (value == null || value == _headerType) return;
                        setState(() {
                          _headerType = value;
                          _clearUploadedHeaderFile();
                          _headerExample.clear();
                          _mediaInputMode = 'upload';
                          _error = null;
                        });
                      },
              ),
              if (_headerType == 'TEXT') ...[
                const SizedBox(height: 14),
                TextFormField(
                  controller: _headerContent,
                  enabled: !_saving,
                  onChanged: (_) => setState(() {}),
                  decoration: const InputDecoration(labelText: 'Header text'),
                  validator: (value) => _headerType == 'TEXT' &&
                          (value == null || value.trim().isEmpty)
                      ? 'Enter header text.'
                      : null,
                ),
              ],
              if (isMediaHeader) ...[
                const SizedBox(height: 14),
                _buildMediaUploader(context),
              ],
              const SizedBox(height: 14),
              TextFormField(
                controller: _body,
                enabled: !_saving,
                minLines: 5,
                maxLines: 10,
                onChanged: (_) => setState(() {}),
                decoration: InputDecoration(
                  labelText: 'Message body',
                  alignLabelWithHint: true,
                  suffixIcon: IconButton(
                    onPressed: _saving ? null : _addVariable,
                    tooltip: 'Add variable',
                    icon: const Icon(Icons.data_object_rounded),
                  ),
                ),
                validator: (value) => value == null || value.trim().isEmpty
                    ? 'Enter the message body.'
                    : null,
              ),
              const SizedBox(height: 14),
              TextFormField(
                controller: _sampleValues,
                enabled: !_saving,
                minLines: 2,
                maxLines: 4,
                decoration: const InputDecoration(
                  labelText: 'Variable sample values',
                  helperText: 'One value per line, in {{1}}, {{2}} order',
                ),
              ),
              const SizedBox(height: 14),
              TextFormField(
                controller: _footer,
                enabled: !_saving,
                maxLength: 60,
                onChanged: (_) => setState(() {}),
                decoration:
                    const InputDecoration(labelText: 'Footer (optional)'),
              ),
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(
                    child: Text('Interactive buttons',
                        style: Theme.of(context).textTheme.titleMedium),
                  ),
                  TextButton.icon(
                    onPressed:
                        _saving || _buttons.length >= 3 ? null : _addButton,
                    icon: const Icon(Icons.add_rounded),
                    label: const Text('Add'),
                  ),
                ],
              ),
              for (var index = 0; index < _buttons.length; index++)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.smart_button_outlined),
                  title: Text(_buttons[index]['text'] ?? 'Button'),
                  subtitle: Text([
                    _buttons[index]['type'],
                    _buttons[index]['url'],
                    _buttons[index]['phoneNumber'],
                  ].whereType<String>().where((v) => v.isNotEmpty).join(' • ')),
                  trailing: IconButton(
                    onPressed: _saving
                        ? null
                        : () => setState(() => _buttons.removeAt(index)),
                    icon: const Icon(Icons.delete_outline_rounded),
                  ),
                ),
              const SizedBox(height: 12),
              _TemplatePreview(
                headerType: _headerType,
                headerContent: _headerContent.text,
                headerExample: _mediaInputMode == 'upload'
                    ? _headerFileName
                    : _headerExample.text,
                headerImageBytes:
                    _mediaInputMode == 'upload' ? _headerImageBytes : null,
                body: _body.text,
                footer: _footer.text,
                buttons: _buttons,
              ),
              if (_error != null) ...[
                const SizedBox(height: 12),
                Text(_error!,
                    style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                        fontWeight: FontWeight.w600)),
              ],
              const SizedBox(height: 20),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: _saving ? null : () => _save(submit: false),
                      child: const Text('Save draft'),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: FilledButton(
                      onPressed: _saving ? null : () => _save(submit: true),
                      child: Text(_saving ? 'Submitting…' : 'Submit to Meta'),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TemplateButtonForm extends StatefulWidget {
  const _TemplateButtonForm();

  @override
  State<_TemplateButtonForm> createState() => _TemplateButtonFormState();
}

class _TemplateButtonFormState extends State<_TemplateButtonForm> {
  final _formKey = GlobalKey<FormState>();
  final _textController = TextEditingController();
  final _valueController = TextEditingController();
  String _type = 'QUICK_REPLY';

  @override
  void dispose() {
    _textController.dispose();
    _valueController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.fromLTRB(
            20, 8, 20, MediaQuery.viewInsetsOf(context).bottom + 24),
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Add interactive button',
                  style: Theme.of(context)
                      .textTheme
                      .titleLarge
                      ?.copyWith(fontWeight: FontWeight.w800)),
              const SizedBox(height: 16),
              DropdownButtonFormField<String>(
                initialValue: _type,
                decoration: const InputDecoration(labelText: 'Button type'),
                items: const [
                  DropdownMenuItem(
                      value: 'QUICK_REPLY', child: Text('Quick Reply')),
                  DropdownMenuItem(value: 'URL', child: Text('Website URL')),
                  DropdownMenuItem(
                      value: 'PHONE_NUMBER', child: Text('Call Phone')),
                ],
                onChanged: (value) => setState(() => _type = value!),
              ),
              const SizedBox(height: 14),
              TextFormField(
                controller: _textController,
                decoration: const InputDecoration(labelText: 'Button text'),
                validator: (value) => value == null || value.trim().isEmpty
                    ? 'Enter button text.'
                    : null,
              ),
              if (_type != 'QUICK_REPLY') ...[
                const SizedBox(height: 14),
                TextFormField(
                  controller: _valueController,
                  keyboardType:
                      _type == 'URL' ? TextInputType.url : TextInputType.phone,
                  decoration: InputDecoration(
                    labelText: _type == 'URL' ? 'Website URL' : 'Phone number',
                  ),
                  validator: (value) => value == null || value.trim().isEmpty
                      ? 'Enter ${_type == 'URL' ? 'a URL' : 'a phone number'}.'
                      : null,
                ),
              ],
              const SizedBox(height: 20),
              FilledButton(
                onPressed: () {
                  if (!(_formKey.currentState?.validate() ?? false)) return;
                  Navigator.pop(context, <String, String>{
                    'type': _type,
                    'text': _textController.text.trim(),
                    if (_type == 'URL') 'url': _valueController.text.trim(),
                    if (_type == 'PHONE_NUMBER')
                      'phoneNumber': _valueController.text.trim(),
                  });
                },
                child: const Text('Add button'),
              ),
            ],
          ),
        ),
      );
}

class _TemplatePreview extends StatelessWidget {
  const _TemplatePreview({
    required this.headerType,
    required this.headerContent,
    required this.headerExample,
    required this.body,
    required this.footer,
    required this.buttons,
    this.headerImageBytes,
  });

  final String headerType;
  final String headerContent;
  final String headerExample;
  final Uint8List? headerImageBytes;
  final String body;
  final String footer;
  final List<Map<String, String>> buttons;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final normalizedImage =
        headerType == 'IMAGE' ? normalizeCrmMediaUrl(headerExample) : '';
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: isDark ? _kWaWallpaperDark : _kWaWallpaperLight,
        borderRadius: BorderRadius.circular(16),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const Icon(Icons.chat_rounded, size: 15, color: _kWaAccentGreen),
              const SizedBox(width: 6),
              Text(
                'WhatsApp Live Preview',
                style: Theme.of(context).textTheme.labelMedium?.copyWith(
                      color: isDark ? _kWaUnreadGreen : _kWaHeaderLight,
                      fontWeight: FontWeight.w800,
                    ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: isDark ? _kWaIncomingDark : Colors.white,
              borderRadius: BorderRadius.circular(12),
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: isDark ? 0.25 : 0.08),
                  blurRadius: 5,
                  offset: const Offset(0, 1),
                ),
              ],
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (headerType == 'TEXT' && headerContent.trim().isNotEmpty)
                  Text(
                    headerContent,
                    style: TextStyle(
                      fontWeight: FontWeight.w800,
                      color: isDark
                          ? const Color(0xFFE9EDEF)
                          : const Color(0xFF111B21),
                    ),
                  ),
                if (headerType == 'IMAGE' && headerImageBytes != null)
                  ClipRRect(
                    borderRadius: BorderRadius.circular(9),
                    child: Image.memory(
                      headerImageBytes!,
                      height: 160,
                      fit: BoxFit.cover,
                      errorBuilder: (_, __, ___) => const _MediaUnavailable(
                        label: 'Selected image ready',
                      ),
                    ),
                  )
                else if (headerType == 'IMAGE' && normalizedImage.isNotEmpty)
                  ClipRRect(
                    borderRadius: BorderRadius.circular(9),
                    child: _CrmMediaImage(
                      url: normalizedImage,
                      height: 160,
                      width: double.infinity,
                      fit: BoxFit.cover,
                      unavailableLabel: 'Image unavailable',
                    ),
                  ),
                if (['VIDEO', 'DOCUMENT'].contains(headerType))
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: Icon(
                      headerType == 'VIDEO'
                          ? Icons.play_circle_outline_rounded
                          : Icons.description_outlined,
                      color: _kWaAccentGreen,
                    ),
                    title: Text(
                      headerExample.isEmpty
                          ? '$headerType sample not selected'
                          : headerExample,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                if (body.trim().isNotEmpty) ...[
                  const SizedBox(height: 8),
                  _TemplateBodyRichText(body: body, isDark: isDark),
                ],
                if (footer.trim().isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Text(
                    footer,
                    style: TextStyle(
                      fontSize: 11.5,
                      color: isDark
                          ? const Color(0xFF8696A0)
                          : const Color(0xFF667781),
                    ),
                  ),
                ],
                for (final button in buttons)
                  Container(
                    width: double.infinity,
                    margin: const EdgeInsets.only(top: 7),
                    padding: const EdgeInsets.only(top: 7, bottom: 2),
                    decoration: BoxDecoration(
                      border: Border(
                        top: BorderSide(
                          color: isDark
                              ? Colors.white.withValues(alpha: 0.10)
                              : Colors.black.withValues(alpha: 0.08),
                        ),
                      ),
                    ),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        Icon(
                          _buttonIcon(button['type'] ?? ''),
                          size: 15,
                          color:
                              isDark ? _kWaBlueTick : const Color(0xFF007BFC),
                        ),
                        const SizedBox(width: 6),
                        Flexible(
                          child: Text(
                            button['text'] ?? 'Button',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                              color: isDark
                                  ? _kWaBlueTick
                                  : const Color(0xFF007BFC),
                            ),
                          ),
                        ),
                      ],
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

class WhatsAppCampaignBuilderScreen extends ConsumerStatefulWidget {
  const WhatsAppCampaignBuilderScreen({super.key});

  @override
  ConsumerState<WhatsAppCampaignBuilderScreen> createState() =>
      _WhatsAppCampaignBuilderScreenState();
}

class _WhatsAppCampaignBuilderScreenState
    extends ConsumerState<WhatsAppCampaignBuilderScreen> {
  final _name = TextEditingController();
  final _headerMedia = TextEditingController();
  List<Map<String, dynamic>> _templates = const [];
  List<Map<String, dynamic>> _contacts = const [];
  bool _loading = true;
  Object? _loadError;

  String? _templateName;
  String _templateLanguage = 'en';
  Map<String, dynamic>? _selectedTemplate;
  final Set<String> _contactIds = {};
  final Map<int, String> _variableSources = {};
  final Map<int, TextEditingController> _variableValues = {};
  String _recipientSearch = '';
  String _categoryFilter = 'All';
  int _sentProgress = 0;
  int _totalToSend = 0;
  bool _saving = false;
  String? _error;

  String _defaultCampaignName() =>
      'Broadcast ${DateFormat('dd MMM yyyy').format(DateTime.now())}';

  @override
  void initState() {
    super.initState();
    _name.text = _defaultCampaignName();
    _loadData();
  }

  String _normalizePhoneDigits(String raw) {
    final digits = raw.replaceAll(RegExp(r'\D'), '');
    if (digits.length > 10) return digits.substring(digits.length - 10);
    return digits;
  }

  String _recipientKey(Map<String, dynamic> contact) {
    final id = _text(contact, ['id', 'selectionKey']);
    if (id.isNotEmpty) return id;
    final phone = _normalizePhoneDigits(
      _text(contact, ['phone', 'phoneNormalized', 'phone_normalized']),
    );
    if (phone.isNotEmpty) return 'phone_$phone';
    return _text(contact, ['name', 'employeeId']);
  }

  Future<void> _loadData() async {
    setState(() {
      _loading = true;
      _loadError = null;
    });
    try {
      final repository = ref.read(hrmsRepositoryProvider);
      final results = await Future.wait<List<Map<String, dynamic>>>([
        repository.crmTemplates(),
        repository.crmAllContacts(),
        repository
            .campaignEmployees()
            .catchError((_) => <Map<String, dynamic>>[]),
      ]);
      final approved = results[0]
          .where((item) => _text(item, ['status']).toUpperCase() == 'APPROVED')
          .toList(growable: false);

      // Build unified recipient directory combining CRM Contacts (excluding
      // explicitly Opted Out) AND active HRMS Employees with phone numbers so
      // users can freely select employees or CRM contacts in Campaigns.
      final unified = <Map<String, dynamic>>[];
      final byPhone10 = <String, int>{};
      final seenKeys = <String>{};

      for (final raw in results[1]) {
        final consent =
            _text(raw, ['consentStatus', 'consent_status']).toLowerCase();
        if (consent.contains('opted out') || consent.contains('opted_out')) {
          continue;
        }
        final phone =
            _text(raw, ['phone', 'phoneNormalized', 'phone_normalized']);
        if (phone.isEmpty) continue;
        final id = _text(raw, ['id']);
        final p10 = _normalizePhoneDigits(phone);
        final key = id.isNotEmpty ? id : 'phone_$p10';
        if (!seenKeys.add(key)) continue;

        final cat = _text(raw, ['category'], 'Contacts');
        final isEmpCat = cat.toLowerCase().contains('staff') ||
            cat.toLowerCase().contains('employee');
        final entry = <String, dynamic>{
          ...raw,
          'id': key,
          'crmContactId': id,
          'phone': phone,
          'category': cat,
          'isEmployee': isEmpCat,
          'sourceKind': isEmpCat ? 'employee' : 'contact',
        };
        if (p10.isNotEmpty) byPhone10[p10] = unified.length;
        unified.add(entry);
      }

      for (final emp in results[2]) {
        final profile = emp['profile_data'] is Map
            ? Map<String, dynamic>.from(emp['profile_data'] as Map)
            : const <String, dynamic>{};
        final phone = [
          emp['phone'],
          emp['phone_number'],
          emp['mobile'],
          profile['phone'],
          profile['mobile'],
          profile['contactNumber'],
        ]
            .map((v) => v == null || v is Map ? '' : v.toString().trim())
            .firstWhere((v) => v.isNotEmpty, orElse: () => '');
        final p10 = _normalizePhoneDigits(phone);
        if (p10.length < 7) continue;

        final empCode = _text(emp, ['employeeId', 'employee_id', 'id']);
        final empName = _text(
            emp,
            ['name', 'fullName'],
            '${_text(emp, ['firstName', 'first_name'])} ${_text(emp, [
                  'lastName',
                  'last_name'
                ])}'
                .trim());
        final dept = _text(emp, ['department', 'designation'], 'Employee');

        if (byPhone10.containsKey(p10)) {
          // Existing CRM contact matches this employee -> tag as Employee too
          final idx = byPhone10[p10]!;
          final existing = Map<String, dynamic>.from(unified[idx]);
          existing['isEmployee'] = true;
          if (_text(existing, ['employeeId']).isEmpty && empCode.isNotEmpty) {
            existing['employeeId'] = empCode;
          }
          if (_text(existing, ['companyName', 'company_name']).isEmpty &&
              dept.isNotEmpty) {
            existing['companyName'] = dept;
          }
          unified[idx] = existing;
          continue;
        }

        final empKey =
            empCode.isNotEmpty ? 'emp_${empCode.toLowerCase()}' : 'emp_$p10';
        if (!seenKeys.add(empKey)) continue;
        byPhone10[p10] = unified.length;
        unified.add({
          'id': empKey,
          'crmContactId': '',
          'employeeId': empCode,
          'name': empName.isNotEmpty ? empName : empCode,
          'companyName': dept,
          'phone': phone,
          'phoneNormalized': p10,
          'category': 'Employees',
          'consentStatus': 'Opted In',
          'isEmployee': true,
          'sourceKind': 'employee',
        });
      }

      if (!mounted) return;
      _templates = approved;
      _contacts = unified;
      if (_selectedTemplate == null && approved.isNotEmpty) {
        _applySelectedTemplate(approved.first);
      }
      setState(() => _loading = false);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loadError = error;
        _loading = false;
      });
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _headerMedia.dispose();
    for (final controller in _variableValues.values) {
      controller.dispose();
    }
    super.dispose();
  }

  List<int> _variables(Map<String, dynamic>? template) {
    if (template == null) return const [];
    final body = _text(template, ['bodyText', 'body_text']);
    final values = RegExp(r'\{\{(\d+)\}\}')
        .allMatches(body)
        .map((match) => int.tryParse(match.group(1) ?? '') ?? 0)
        .where((value) => value > 0)
        .toSet()
        .toList()
      ..sort();
    return values;
  }

  void _applySelectedTemplate(Map<String, dynamic> template) {
    for (final controller in _variableValues.values) {
      controller.dispose();
    }
    _variableValues.clear();
    _variableSources.clear();
    final samples = template['bodyExampleValues'] is List
        ? List<dynamic>.from(template['bodyExampleValues'] as List)
        : const <dynamic>[];
    final indexes = _variables(template);
    for (var offset = 0; offset < indexes.length; offset++) {
      final index = indexes[offset];
      _variableSources[index] = offset == 0
          ? 'name'
          : offset == 1
              ? 'company'
              : 'custom';
      _variableValues[index] = TextEditingController(
          text: offset < samples.length ? samples[offset].toString() : '');
    }
    // Always resolve a valid public HTTPS URL (never scontent.whatsapp.net -> HTTP 403)
    _headerMedia.text = resolveSafeTemplateHeaderMedia(template);
    _selectedTemplate = template;
    _templateName = _text(template, ['name']);
    _templateLanguage = _text(template, ['language'], 'en');
    _error = null;
  }

  void _selectTemplate(Map<String, dynamic> template) {
    setState(() => _applySelectedTemplate(template));
  }

  String _resolveVariable(int index, Map<String, dynamic> contact) {
    return switch (_variableSources[index]) {
      'name' => _text(contact, ['name'], 'Valued Customer'),
      'company' =>
        _text(contact, ['companyName', 'company_name'], 'Valued Organization'),
      'phone' =>
        _text(contact, ['phone', 'phoneNormalized', 'phone_normalized']),
      _ => _variableValues[index]?.text.trim() ?? '',
    };
  }

  String _resolveDocumentFilename(
    Map<String, dynamic> template,
    String mediaUrl,
  ) {
    final content = _text(template, ['headerContent', 'header_content']);
    if (content.isNotEmpty &&
        !content.startsWith('http://') &&
        !content.startsWith('https://') &&
        content.toUpperCase() != 'DOCUMENT') {
      return content;
    }
    final uri = Uri.tryParse(mediaUrl);
    if (uri != null && uri.pathSegments.isNotEmpty) {
      final last = uri.pathSegments.last.trim();
      if (last.isNotEmpty) return last;
    }
    return 'Document.pdf';
  }

  Map<String, dynamic> _campaignPayload(String campaignName, String status) => {
        'name': campaignName,
        'templateName': _templateName,
        'templateLanguage': _templateLanguage,
        'templateVariables': {
          for (final index in _variables(_selectedTemplate))
            '$index': {
              'source': _variableSources[index],
              'customValue': _variableValues[index]?.text.trim() ?? '',
            },
        },
        'audienceFilter': {
          'contactIds': _contactIds.toList(growable: false),
          'consentStatus': 'Opted In',
        },
        'status': status,
        'totalRecipients': _contactIds.length,
      };

  void _showValidationError(String message) {
    setState(() => _error = message);
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  Future<void> _dispatch() async {
    if (_saving) return;
    final template = _selectedTemplate;
    if (template == null) {
      _showValidationError('Select an approved template first.');
      return;
    }
    if (_contactIds.isEmpty) {
      _showValidationError('Select at least one opted-in recipient.');
      return;
    }
    final campaignName = _name.text.trim().isNotEmpty
        ? _name.text.trim()
        : _defaultCampaignName();
    if (_name.text.trim().isEmpty) {
      _name.text = campaignName;
    }

    final headerType =
        _text(template, ['headerType', 'header_type'], 'NONE').toUpperCase();
    final resolvedMedia = resolveSafeTemplateHeaderMedia(
      template,
      userOverride: _headerMedia.text.trim(),
    );
    if (['IMAGE', 'VIDEO', 'DOCUMENT'].contains(headerType) &&
        resolvedMedia.isEmpty) {
      _showValidationError(
          'This template requires a public HTTPS header media URL.');
      return;
    }
    if (resolvedMedia != _headerMedia.text.trim() && resolvedMedia.isNotEmpty) {
      _headerMedia.text = resolvedMedia;
    }
    for (final index in _variables(template)) {
      if (_variableSources[index] == 'custom' &&
          (_variableValues[index]?.text.trim().isEmpty ?? true)) {
        _showValidationError('Enter a custom value for variable {{$index}}.');
        return;
      }
    }

    final recipients = _contacts
        .where((contact) => _contactIds.contains(_recipientKey(contact)))
        .toList(growable: false);
    if (recipients.isEmpty) {
      _showValidationError('No valid recipients selected.');
      return;
    }

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Send broadcast campaign?'),
        content: Text(
          'Send "$_templateName" to ${recipients.length} selected recipient${recipients.length == 1 ? '' : 's'} via Meta WhatsApp?',
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel')),
          FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('Confirm send')),
        ],
      ),
    );
    if (confirmed != true) return;

    setState(() {
      _saving = true;
      _sentProgress = 0;
      _totalToSend = recipients.length;
      _error = null;
    });
    var accepted = 0;
    final failures = <String>[];
    String broadcastId = '';
    try {
      try {
        final created = await ref
            .read(hrmsRepositoryProvider)
            .createCrmBroadcast(_campaignPayload(campaignName, 'sending'));
        final createdData = _map(created['data']);
        broadcastId = _text(createdData, ['id'], _text(created, ['id']));
      } catch (_) {
        // Fallback: if an older backend restricts POST /crm/broadcasts,
        // still dispatch every template message directly via /crm/messages/template.
        broadcastId = '';
      }
      final indexes = _variables(template);
      final templateCategory =
          _text(template, ['category'], 'UTILITY').toUpperCase();
      for (var i = 0; i < recipients.length; i++) {
        final contact = recipients[i];
        final crmContactId = _text(contact, ['crmContactId']);
        final contactName = _text(contact, ['name'], 'Contact');
        final phone =
            _text(contact, ['phone', 'phoneNormalized', 'phone_normalized']);
        final consentLower =
            _text(contact, ['consentStatus', 'consent_status']).toLowerCase();
        try {
          // If an existing CRM contact does not yet have Opted In consent and
          // this is a Marketing template, record consent automatically so Meta
          // dispatch succeeds cleanly.
          if (crmContactId.isNotEmpty &&
              templateCategory == 'MARKETING' &&
              !consentLower.contains('opted in') &&
              !consentLower.contains('opted_in')) {
            await ref
                .read(hrmsRepositoryProvider)
                .recordCrmConsent(crmContactId, consentStatus: 'Opted In')
                .catchError((_) => <String, dynamic>{});
          }

          Map<String, dynamic>? headerParameter;
          if (headerType == 'IMAGE' && resolvedMedia.isNotEmpty) {
            headerParameter = {
              'type': 'image',
              'image': {'link': resolvedMedia}
            };
          } else if (headerType == 'VIDEO' && resolvedMedia.isNotEmpty) {
            headerParameter = {
              'type': 'video',
              'video': {'link': resolvedMedia}
            };
          } else if (headerType == 'DOCUMENT' && resolvedMedia.isNotEmpty) {
            headerParameter = {
              'type': 'document',
              'document': {
                'link': resolvedMedia,
                'filename': _resolveDocumentFilename(template, resolvedMedia),
              }
            };
          }
          // For HRMS employees not yet in crm_contacts (crmContactId == ''),
          // omit contactId so backend crmController.ts:379-390 auto-upserts
          // them as an Opted In CRM contact and sends via Meta Cloud API.
          final response =
              await ref.read(hrmsRepositoryProvider).sendCrmTemplate({
            if (crmContactId.isNotEmpty) 'contactId': crmContactId,
            'recipientPhone': phone,
            'recipientName': contactName,
            'templateName': _templateName,
            'language': _templateLanguage,
            'category': templateCategory,
            'bodyParameters': indexes
                .map((index) => _resolveVariable(index, contact))
                .toList(),
            if (headerParameter != null) 'headerParameters': [headerParameter],
            if (resolvedMedia.isNotEmpty) 'headerUrl': resolvedMedia,
            'headerType': headerType,
            if (broadcastId.isNotEmpty) 'broadcastId': broadcastId,
          });
          final msgData = _map(response['data']);
          final msgStatus = _text(msgData, ['status']).toLowerCase();
          final failReason = _text(msgData, [
            'failureReason',
            'failure_reason',
            'errorMessage',
            'error_message'
          ]);
          if (msgStatus == 'failed') {
            failures.add(
              '$contactName: ${formatMetaFailureReason(failReason.isNotEmpty ? failReason : 'Rejected by Meta')}',
            );
          } else {
            accepted++;
          }
        } catch (error) {
          failures.add('$contactName: ${_safeError(error)}');
        }
        if (mounted) {
          setState(() => _sentProgress = i + 1);
        }
      }
      if (broadcastId.isNotEmpty) {
        await ref.read(hrmsRepositoryProvider).updateCrmBroadcastStatus(
              broadcastId,
              accepted == 0 && failures.isNotEmpty ? 'failed' : 'completed',
            );
      }
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(accepted > 0
              ? 'Bulk campaign completed'
              : 'Bulk campaign failed'),
          content: Text(
            '$accepted sent to Meta. ${failures.length} failure${failures.length == 1 ? '' : 's'}. Delivery/read status will update from Meta webhooks.${failures.isEmpty ? '' : '\n\n${failures.take(3).join('\n')}'}',
          ),
          actions: [
            FilledButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Done')),
          ],
        ),
      );
      if (mounted && accepted > 0) Navigator.pop(context, true);
    } catch (error) {
      if (mounted) _showValidationError(_safeError(error));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final templates = _templates;
    final contacts = _contacts;
    final hasEmployees = contacts.any((c) => c['isEmployee'] == true);
    final hasExternalContacts = contacts.any((c) => c['isEmployee'] != true);
    final categories = <String>{
      'All',
      if (hasEmployees) 'Employees',
      if (hasExternalContacts) 'Contacts',
      ...contacts
          .map((c) => _text(c, ['category']))
          .where((c) => c.isNotEmpty && c != 'Employees' && c != 'Contacts'),
    }.toList();
    final rq = _recipientSearch.trim().toLowerCase();
    final visibleContacts = contacts.where((contact) {
      if (_categoryFilter == 'Employees') {
        if (contact['isEmployee'] != true) return false;
      } else if (_categoryFilter == 'Contacts') {
        if (contact['isEmployee'] == true) return false;
      } else if (_categoryFilter != 'All' &&
          _text(contact, ['category']).toLowerCase() !=
              _categoryFilter.toLowerCase()) {
        return false;
      }
      if (rq.isEmpty) return true;
      return _text(contact, ['name']).toLowerCase().contains(rq) ||
          _text(contact, ['employeeId']).toLowerCase().contains(rq) ||
          _text(contact, ['phone', 'phoneNormalized'])
              .toLowerCase()
              .contains(rq) ||
          _text(contact, ['companyName', 'company_name'])
              .toLowerCase()
              .contains(rq);
    }).toList(growable: false);
    final visibleIds = visibleContacts
        .map(_recipientKey)
        .where((id) => id.isNotEmpty)
        .toList();
    final allVisibleSelected =
        visibleIds.isNotEmpty && visibleIds.every(_contactIds.contains);

    return Scaffold(
      appBar: AppBar(title: const Text('New broadcast campaign')),
      bottomNavigationBar: _loading || _loadError != null
          ? null
          : DecoratedBox(
              decoration: BoxDecoration(
                color: Theme.of(context).colorScheme.surface,
                border: Border(
                  top: BorderSide(
                      color: Theme.of(context).colorScheme.outlineVariant),
                ),
              ),
              child: SafeArea(
                top: false,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (_saving && _totalToSend > 0) ...[
                        LinearProgressIndicator(
                          value: _sentProgress / _totalToSend,
                        ),
                        const SizedBox(height: 6),
                        Text(
                          'Sending $_sentProgress of $_totalToSend messages…',
                          textAlign: TextAlign.center,
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                        const SizedBox(height: 8),
                      ],
                      if (_error != null) ...[
                        Text(
                          _error!,
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            color: Theme.of(context).colorScheme.error,
                            fontSize: 12.5,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        const SizedBox(height: 8),
                      ],
                      FilledButton.icon(
                        onPressed: _saving ? null : _dispatch,
                        icon: const Icon(Icons.send_rounded),
                        label: Text(_saving
                            ? 'Sending ($_sentProgress/$_totalToSend)…'
                            : 'Send Bulk (${_contactIds.length})'),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        'Select employees or CRM contacts. Opted-out contacts are automatically excluded.',
                        textAlign: TextAlign.center,
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ],
                  ),
                ),
              ),
            ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _loadError != null
              ? AppErrorView(error: _loadError!, onRetry: _loadData)
              : SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(18, 12, 18, 28),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      // STEP 1: Select Employees / Recipients & Select All
                      Row(
                        children: [
                          Container(
                            width: 24,
                            height: 24,
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              color: AppTokens.brandPrimary,
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: const Text(
                              '1',
                              style: TextStyle(
                                color: Colors.white,
                                fontSize: 12,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              'Select Employees & Recipients (${_contactIds.length}/${contacts.length})',
                              style: Theme.of(context)
                                  .textTheme
                                  .titleMedium
                                  ?.copyWith(fontWeight: FontWeight.w800),
                            ),
                          ),
                          FilledButton.tonal(
                            onPressed: _saving || visibleIds.isEmpty
                                ? null
                                : () => setState(() {
                                      if (allVisibleSelected) {
                                        _contactIds.removeAll(visibleIds);
                                      } else {
                                        _contactIds.addAll(visibleIds);
                                      }
                                      _error = null;
                                    }),
                            style: FilledButton.styleFrom(
                              minimumSize: const Size(0, 34),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 12,
                                vertical: 6,
                              ),
                            ),
                            child: Text(
                              allVisibleSelected
                                  ? 'Clear Visible'
                                  : 'Select All (${visibleIds.length})',
                              style: const TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      TextField(
                        enabled: !_saving,
                        onChanged: (v) => setState(() => _recipientSearch = v),
                        decoration: const InputDecoration(
                          hintText:
                              'Search employee or contact by name, phone…',
                          prefixIcon: Icon(Icons.search_rounded),
                        ),
                      ),
                      if (categories.length > 1) ...[
                        const SizedBox(height: 8),
                        SingleChildScrollView(
                          scrollDirection: Axis.horizontal,
                          child: Row(
                            children: categories
                                .map((cat) => Padding(
                                      padding: const EdgeInsets.only(right: 6),
                                      child: FilterChip(
                                        selected: _categoryFilter == cat,
                                        label: Text(cat),
                                        onSelected: _saving
                                            ? null
                                            : (_) => setState(
                                                () => _categoryFilter = cat),
                                      ),
                                    ))
                                .toList(),
                          ),
                        ),
                      ],
                      const SizedBox(height: 8),
                      if (visibleContacts.isEmpty)
                        const EmptyState(
                          icon: Icons.people_outline_rounded,
                          title: 'No eligible recipients',
                          message:
                              'No matching employees or contacts with phone numbers were found.',
                        )
                      else
                        Card(
                          child: Column(
                            children: [
                              for (var i = 0;
                                  i < visibleContacts.length;
                                  i++) ...[
                                Builder(
                                  builder: (context) {
                                    final contact = visibleContacts[i];
                                    final keyId = _recipientKey(contact);
                                    final company = _text(contact,
                                        ['companyName', 'company_name']);
                                    final empCode =
                                        _text(contact, ['employeeId']);
                                    final phone = _text(contact, [
                                      'phone',
                                      'phoneNormalized',
                                      'phone_normalized',
                                    ]);
                                    final isSelected =
                                        _contactIds.contains(keyId);
                                    return CheckboxListTile(
                                      key: ValueKey('recipient_$keyId'),
                                      value: isSelected,
                                      controlAffinity:
                                          ListTileControlAffinity.leading,
                                      contentPadding:
                                          const EdgeInsets.symmetric(
                                              horizontal: 10),
                                      title: Text(
                                        _text(contact, ['name'], 'Contact'),
                                        style: const TextStyle(
                                            fontWeight: FontWeight.w700),
                                      ),
                                      subtitle: Text([
                                        if (empCode.isNotEmpty) empCode,
                                        if (company.isNotEmpty) company,
                                        phone,
                                      ].where((s) => s.isNotEmpty).join(' · ')),
                                      onChanged: _saving
                                          ? null
                                          : (selected) => setState(() {
                                                if (selected == true) {
                                                  _contactIds.add(keyId);
                                                } else {
                                                  _contactIds.remove(keyId);
                                                }
                                                _error = null;
                                              }),
                                    );
                                  },
                                ),
                                if (i != visibleContacts.length - 1)
                                  const Divider(
                                      height: 1, indent: 14, endIndent: 14),
                              ],
                            ],
                          ),
                        ),

                      // STEP 2: Select Template & Configure Message
                      const SizedBox(height: 22),
                      Row(
                        children: [
                          Container(
                            width: 24,
                            height: 24,
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              color: AppTokens.brandPrimary,
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: const Text(
                              '2',
                              style: TextStyle(
                                color: Colors.white,
                                fontSize: 12,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Text(
                            'Select Template & Details',
                            style: Theme.of(context)
                                .textTheme
                                .titleMedium
                                ?.copyWith(fontWeight: FontWeight.w800),
                          ),
                        ],
                      ),
                      const SizedBox(height: 12),
                      DropdownButtonFormField<String>(
                        initialValue: _templateName,
                        isExpanded: true,
                        decoration: const InputDecoration(
                            labelText: 'Approved template'),
                        hint: Text(templates.isEmpty
                            ? 'No approved templates available'
                            : 'Select template'),
                        items: templates
                            .map((template) => DropdownMenuItem(
                                  value: _text(template, ['name']),
                                  child: Text(_text(template, ['name'])),
                                ))
                            .toList(),
                        onChanged: _saving
                            ? null
                            : (value) {
                                final template = templates.firstWhere(
                                    (item) => _text(item, ['name']) == value);
                                _selectTemplate(template);
                              },
                      ),
                      const SizedBox(height: 12),
                      TextFormField(
                        controller: _name,
                        enabled: !_saving,
                        decoration:
                            const InputDecoration(labelText: 'Campaign name'),
                      ),
                      if (_selectedTemplate != null) ...[
                        for (final index in _variables(_selectedTemplate)) ...[
                          const SizedBox(height: 12),
                          Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Expanded(
                                child: DropdownButtonFormField<String>(
                                  initialValue: _variableSources[index],
                                  decoration: InputDecoration(
                                      labelText: 'Variable {{$index}} source'),
                                  items: const [
                                    DropdownMenuItem(
                                        value: 'name', child: Text('Name')),
                                    DropdownMenuItem(
                                        value: 'company',
                                        child: Text('Company')),
                                    DropdownMenuItem(
                                        value: 'phone', child: Text('Phone')),
                                    DropdownMenuItem(
                                        value: 'custom', child: Text('Custom')),
                                  ],
                                  onChanged: _saving
                                      ? null
                                      : (value) => setState(() =>
                                          _variableSources[index] = value!),
                                ),
                              ),
                              if (_variableSources[index] == 'custom') ...[
                                const SizedBox(width: 10),
                                Expanded(
                                  child: TextFormField(
                                    controller: _variableValues[index],
                                    enabled: !_saving,
                                    onChanged: (_) => setState(() {}),
                                    decoration: const InputDecoration(
                                        labelText: 'Custom value'),
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ],
                        if (['IMAGE', 'VIDEO', 'DOCUMENT'].contains(_text(
                                _selectedTemplate!,
                                ['headerType', 'header_type'],
                                'NONE')
                            .toUpperCase())) ...[
                          const SizedBox(height: 12),
                          TextFormField(
                            controller: _headerMedia,
                            enabled: !_saving,
                            onChanged: (_) => setState(() {}),
                            keyboardType: TextInputType.url,
                            decoration: const InputDecoration(
                                labelText:
                                    'Required header media URL / handle'),
                          ),
                        ],
                        const SizedBox(height: 16),
                        _TemplatePreview(
                          headerType: _text(_selectedTemplate!,
                                  ['headerType', 'header_type'], 'NONE')
                              .toUpperCase(),
                          headerContent: _text(_selectedTemplate!,
                              ['headerContent', 'header_content']),
                          headerExample: _headerMedia.text,
                          body: _renderTemplateBody(
                            _text(
                                _selectedTemplate!, ['bodyText', 'body_text']),
                            _variables(_selectedTemplate!)
                                .map((index) =>
                                    _variableSources[index] == 'custom'
                                        ? _variableValues[index]?.text ?? ''
                                        : '<${_variableSources[index]}>')
                                .toList(),
                          ),
                          footer: _text(_selectedTemplate!,
                              ['footerText', 'footer_text']),
                          buttons: _maps(_selectedTemplate!['buttons'])
                              .map((button) => button.map((key, value) =>
                                  MapEntry(key, value.toString())))
                              .toList(),
                        ),
                      ],
                    ],
                  ),
                ),
    );
  }
}

class WhatsAppChatScreen extends ConsumerStatefulWidget {
  const WhatsAppChatScreen({super.key, required this.conversation});
  final Map<String, dynamic> conversation;

  @override
  ConsumerState<WhatsAppChatScreen> createState() => _WhatsAppChatScreenState();
}

class _WhatsAppChatScreenState extends ConsumerState<WhatsAppChatScreen> {
  static const int _kMsgPageSize = 100;

  late Map<String, dynamic> _conversation;
  Map<String, Map<String, dynamic>> _templatesByName = const {};
  final _message = TextEditingController();
  List<Map<String, dynamic>> _messages = const [];
  int _msgSeq = 0;
  bool _loadingMessages = true;
  bool _loadingOlder = false;
  bool _hasMoreOlder = false;
  Object? _loadError;
  bool _sending = false;
  bool _updatingStatus = false;

  String get _id => _text(_conversation, ['id']);

  String get _contactId => _text(
        _conversation,
        ['contactId', 'contact_id'],
        _text(_map(_conversation['contact']), ['id']),
      );

  String get _contactName => _text(
        _conversation,
        ['contactName', 'contact_name', 'name'],
        _text(_map(_conversation['contact']), ['name'], 'WhatsApp contact'),
      );

  String get _contactPhone => _text(
        _conversation,
        ['contactPhone', 'contact_phone', 'phone'],
        _text(_map(_conversation['contact']), ['phone', 'phoneNormalized']),
      );

  String get _contactAvatar => _text(
        _conversation,
        ['contactAvatarUrl', 'contact_avatar_url', 'avatarUrl'],
        _text(_map(_conversation['contact']), ['avatarUrl', 'avatar_url']),
      );

  String get _conversationStatus =>
      _text(_conversation, ['status'], 'open').toLowerCase();

  @override
  void initState() {
    super.initState();
    _conversation = Map<String, dynamic>.from(widget.conversation);
    _loadMessages();
    _loadTemplateLookup();
    ref
        .read(hrmsRepositoryProvider)
        .markCrmConversationRead(_id)
        .catchError((_) => <String, dynamic>{});
  }

  Future<void> _loadMessages({bool showSpinner = true}) async {
    final seq = ++_msgSeq;
    if (mounted && showSpinner) {
      setState(() {
        _loadingMessages = true;
        _loadError = null;
      });
    }
    try {
      final rows = await ref
          .read(hrmsRepositoryProvider)
          .crmMessagesPage(_id, limit: _kMsgPageSize, offset: 0);
      if (!mounted || seq != _msgSeq) return;
      setState(() {
        _messages = rows;
        _hasMoreOlder = rows.length >= _kMsgPageSize;
        _loadingMessages = false;
        _loadingOlder = false;
        _loadError = null;
      });
    } catch (err) {
      if (!mounted || seq != _msgSeq) return;
      setState(() {
        _loadingMessages = false;
        _loadError = err;
      });
    }
  }

  Future<void> _loadOlderMessages() async {
    if (_loadingMessages || _loadingOlder || !_hasMoreOlder) return;
    final seq = _msgSeq;
    setState(() => _loadingOlder = true);
    try {
      final older = await ref.read(hrmsRepositoryProvider).crmMessagesPage(
            _id,
            limit: _kMsgPageSize,
            offset: _messages.length,
          );
      if (!mounted || seq != _msgSeq) return;
      final existingIds = <String>{
        for (final row in _messages)
          if (_text(row, ['id']).isNotEmpty) _text(row, ['id']),
      };
      final uniqueOlder = <Map<String, dynamic>>[];
      for (final row in older) {
        final id = _text(row, ['id']);
        if (id.isNotEmpty && !existingIds.add(id)) continue;
        uniqueOlder.add(row);
      }
      setState(() {
        _messages = [...uniqueOlder, ..._messages];
        _hasMoreOlder =
            older.length >= _kMsgPageSize && uniqueOlder.isNotEmpty;
        _loadingOlder = false;
      });
    } catch (_) {
      if (!mounted || seq != _msgSeq) return;
      setState(() => _loadingOlder = false);
    }
  }

  Future<void> _loadTemplateLookup() async {
    try {
      final templates = await ref.read(hrmsRepositoryProvider).crmTemplates();
      if (!mounted) return;
      final map = <String, Map<String, dynamic>>{};
      for (final tmpl in templates) {
        final key = _text(tmpl, ['name', 'templateName']).toLowerCase();
        if (key.isNotEmpty) map[key] = tmpl;
      }
      if (map.isNotEmpty) {
        setState(() => _templatesByName = map);
      }
    } catch (_) {
      // Non-fatal fallback lookup for legacy template messages without media_url.
    }
  }

  @override
  void dispose() {
    _message.dispose();
    super.dispose();
  }

  void _reload() {
    _loadMessages();
  }

  Future<void> _send() async {
    final text = _message.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() => _sending = true);
    try {
      await ref.read(hrmsRepositoryProvider).sendCrmMessage(_id, text);
      _message.clear();
      _reload();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(_safeError(error))));
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _pickEmoji() async {
    final emoji = await showModalBottomSheet<String>(
      context: context,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => const _EmojiPicker(),
    );
    if (emoji == null) return;
    final selection = _message.selection;
    final offset = selection.isValid ? selection.start : _message.text.length;
    _message.text = _message.text.replaceRange(offset, offset, emoji);
    _message.selection = TextSelection.collapsed(offset: offset + emoji.length);
    setState(() {});
  }

  Future<void> _sendApprovedTemplate() async {
    final sent = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _ApprovedTemplateSender(
        contactId: _contactId,
        recipientPhone: _contactPhone,
        recipientName: _contactName,
      ),
    );
    if (sent == true) _reload();
  }

  Future<void> _openProfile() async {
    final updated = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => WhatsAppContactProfileScreen(
          contactId: _contactId,
          initialContact: {
            ..._map(_conversation['contact']),
            if (_contactId.isNotEmpty) 'id': _contactId,
            'name': _contactName,
            if (_contactPhone.isNotEmpty) 'phone': _contactPhone,
            if (_contactAvatar.isNotEmpty) 'avatarUrl': _contactAvatar,
            if (_text(_conversation, ['contactCategory', 'contact_category'])
                .isNotEmpty)
              'category':
                  _text(_conversation, ['contactCategory', 'contact_category']),
            if (_text(_conversation, ['contactConsent', 'contact_consent'])
                .isNotEmpty)
              'consentStatus':
                  _text(_conversation, ['contactConsent', 'contact_consent']),
          },
          conversation: _conversation,
          openedFromChat: true,
          onSendTemplate: _sendApprovedTemplate,
          onConversationUpdated: (nextConv) {
            if (mounted) {
              setState(() => _conversation = {..._conversation, ...nextConv});
            }
          },
          onContactUpdated: (nextContact) {
            if (mounted) {
              setState(() {
                _conversation = {
                  ..._conversation,
                  if (_text(nextContact, ['name']).isNotEmpty)
                    'contactName': _text(nextContact, ['name']),
                  if (_text(nextContact, ['phone']).isNotEmpty)
                    'contactPhone': _text(nextContact, ['phone']),
                  if (_text(nextContact, ['consentStatus']).isNotEmpty)
                    'contactConsent': _text(nextContact, ['consentStatus']),
                  'contact': nextContact,
                };
              });
            }
          },
        ),
      ),
    );
    if (updated == true && mounted) _reload();
  }

  Future<void> _toggleConversationStatus() async {
    if (_updatingStatus || _id.isEmpty) return;
    final nextStatus = _conversationStatus == 'closed' ? 'open' : 'closed';
    setState(() => _updatingStatus = true);
    try {
      await ref
          .read(hrmsRepositoryProvider)
          .updateCrmConversationStatus(_id, nextStatus);
      if (!mounted) return;
      setState(() => _conversation['status'] = nextStatus);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            nextStatus == 'closed'
                ? 'Conversation marked as closed.'
                : 'Conversation reopened.',
          ),
        ),
      );
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(_safeError(error))));
      }
    } finally {
      if (mounted) setState(() => _updatingStatus = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final headerBg = isDark ? _kWaHeaderDark : _kWaHeaderLight;
    final wallpaperBg = isDark ? _kWaWallpaperDark : _kWaWallpaperLight;

    return Scaffold(
      backgroundColor: wallpaperBg,
      appBar: AppBar(
        backgroundColor: headerBg,
        foregroundColor: Colors.white,
        elevation: 1,
        titleSpacing: 0,
        leading: IconButton(
          tooltip: 'Back',
          onPressed: () => Navigator.pop(context),
          icon: const Icon(Icons.arrow_back_rounded, color: Colors.white),
        ),
        title: InkWell(
          key: const Key('wa_chat_profile_header'),
          onTap: _openProfile,
          borderRadius: BorderRadius.circular(10),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 4),
            child: Row(
              children: [
                _WhatsAppAvatar(
                  name: _contactName,
                  avatarUrl: _contactAvatar,
                  radius: 19,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        _contactName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 16,
                          fontWeight: FontWeight.w700,
                          height: 1.15,
                        ),
                      ),
                      const SizedBox(height: 1),
                      Text(
                        _contactPhone.isNotEmpty
                            ? '$_contactPhone · tap for profile'
                            : 'Tap here for contact info',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: Colors.white.withValues(alpha: 0.82),
                          fontSize: 11.5,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
        actions: [
          if (_contactPhone.isNotEmpty)
            IconButton(
              tooltip: 'Call contact',
              onPressed: () => _dialOrCopyPhone(context, _contactPhone),
              icon:
                  const Icon(Icons.call_rounded, color: Colors.white, size: 21),
            ),
          PopupMenuButton<String>(
            icon: const Icon(Icons.more_vert_rounded, color: Colors.white),
            onSelected: (action) {
              switch (action) {
                case 'profile':
                  _openProfile();
                case 'template':
                  _sendApprovedTemplate();
                case 'copy':
                  _copyToClipboard(
                      context, _contactPhone, 'Phone number copied');
                case 'status':
                  _toggleConversationStatus();
                case 'refresh':
                  _reload();
              }
            },
            itemBuilder: (_) => [
              const PopupMenuItem(
                value: 'profile',
                child: Row(
                  children: [
                    Icon(Icons.person_outline_rounded, size: 19),
                    SizedBox(width: 10),
                    Text('View contact profile'),
                  ],
                ),
              ),
              const PopupMenuItem(
                value: 'template',
                child: Row(
                  children: [
                    Icon(Icons.description_outlined, size: 19),
                    SizedBox(width: 10),
                    Text('Send approved template'),
                  ],
                ),
              ),
              if (_contactPhone.isNotEmpty)
                const PopupMenuItem(
                  value: 'copy',
                  child: Row(
                    children: [
                      Icon(Icons.copy_rounded, size: 19),
                      SizedBox(width: 10),
                      Text('Copy phone number'),
                    ],
                  ),
                ),
              PopupMenuItem(
                value: 'status',
                child: Row(
                  children: [
                    Icon(
                      _conversationStatus == 'closed'
                          ? Icons.mark_chat_unread_outlined
                          : Icons.check_circle_outline_rounded,
                      size: 19,
                    ),
                    const SizedBox(width: 10),
                    Text(_conversationStatus == 'closed'
                        ? 'Reopen conversation'
                        : 'Mark as closed'),
                  ],
                ),
              ),
              const PopupMenuItem(
                value: 'refresh',
                child: Row(
                  children: [
                    Icon(Icons.refresh_rounded, size: 19),
                    SizedBox(width: 10),
                    Text('Refresh messages'),
                  ],
                ),
              ),
            ],
          ),
        ],
      ),
      body: Stack(
        children: [
          Positioned.fill(
            child: CustomPaint(
              painter: _WhatsAppWallpaperPainter(isDark: isDark),
            ),
          ),
          SafeArea(
            top: false,
            child: Column(
              children: [
                if (_conversationStatus == 'closed')
                  Container(
                    width: double.infinity,
                    padding:
                        const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
                    color: isDark
                        ? const Color(0xFF182229)
                        : const Color(0xFFFFF8E1),
                    child: Row(
                      children: [
                        Icon(
                          Icons.lock_outline_rounded,
                          size: 15,
                          color: isDark
                              ? const Color(0xFFFBBF24)
                              : const Color(0xFFB45309),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'This conversation is closed.',
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w600,
                              color: isDark
                                  ? const Color(0xFFE9EDEF)
                                  : const Color(0xFF92400E),
                            ),
                          ),
                        ),
                        TextButton(
                          style: TextButton.styleFrom(
                            visualDensity: VisualDensity.compact,
                            padding: const EdgeInsets.symmetric(horizontal: 8),
                          ),
                          onPressed: _toggleConversationStatus,
                          child: const Text('Reopen'),
                        ),
                      ],
                    ),
                  ),
                Expanded(
                  child: Builder(
                    builder: (context) {
                      if (_loadingMessages) {
                        return const Center(
                          child: CircularProgressIndicator(
                            color: _kWaAccentGreen,
                          ),
                        );
                      }
                      if (_loadError != null) {
                        return AppErrorView(
                          error: _loadError!,
                          onRetry: _reload,
                        );
                      }
                      final messages = _messages;
                      if (messages.isEmpty) {
                        return Center(
                          child: Container(
                            margin: const EdgeInsets.symmetric(horizontal: 28),
                            padding: const EdgeInsets.all(20),
                            decoration: BoxDecoration(
                              color: isDark
                                  ? const Color(0xFF182229)
                                  : Colors.white.withValues(alpha: 0.94),
                              borderRadius: BorderRadius.circular(16),
                              boxShadow: [
                                BoxShadow(
                                  color: Colors.black.withValues(alpha: 0.06),
                                  blurRadius: 10,
                                  offset: const Offset(0, 3),
                                ),
                              ],
                            ),
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const Icon(
                                  Icons.chat_bubble_outline_rounded,
                                  size: 36,
                                  color: _kWaAccentGreen,
                                ),
                                const SizedBox(height: 10),
                                const Text(
                                  'No messages yet',
                                  style: TextStyle(
                                    fontSize: 16,
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                                const SizedBox(height: 4),
                                Text(
                                  'Send a message or an approved WhatsApp template to start chatting with $_contactName.',
                                  textAlign: TextAlign.center,
                                  style: Theme.of(context).textTheme.bodySmall,
                                ),
                                const SizedBox(height: 12),
                                FilledButton.tonalIcon(
                                  onPressed: _sendApprovedTemplate,
                                  icon: const Icon(
                                    Icons.description_outlined,
                                    size: 17,
                                  ),
                                  label: const Text('Send Approved Template'),
                                ),
                              ],
                            ),
                          ),
                        );
                      }
                      return RefreshIndicator(
                        color: _kWaAccentGreen,
                        onRefresh: () => _loadMessages(showSpinner: false),
                        child: ListView.builder(
                          reverse: true,
                          padding: const EdgeInsets.fromLTRB(10, 12, 10, 10),
                          itemCount:
                              messages.length + (_hasMoreOlder ? 1 : 0),
                          itemBuilder: (context, reverseIndex) {
                            if (_hasMoreOlder &&
                                reverseIndex == messages.length) {
                              return Padding(
                                padding:
                                    const EdgeInsets.fromLTRB(0, 4, 0, 12),
                                child: Center(
                                  child: FilledButton.tonalIcon(
                                    onPressed: _loadingOlder
                                        ? null
                                        : _loadOlderMessages,
                                    style: FilledButton.styleFrom(
                                      backgroundColor: isDark
                                          ? const Color(0xFF182229)
                                          : Colors.white
                                              .withValues(alpha: 0.94),
                                      foregroundColor: isDark
                                          ? const Color(0xFFE9EDEF)
                                          : _kWaHeaderLight,
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 14,
                                        vertical: 8,
                                      ),
                                    ),
                                    icon: _loadingOlder
                                        ? const SizedBox.square(
                                            dimension: 14,
                                            child: CircularProgressIndicator(
                                              strokeWidth: 2,
                                              color: _kWaAccentGreen,
                                            ),
                                          )
                                        : const Icon(
                                            Icons.history_rounded,
                                            size: 16,
                                          ),
                                    label: Text(
                                      _loadingOlder
                                          ? 'Loading older messages…'
                                          : 'Load older messages',
                                      style: const TextStyle(
                                        fontSize: 12,
                                        fontWeight: FontWeight.w700,
                                      ),
                                    ),
                                  ),
                                ),
                              );
                            }
                            final idx = messages.length - 1 - reverseIndex;
                            final item = messages[idx];
                            final prevItem = idx > 0 ? messages[idx - 1] : null;
                            final curDayKey = _chatDayKey(
                              _text(item, ['createdAt', 'created_at']),
                            );
                            final prevDayKey = prevItem == null
                                ? ''
                                : _chatDayKey(
                                    _text(
                                        prevItem, ['createdAt', 'created_at']),
                                  );
                            final showDateChip =
                                curDayKey.isNotEmpty && curDayKey != prevDayKey;
                            final curSender = _text(
                              item,
                              ['senderType', 'sender_type'],
                              'customer',
                            );
                            final prevSender = prevItem == null
                                ? ''
                                : _text(
                                    prevItem,
                                    ['senderType', 'sender_type'],
                                    'customer',
                                  );
                            final isFirstInGroup =
                                showDateChip || curSender != prevSender;

                            final bubble = _MessageBubble(
                              message: item,
                              isFirstInGroup: isFirstInGroup,
                              templatesByName: _templatesByName,
                              onSendTemplate: _sendApprovedTemplate,
                            );

                            if (!showDateChip) return bubble;
                            return Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                _ChatDateSeparator(
                                  label: _formatChatDayLabel(
                                    _text(item, ['createdAt', 'created_at']),
                                  ),
                                ),
                                bubble,
                              ],
                            );
                          },
                        ),
                      );
                    },
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(8, 4, 8, 8),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Expanded(
                        child: Container(
                          decoration: BoxDecoration(
                            color:
                                isDark ? const Color(0xFF202C33) : Colors.white,
                            borderRadius: BorderRadius.circular(26),
                            boxShadow: [
                              BoxShadow(
                                color: Colors.black.withValues(alpha: 0.08),
                                blurRadius: 4,
                                offset: const Offset(0, 1),
                              ),
                            ],
                          ),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.end,
                            children: [
                              IconButton(
                                onPressed: _sending ? null : _pickEmoji,
                                tooltip: 'Add emoji',
                                icon: Icon(
                                  Icons.mood_rounded,
                                  color: isDark
                                      ? const Color(0xFF8696A0)
                                      : const Color(0xFF54656F),
                                ),
                              ),
                              Expanded(
                                child: TextField(
                                  controller: _message,
                                  enabled: !_sending,
                                  textCapitalization:
                                      TextCapitalization.sentences,
                                  minLines: 1,
                                  maxLines: 5,
                                  onSubmitted: (_) => _send(),
                                  style: TextStyle(
                                    fontSize: 15,
                                    color: isDark
                                        ? const Color(0xFFE9EDEF)
                                        : const Color(0xFF111B21),
                                  ),
                                  decoration: InputDecoration(
                                    hintText: 'Message',
                                    hintStyle: TextStyle(
                                      color: isDark
                                          ? const Color(0xFF8696A0)
                                          : const Color(0xFF667781),
                                    ),
                                    border: InputBorder.none,
                                    enabledBorder: InputBorder.none,
                                    focusedBorder: InputBorder.none,
                                    filled: false,
                                    contentPadding: const EdgeInsets.symmetric(
                                      vertical: 12,
                                    ),
                                  ),
                                ),
                              ),
                              IconButton(
                                onPressed:
                                    _sending ? null : _sendApprovedTemplate,
                                tooltip: 'Send approved template',
                                icon: Icon(
                                  Icons.description_outlined,
                                  color: isDark
                                      ? const Color(0xFF8696A0)
                                      : const Color(0xFF54656F),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      SizedBox(
                        width: 48,
                        height: 48,
                        child: Material(
                          color: _kWaAccentGreen,
                          shape: const CircleBorder(),
                          elevation: 2,
                          child: InkWell(
                            customBorder: const CircleBorder(),
                            onTap: _sending ? null : _send,
                            child: Center(
                              child: _sending
                                  ? const SizedBox.square(
                                      dimension: 20,
                                      child: CircularProgressIndicator(
                                        strokeWidth: 2.2,
                                        color: Colors.white,
                                      ),
                                    )
                                  : const Icon(
                                      Icons.send_rounded,
                                      color: Colors.white,
                                      size: 21,
                                    ),
                            ),
                          ),
                        ),
                      ),
                    ],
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

class WhatsAppContactProfileScreen extends ConsumerStatefulWidget {
  const WhatsAppContactProfileScreen({
    super.key,
    required this.contactId,
    required this.initialContact,
    this.conversation,
    this.openedFromChat = false,
    this.onOpenChat,
    this.onSendTemplate,
    this.onConversationUpdated,
    this.onContactUpdated,
  });

  final String contactId;
  final Map<String, dynamic> initialContact;
  final Map<String, dynamic>? conversation;
  final bool openedFromChat;
  final Future<void> Function()? onOpenChat;
  final Future<void> Function()? onSendTemplate;
  final ValueChanged<Map<String, dynamic>>? onConversationUpdated;
  final ValueChanged<Map<String, dynamic>>? onContactUpdated;

  @override
  ConsumerState<WhatsAppContactProfileScreen> createState() =>
      _WhatsAppContactProfileScreenState();
}

class _WhatsAppContactProfileScreenState
    extends ConsumerState<WhatsAppContactProfileScreen> {
  late Map<String, dynamic> _contact;
  Map<String, dynamic>? _conversation;
  bool _loadingDetails = false;
  bool _savingConsent = false;
  bool _savingStatus = false;
  bool _dirty = false;

  @override
  void initState() {
    super.initState();
    _contact = Map<String, dynamic>.from(widget.initialContact);
    _conversation = widget.conversation != null
        ? Map<String, dynamic>.from(widget.conversation!)
        : null;
    _fetchFullProfile();
  }

  String get _lookupKey {
    final id = widget.contactId.trim().isNotEmpty
        ? widget.contactId.trim()
        : _text(_contact, ['id']);
    if (id.isNotEmpty) return id;
    return _text(_contact, ['phoneNormalized', 'phone_normalized', 'phone']);
  }

  Future<void> _fetchFullProfile() async {
    final key = _lookupKey;
    if (key.isEmpty) return;
    setState(() => _loadingDetails = true);
    try {
      final fetched =
          await ref.read(hrmsRepositoryProvider).crmContactDetail(key);
      if (!mounted) return;
      if (fetched.isNotEmpty) {
        setState(() {
          _contact = {..._contact, ...fetched};
        });
      }
    } catch (_) {
      // Keep rendering immediately with initialContact data if offline/partial.
    } finally {
      if (mounted) setState(() => _loadingDetails = false);
    }
  }

  Future<void> _toggleConsent() async {
    final cid = _text(_contact, ['id'], widget.contactId);
    if (cid.isEmpty || _savingConsent) return;
    final current =
        _text(_contact, ['consentStatus', 'consent_status'], 'Unknown');
    final next =
        current.toLowerCase() == 'opted in' ? 'Not Opted In' : 'Opted In';
    setState(() => _savingConsent = true);
    try {
      await ref.read(hrmsRepositoryProvider).recordCrmConsent(
            cid,
            consentStatus: next,
            source: 'Mobile Contact Profile',
          );
      if (!mounted) return;
      setState(() {
        _contact['consentStatus'] = next;
        _dirty = true;
      });
      widget.onContactUpdated?.call(_contact);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Consent updated to $next.')),
      );
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(_safeError(error))));
      }
    } finally {
      if (mounted) setState(() => _savingConsent = false);
    }
  }

  Future<void> _toggleConversationStatus() async {
    final convId = _text(_conversation ?? const {}, ['id']);
    if (convId.isEmpty || _savingStatus) return;
    final cur =
        _text(_conversation ?? const {}, ['status'], 'open').toLowerCase();
    final next = cur == 'closed' ? 'open' : 'closed';
    setState(() => _savingStatus = true);
    try {
      await ref
          .read(hrmsRepositoryProvider)
          .updateCrmConversationStatus(convId, next);
      if (!mounted) return;
      setState(() {
        _conversation!['status'] = next;
        _dirty = true;
      });
      widget.onConversationUpdated?.call(_conversation!);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(next == 'closed'
              ? 'Conversation marked closed.'
              : 'Conversation reopened.'),
        ),
      );
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(_safeError(error))));
      }
    } finally {
      if (mounted) setState(() => _savingStatus = false);
    }
  }

  Future<void> _editContactDetails() async {
    final nameCtrl = TextEditingController(text: _text(_contact, ['name']));
    final companyCtrl = TextEditingController(
        text: _text(_contact, ['companyName', 'company_name']));
    final designationCtrl =
        TextEditingController(text: _text(_contact, ['designation']));
    final emailCtrl = TextEditingController(text: _text(_contact, ['email']));
    final notesCtrl = TextEditingController(text: _text(_contact, ['notes']));
    var saving = false;

    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            6,
            20,
            MediaQuery.viewInsetsOf(ctx).bottom + 24,
          ),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Edit Contact Profile',
                  style: Theme.of(ctx)
                      .textTheme
                      .titleLarge
                      ?.copyWith(fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 14),
                TextField(
                  controller: nameCtrl,
                  enabled: !saving,
                  textCapitalization: TextCapitalization.words,
                  decoration: const InputDecoration(labelText: 'Full Name'),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: companyCtrl,
                  enabled: !saving,
                  textCapitalization: TextCapitalization.words,
                  decoration: const InputDecoration(labelText: 'Company'),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: designationCtrl,
                  enabled: !saving,
                  textCapitalization: TextCapitalization.words,
                  decoration: const InputDecoration(labelText: 'Designation'),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: emailCtrl,
                  enabled: !saving,
                  keyboardType: TextInputType.emailAddress,
                  decoration: const InputDecoration(labelText: 'Email'),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: notesCtrl,
                  enabled: !saving,
                  minLines: 2,
                  maxLines: 5,
                  textCapitalization: TextCapitalization.sentences,
                  decoration: const InputDecoration(
                    labelText: 'CRM Notes',
                    hintText: 'Follow-up details, requirements, preferences…',
                  ),
                ),
                const SizedBox(height: 18),
                FilledButton.icon(
                  style: FilledButton.styleFrom(
                    backgroundColor: _kWaAccentGreen,
                    foregroundColor: Colors.white,
                  ),
                  onPressed: saving
                      ? null
                      : () async {
                          final phone = _text(_contact,
                              ['phone', 'phoneNormalized', 'phone_normalized']);
                          if (nameCtrl.text.trim().isEmpty || phone.isEmpty) {
                            ScaffoldMessenger.of(ctx).showSnackBar(
                              const SnackBar(
                                content: Text(
                                    'Contact name and phone are required.'),
                              ),
                            );
                            return;
                          }
                          setSheetState(() => saving = true);
                          try {
                            final updated = await ref
                                .read(hrmsRepositoryProvider)
                                .upsertCrmContact({
                              if (_text(_contact, ['id']).isNotEmpty)
                                'id': _text(_contact, ['id']),
                              'phone': phone,
                              'name': nameCtrl.text.trim(),
                              'companyName': companyCtrl.text.trim(),
                              'designation': designationCtrl.text.trim(),
                              'email': emailCtrl.text.trim(),
                              'notes': notesCtrl.text.trim(),
                              'category':
                                  _text(_contact, ['category'], 'Customers'),
                            });
                            if (!ctx.mounted) return;
                            if (mounted) {
                              setState(() {
                                _contact = {
                                  ..._contact,
                                  ...updated,
                                  'name': nameCtrl.text.trim(),
                                  'companyName': companyCtrl.text.trim(),
                                  'designation': designationCtrl.text.trim(),
                                  'email': emailCtrl.text.trim(),
                                  'notes': notesCtrl.text.trim(),
                                };
                                _dirty = true;
                              });
                              widget.onContactUpdated?.call(_contact);
                            }
                            Navigator.pop(ctx, true);
                          } catch (error) {
                            if (ctx.mounted) {
                              ScaffoldMessenger.of(ctx).showSnackBar(
                                SnackBar(content: Text(_safeError(error))),
                              );
                            }
                          } finally {
                            if (ctx.mounted) {
                              setSheetState(() => saving = false);
                            }
                          }
                        },
                  icon: const Icon(Icons.save_rounded),
                  label: Text(saving ? 'Saving…' : 'Save Profile'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    nameCtrl.dispose();
    companyCtrl.dispose();
    designationCtrl.dispose();
    emailCtrl.dispose();
    notesCtrl.dispose();

    if (saved == true && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Contact profile saved.')),
      );
    }
  }

  Future<void> _openTemplateModal() async {
    if (widget.onSendTemplate != null) {
      await widget.onSendTemplate!();
      return;
    }
    final cid = _text(_contact, ['id'], widget.contactId);
    final phone =
        _text(_contact, ['phone', 'phoneNormalized', 'phone_normalized']);
    final name = _text(_contact, ['name'], 'WhatsApp contact');
    await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _ApprovedTemplateSender(
        contactId: cid,
        recipientPhone: phone,
        recipientName: name,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final bg = isDark ? const Color(0xFF0B141A) : const Color(0xFFF0F2F5);
    final cardColor = isDark ? const Color(0xFF111B21) : Colors.white;
    final textPrimary =
        isDark ? const Color(0xFFE9EDEF) : const Color(0xFF111B21);
    final textMuted =
        isDark ? const Color(0xFF8696A0) : const Color(0xFF667781);

    final name = _text(_contact, ['name'], 'WhatsApp contact');
    final phone =
        _text(_contact, ['phone', 'phoneNormalized', 'phone_normalized']);
    final email = _text(_contact, ['email']);
    final company = _text(_contact, ['companyName', 'company_name']);
    final designation = _text(_contact, ['designation']);
    final category = _text(_contact, ['category'], 'Customers');
    final source = _text(_contact, ['sourceType', 'source_type']);
    final consent =
        _text(_contact, ['consentStatus', 'consent_status'], 'Unknown');
    final notes = _text(_contact, ['notes']);
    final avatarUrl = _text(_contact, ['avatarUrl', 'avatar_url']);
    final visitingCardUrl =
        _text(_contact, ['visitingCardUrl', 'visiting_card_url']);
    final tags = _maps(_contact['tags']);
    final convStatus = _conversation != null
        ? _text(_conversation!, ['status'], 'open').toLowerCase()
        : '';

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) Navigator.pop(context, _dirty);
      },
      child: Scaffold(
        backgroundColor: bg,
        appBar: AppBar(
          backgroundColor: isDark ? _kWaHeaderDark : _kWaHeaderLight,
          foregroundColor: Colors.white,
          title: const Text(
            'Contact Info',
            style: TextStyle(
              color: Colors.white,
              fontWeight: FontWeight.w700,
              fontSize: 18,
            ),
          ),
          leading: IconButton(
            onPressed: () => Navigator.pop(context, _dirty),
            icon: const Icon(Icons.arrow_back_rounded, color: Colors.white),
          ),
          actions: [
            IconButton(
              tooltip: 'Edit profile',
              onPressed: _editContactDetails,
              icon: const Icon(Icons.edit_outlined, color: Colors.white),
            ),
          ],
        ),
        body: ListView(
          padding: const EdgeInsets.only(bottom: 36),
          children: [
            // Hero Profile Card (WhatsApp Contact Info Header)
            Container(
              color: cardColor,
              padding: const EdgeInsets.fromLTRB(20, 24, 20, 20),
              child: Column(
                children: [
                  GestureDetector(
                    onTap: avatarUrl.startsWith('http')
                        ? () => _openImageViewer(context, name, avatarUrl)
                        : null,
                    child: _WhatsAppAvatar(
                      name: name,
                      avatarUrl: avatarUrl,
                      radius: 48,
                      fontSize: 30,
                    ),
                  ),
                  const SizedBox(height: 14),
                  Text(
                    name,
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 22,
                      fontWeight: FontWeight.w800,
                      color: textPrimary,
                    ),
                  ),
                  if (phone.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    GestureDetector(
                      onTap: () => _copyToClipboard(
                          context, phone, 'Phone number copied'),
                      child: Text(
                        phone,
                        style: TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w500,
                          color: textMuted,
                        ),
                      ),
                    ),
                  ],
                  if (company.isNotEmpty || designation.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(
                      [designation, company]
                          .where((s) => s.isNotEmpty)
                          .join(' · '),
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        fontSize: 13.5,
                        fontWeight: FontWeight.w600,
                        color: _kWaAccentGreen,
                      ),
                    ),
                  ],
                  if (_loadingDetails) ...[
                    const SizedBox(height: 10),
                    const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: _kWaAccentGreen,
                      ),
                    ),
                  ],
                  const SizedBox(height: 18),
                  // WhatsApp-style Quick Action Tiles
                  Row(
                    children: [
                      _ProfileActionButton(
                        icon: Icons.chat_rounded,
                        label: 'Message',
                        onTap: () {
                          if (widget.openedFromChat) {
                            Navigator.pop(context, _dirty);
                          } else if (widget.onOpenChat != null) {
                            Navigator.pop(context, _dirty);
                            widget.onOpenChat!();
                          }
                        },
                      ),
                      const SizedBox(width: 8),
                      _ProfileActionButton(
                        icon: Icons.call_rounded,
                        label: 'Call',
                        onTap: phone.isEmpty
                            ? null
                            : () => _dialOrCopyPhone(context, phone),
                      ),
                      const SizedBox(width: 8),
                      _ProfileActionButton(
                        icon: Icons.description_outlined,
                        label: 'Template',
                        onTap: _openTemplateModal,
                      ),
                      const SizedBox(width: 8),
                      _ProfileActionButton(
                        icon: Icons.copy_rounded,
                        label: 'Copy',
                        onTap: phone.isEmpty
                            ? null
                            : () => _copyToClipboard(
                                context, phone, 'Phone number copied'),
                      ),
                    ],
                  ),
                ],
              ),
            ),

            const SizedBox(height: 10),

            // Contact Details Card
            Material(
              color: cardColor,
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Padding(
                      padding: EdgeInsets.fromLTRB(16, 8, 16, 6),
                      child: Text(
                        'CRM DETAILS',
                        style: TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.w800,
                          letterSpacing: 0.6,
                          color: _kWaAccentGreen,
                        ),
                      ),
                    ),
                    if (phone.isNotEmpty)
                      ListTile(
                        dense: true,
                        leading: Icon(Icons.phone_outlined, color: textMuted),
                        title: Text(phone,
                            style: TextStyle(
                                fontWeight: FontWeight.w600,
                                color: textPrimary)),
                        subtitle: Text('Mobile / WhatsApp',
                            style: TextStyle(color: textMuted, fontSize: 12)),
                        trailing: IconButton(
                          tooltip: 'Copy phone',
                          onPressed: () => _copyToClipboard(
                              context, phone, 'Phone number copied'),
                          icon: Icon(Icons.copy_rounded,
                              size: 18, color: textMuted),
                        ),
                      ),
                    if (email.isNotEmpty)
                      ListTile(
                        dense: true,
                        leading: Icon(Icons.email_outlined, color: textMuted),
                        title: Text(email,
                            style: TextStyle(
                                fontWeight: FontWeight.w600,
                                color: textPrimary)),
                        subtitle: Text('Email',
                            style: TextStyle(color: textMuted, fontSize: 12)),
                        onTap: () =>
                            _copyToClipboard(context, email, 'Email copied'),
                      ),
                    if (company.isNotEmpty)
                      ListTile(
                        dense: true,
                        leading:
                            Icon(Icons.business_outlined, color: textMuted),
                        title: Text(company,
                            style: TextStyle(
                                fontWeight: FontWeight.w600,
                                color: textPrimary)),
                        subtitle: Text(
                          designation.isNotEmpty ? designation : 'Company',
                          style: TextStyle(color: textMuted, fontSize: 12),
                        ),
                      ),
                    ListTile(
                      dense: true,
                      leading: Icon(Icons.category_outlined, color: textMuted),
                      title: Text(category,
                          style: TextStyle(
                              fontWeight: FontWeight.w600, color: textPrimary)),
                      subtitle: Text(
                        source.isNotEmpty
                            ? 'Category · ${source.replaceAll('_', ' ')}'
                            : 'Category',
                        style: TextStyle(color: textMuted, fontSize: 12),
                      ),
                    ),
                    ListTile(
                      dense: true,
                      leading:
                          Icon(Icons.verified_user_outlined, color: textMuted),
                      title: Wrap(
                        spacing: 8,
                        runSpacing: 4,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          Text('WhatsApp Consent',
                              style: TextStyle(
                                  fontWeight: FontWeight.w600,
                                  color: textPrimary)),
                          StatusPill(consent, compact: true),
                        ],
                      ),
                      subtitle: Text(
                        'Tap toggle to update broadcast opt-in status',
                        style: TextStyle(color: textMuted, fontSize: 12),
                      ),
                      trailing: _savingConsent
                          ? const SizedBox.square(
                              dimension: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : TextButton(
                              onPressed: _toggleConsent,
                              child: Text(
                                consent.toLowerCase() == 'opted in'
                                    ? 'Opt Out'
                                    : 'Opt In',
                                style: const TextStyle(
                                  fontWeight: FontWeight.w700,
                                  color: _kWaAccentGreen,
                                ),
                              ),
                            ),
                    ),
                    if (convStatus.isNotEmpty)
                      ListTile(
                        dense: true,
                        leading: Icon(
                          convStatus == 'closed'
                              ? Icons.lock_outline_rounded
                              : Icons.forum_outlined,
                          color: textMuted,
                        ),
                        title: Text(
                          'Chat Status: ${convStatus[0].toUpperCase()}${convStatus.substring(1)}',
                          style: TextStyle(
                              fontWeight: FontWeight.w600, color: textPrimary),
                        ),
                        trailing: _savingStatus
                            ? const SizedBox.square(
                                dimension: 18,
                                child:
                                    CircularProgressIndicator(strokeWidth: 2),
                              )
                            : TextButton(
                                onPressed: _toggleConversationStatus,
                                child: Text(
                                  convStatus == 'closed' ? 'Reopen' : 'Close',
                                  style: const TextStyle(
                                    fontWeight: FontWeight.w700,
                                    color: _kWaAccentGreen,
                                  ),
                                ),
                              ),
                      ),
                    if (tags.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.fromLTRB(16, 6, 16, 10),
                        child: Wrap(
                          spacing: 6,
                          runSpacing: 6,
                          children: tags.map((tag) {
                            final tName = _text(tag, ['name']);
                            return Container(
                              padding: const EdgeInsets.symmetric(
                                  horizontal: 10, vertical: 4),
                              decoration: BoxDecoration(
                                color: _kWaAccentGreen.withValues(alpha: 0.12),
                                borderRadius: BorderRadius.circular(999),
                              ),
                              child: Text(
                                tName,
                                style: const TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                  color: _kWaHeaderLight,
                                ),
                              ),
                            );
                          }).toList(),
                        ),
                      ),
                  ],
                ),
              ),
            ),

            const SizedBox(height: 10),

            // Notes Card
            Material(
              color: cardColor,
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        const Expanded(
                          child: Text(
                            'NOTES',
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w800,
                              letterSpacing: 0.6,
                              color: _kWaAccentGreen,
                            ),
                          ),
                        ),
                        TextButton.icon(
                          style: TextButton.styleFrom(
                            visualDensity: VisualDensity.compact,
                          ),
                          onPressed: _editContactDetails,
                          icon: const Icon(Icons.edit_outlined, size: 16),
                          label: const Text('Edit'),
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      notes.isNotEmpty
                          ? notes
                          : 'No notes added yet. Tap Edit to save customer remarks or follow-up notes.',
                      style: TextStyle(
                        fontSize: 14,
                        height: 1.4,
                        color: notes.isNotEmpty ? textPrimary : textMuted,
                      ),
                    ),
                  ],
                ),
              ),
            ),

            if (visitingCardUrl.startsWith('http')) ...[
              const SizedBox(height: 10),
              Container(
                color: cardColor,
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'VISITING CARD',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w800,
                        letterSpacing: 0.6,
                        color: _kWaAccentGreen,
                      ),
                    ),
                    const SizedBox(height: 10),
                    GestureDetector(
                      onTap: () => _openImageViewer(
                        context,
                        '$name · Visiting Card',
                        visitingCardUrl,
                      ),
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(12),
                        child: _CrmMediaImage(
                          url: normalizeCrmMediaUrl(visitingCardUrl),
                          height: 170,
                          width: double.infinity,
                          fit: BoxFit.cover,
                          unavailableLabel: 'Visiting card preview unavailable',
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _ProfileActionButton extends StatelessWidget {
  const _ProfileActionButton({
    required this.icon,
    required this.label,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final enabled = onTap != null;
    return Expanded(
      child: Material(
        color: isDark ? const Color(0xFF1F2C34) : const Color(0xFFF7F8FA),
        borderRadius: BorderRadius.circular(14),
        child: InkWell(
          borderRadius: BorderRadius.circular(14),
          onTap: onTap,
          child: Container(
            padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 4),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(14),
              border: Border.all(
                color: isDark
                    ? Colors.white.withValues(alpha: 0.08)
                    : const Color(0xFFE9EDEF),
              ),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  icon,
                  size: 21,
                  color: enabled
                      ? _kWaAccentGreen
                      : Theme.of(context).disabledColor,
                ),
                const SizedBox(height: 5),
                Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w700,
                    color: enabled
                        ? (isDark
                            ? const Color(0xFFE9EDEF)
                            : const Color(0xFF111B21))
                        : Theme.of(context).disabledColor,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _EmojiPicker extends StatelessWidget {
  const _EmojiPicker();

  static const values = [
    '\u{1F600}',
    '\u{1F603}',
    '\u{1F604}',
    '\u{1F601}',
    '\u{1F60A}',
    '\u{1F642}',
    '\u{1F609}',
    '\u{1F60D}',
    '\u{1F970}',
    '\u{1F618}',
    '\u{1F60E}',
    '\u{1F929}',
    '\u{1F914}',
    '\u{1F605}',
    '\u{1F602}',
    '\u{1F923}',
    '\u{1F44D}',
    '\u{1F44F}',
    '\u{1F64F}',
    '\u{1F91D}',
    '\u{2705}',
    '\u{1F389}',
    '\u{2764}\u{FE0F}',
    '\u{1F525}',
    '\u{1F4CC}',
    '\u{1F4DE}',
    '\u{1F4E7}',
    '\u{1F4BC}',
    '\u{1F680}',
    '\u{2B50}',
    '\u{1F4AF}',
    '\u{1F44B}',
  ];

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(18, 0, 18, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('Choose emoji',
                style: Theme.of(context)
                    .textTheme
                    .titleLarge
                    ?.copyWith(fontWeight: FontWeight.w800)),
            const SizedBox(height: 14),
            GridView.builder(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                crossAxisCount: 8,
                mainAxisSpacing: 4,
                crossAxisSpacing: 4,
              ),
              itemCount: values.length,
              itemBuilder: (context, index) => InkWell(
                onTap: () => Navigator.pop(context, values[index]),
                borderRadius: BorderRadius.circular(10),
                child: Center(
                  child:
                      Text(values[index], style: const TextStyle(fontSize: 26)),
                ),
              ),
            ),
          ],
        ),
      );
}

class _ApprovedTemplateSender extends ConsumerStatefulWidget {
  const _ApprovedTemplateSender({
    required this.contactId,
    required this.recipientPhone,
    required this.recipientName,
  });

  final String contactId;
  final String recipientPhone;
  final String recipientName;

  @override
  ConsumerState<_ApprovedTemplateSender> createState() =>
      _ApprovedTemplateSenderState();
}

class _ApprovedTemplateSenderState
    extends ConsumerState<_ApprovedTemplateSender> {
  late Future<List<Map<String, dynamic>>> _future;
  Map<String, dynamic>? _selected;
  final List<TextEditingController> _variables = [];
  final _headerMedia = TextEditingController();
  bool _sending = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _future = ref.read(hrmsRepositoryProvider).crmTemplates();
  }

  @override
  void dispose() {
    for (final controller in _variables) {
      controller.dispose();
    }
    _headerMedia.dispose();
    super.dispose();
  }

  void _select(Map<String, dynamic> template) {
    for (final controller in _variables) {
      controller.dispose();
    }
    _variables.clear();
    final body = _text(template, ['bodyText', 'body_text']);
    final indexes = RegExp(r'\{\{(\d+)\}\}')
        .allMatches(body)
        .map((match) => int.tryParse(match.group(1) ?? '') ?? 0)
        .where((value) => value > 0)
        .toSet()
        .toList()
      ..sort();
    final samples = template['bodyExampleValues'] is List
        ? List<dynamic>.from(template['bodyExampleValues'] as List)
        : const <dynamic>[];
    for (var index = 0; index < indexes.length; index++) {
      final defaultVal = index == 0 && widget.recipientName.trim().isNotEmpty
          ? widget.recipientName.trim()
          : (index < samples.length ? samples[index].toString() : '');
      _variables.add(TextEditingController(text: defaultVal));
    }
    // Never prefill Meta CDN scontent.whatsapp.net URLs (which fail with HTTP 403)
    _headerMedia.text = resolveSafeTemplateHeaderMedia(template);
    setState(() {
      _selected = template;
      _error = null;
    });
  }

  Future<void> _send() async {
    final template = _selected;
    if (template == null || _sending) return;
    if (widget.contactId.isEmpty && widget.recipientPhone.isEmpty) {
      setState(() => _error = 'The conversation has no recipient identity.');
      return;
    }
    if (_variables.any((controller) => controller.text.trim().isEmpty)) {
      setState(() => _error = 'Fill every required template variable.');
      return;
    }
    final headerType =
        _text(template, ['headerType', 'header_type'], 'NONE').toUpperCase();
    final safeMedia = resolveSafeTemplateHeaderMedia(
      template,
      userOverride: _headerMedia.text.trim(),
    );
    if (['IMAGE', 'VIDEO', 'DOCUMENT'].contains(headerType) &&
        safeMedia.isEmpty) {
      setState(() =>
          _error = 'This template requires a public HTTPS header media URL.');
      return;
    }
    if (safeMedia != _headerMedia.text.trim() && safeMedia.isNotEmpty) {
      _headerMedia.text = safeMedia;
    }
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Send approved template?'),
        content: Text('Send "${_text(template, [
              'name'
            ])}" to ${widget.recipientName}? Provider delivery is shown only after Meta confirms it.'),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel')),
          FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('Send')),
        ],
      ),
    );
    if (confirmed != true) return;
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      final media = safeMedia;
      Map<String, dynamic>? headerParameter;
      if (headerType == 'IMAGE' && media.isNotEmpty) {
        headerParameter = {
          'type': 'image',
          'image': {'link': media}
        };
      } else if (headerType == 'VIDEO' && media.isNotEmpty) {
        headerParameter = {
          'type': 'video',
          'video': {'link': media}
        };
      } else if (headerType == 'DOCUMENT' && media.isNotEmpty) {
        headerParameter = {
          'type': 'document',
          'document': {'link': media}
        };
      }
      await ref.read(hrmsRepositoryProvider).sendCrmTemplate({
        if (widget.contactId.isNotEmpty) 'contactId': widget.contactId,
        if (widget.contactId.isEmpty) 'recipientPhone': widget.recipientPhone,
        'recipientName': widget.recipientName,
        'templateName': _text(template, ['name']),
        'language': _text(template, ['language'], 'en'),
        'category': _text(template, ['category'], 'UTILITY'),
        'bodyParameters':
            _variables.map((controller) => controller.text.trim()).toList(),
        if (headerParameter != null) 'headerParameters': [headerParameter],
        if (media.isNotEmpty) 'headerUrl': media,
        'headerType': headerType,
      });
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
        content: Text(
            'Template accepted by the server. Waiting for provider delivery updates.'),
      ));
      Navigator.pop(context, true);
    } catch (error) {
      if (mounted) setState(() => _error = _safeError(error));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) => FractionallySizedBox(
        heightFactor: .94,
        child: FutureBuilder<List<Map<String, dynamic>>>(
          future: _future,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return const Center(child: CircularProgressIndicator());
            }
            if (snapshot.hasError) {
              return AppErrorView(
                error: snapshot.error!,
                onRetry: () => setState(() {
                  _future = ref.read(hrmsRepositoryProvider).crmTemplates();
                }),
              );
            }
            final templates = (snapshot.data ?? const [])
                .where((template) =>
                    _text(template, ['status']).toUpperCase() == 'APPROVED')
                .toList(growable: false);
            final selected = _selected;
            return ListView(
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
              children: [
                Text('Send approved template',
                    style: Theme.of(context)
                        .textTheme
                        .headlineSmall
                        ?.copyWith(fontWeight: FontWeight.w800)),
                const SizedBox(height: 6),
                Text(widget.recipientName,
                    style: Theme.of(context).textTheme.bodyLarge),
                const SizedBox(height: 18),
                if (templates.isEmpty)
                  const EmptyState(
                    icon: Icons.description_outlined,
                    title: 'No approved templates',
                    message:
                        'Sync or submit a template and wait for Meta approval before sending.',
                  )
                else
                  DropdownButtonFormField<String>(
                    initialValue: selected == null
                        ? null
                        : _text(selected, ['id', 'name']),
                    isExpanded: true,
                    decoration:
                        const InputDecoration(labelText: 'Approved template'),
                    items: templates
                        .map((template) => DropdownMenuItem(
                              value: _text(template, ['id', 'name']),
                              child: Text(_text(template, ['name'])),
                            ))
                        .toList(),
                    onChanged: _sending
                        ? null
                        : (value) => _select(templates.firstWhere((template) =>
                            _text(template, ['id', 'name']) == value)),
                  ),
                if (selected != null) ...[
                  for (var index = 0; index < _variables.length; index++) ...[
                    const SizedBox(height: 12),
                    TextField(
                      controller: _variables[index],
                      enabled: !_sending,
                      decoration: InputDecoration(
                          labelText: 'Variable {{${index + 1}}}'),
                    ),
                  ],
                  if (['IMAGE', 'VIDEO', 'DOCUMENT'].contains(
                      _text(selected, ['headerType', 'header_type'], 'NONE')
                          .toUpperCase())) ...[
                    const SizedBox(height: 12),
                    TextField(
                      controller: _headerMedia,
                      enabled: !_sending,
                      keyboardType: TextInputType.url,
                      decoration: const InputDecoration(
                        labelText: 'Required header media URL / Meta handle',
                      ),
                    ),
                  ],
                  const SizedBox(height: 18),
                  _TemplatePreview(
                    headerType:
                        _text(selected, ['headerType', 'header_type'], 'NONE')
                            .toUpperCase(),
                    headerContent:
                        _text(selected, ['headerContent', 'header_content']),
                    headerExample: _headerMedia.text,
                    body: _renderTemplateBody(
                      _text(selected, ['bodyText', 'body_text']),
                      _variables.map((value) => value.text).toList(),
                    ),
                    footer: _text(selected, ['footerText', 'footer_text']),
                    buttons: _maps(selected['buttons'])
                        .map((button) => button.map(
                            (key, value) => MapEntry(key, value.toString())))
                        .toList(),
                  ),
                  if (_error != null) ...[
                    const SizedBox(height: 12),
                    Text(_error!,
                        style: TextStyle(
                            color: Theme.of(context).colorScheme.error)),
                  ],
                  const SizedBox(height: 18),
                  FilledButton.icon(
                    onPressed: _sending ? null : _send,
                    icon: const Icon(Icons.send_rounded),
                    label: Text(_sending ? 'Sending...' : 'Confirm and send'),
                  ),
                ],
              ],
            );
          },
        ),
      );
}

class _MessageBubble extends StatelessWidget {
  const _MessageBubble({
    required this.message,
    this.isFirstInGroup = true,
    this.templatesByName = const {},
    this.onSendTemplate,
  });
  final Map<String, dynamic> message;
  final bool isFirstInGroup;
  final Map<String, Map<String, dynamic>> templatesByName;
  final VoidCallback? onSendTemplate;

  @override
  Widget build(BuildContext context) {
    final sender =
        _text(message, ['senderType', 'sender_type'], 'customer').toLowerCase();
    final mine = sender == 'agent' || sender == 'bot';
    final contentType =
        _text(message, ['contentType', 'content_type'], 'text').toLowerCase();
    final rawText = _text(message, ['contentText', 'content_text', 'text']);
    final status = _text(message, ['status']).toLowerCase();
    final rawFailure = _text(message,
        ['failureReason', 'failure_reason', 'errorMessage', 'error_message']);
    final friendlyFailure = formatMetaFailureReason(rawFailure);
    final is24hClosed = isMetaReengagementWindowError(rawFailure);
    final failed = status == 'failed';
    final text = rawText.isNotEmpty
        ? rawText
        : failed && friendlyFailure.isNotEmpty
            ? 'Delivery blocked by WhatsApp'
            : contentType == 'text'
                ? '[Unsupported or empty message]'
                : '[${contentType[0].toUpperCase()}${contentType.substring(1)} attachment]';
    final created = _text(message, ['createdAt', 'created_at']);
    final timeStr = _time(created);
    final templateName = _text(message, ['templateName', 'template_name']);
    final variables =
        _map(message['templateVariables'] ?? message['template_variables']);
    final interactive =
        _map(message['interactivePayload'] ?? message['interactive_payload']);
    final components = _maps(variables['components']);
    final header = components.cast<Map<String, dynamic>?>().firstWhere(
          (component) =>
              _text(component ?? const {}, ['type']).toLowerCase() == 'header',
          orElse: () => null,
        );
    final parameters = _maps(header?['parameters']);
    String nestedMedia(String type) {
      for (final parameter in parameters) {
        final nested = _map(parameter[type]);
        final link = _text(nested, ['link']);
        if (link.isNotEmpty) return link;
      }
      return '';
    }

    final mediaUrl = resolveMessageHeaderImageUrl(
      message,
      templatesByName: templatesByName,
    );
    final videoUrl = nestedMedia('video');
    final documentUrl = nestedMedia('document');
    final buttons = _maps(interactive['buttons']).isNotEmpty
        ? _maps(interactive['buttons'])
        : _maps(variables['buttons']);
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final bubbleBg = mine
        ? (isDark ? _kWaOutgoingDark : _kWaOutgoingLight)
        : (isDark ? _kWaIncomingDark : _kWaIncomingLight);
    final textColor =
        isDark ? const Color(0xFFE9EDEF) : const Color(0xFF111B21);
    final metaColor =
        isDark ? const Color(0xFF99AEB8) : const Color(0xFF667781);

    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: GestureDetector(
        onLongPress: rawText.isEmpty
            ? null
            : () {
                HapticFeedback.selectionClick();
                _copyToClipboard(context, rawText, 'Message copied');
              },
        child: Container(
          constraints: BoxConstraints(
            maxWidth: MediaQuery.sizeOf(context).width * 0.80,
          ),
          margin: EdgeInsets.only(
            top: isFirstInGroup ? 6 : 2,
            bottom: 2,
            left: mine ? 44 : 2,
            right: mine ? 2 : 44,
          ),
          padding: const EdgeInsets.fromLTRB(11, 7, 11, 6),
          decoration: BoxDecoration(
            color: bubbleBg,
            borderRadius: BorderRadius.only(
              topLeft: Radius.circular(!mine && isFirstInGroup ? 3 : 13),
              topRight: Radius.circular(mine && isFirstInGroup ? 3 : 13),
              bottomLeft: const Radius.circular(13),
              bottomRight: const Radius.circular(13),
            ),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: isDark ? 0.22 : 0.08),
                blurRadius: 2.5,
                offset: const Offset(0, 1),
              ),
            ],
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              if (templateName.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(bottom: 5),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        Icons.verified_outlined,
                        size: 13,
                        color: isDark ? _kWaUnreadGreen : _kWaHeaderLight,
                      ),
                      const SizedBox(width: 4),
                      Flexible(
                        child: Text(
                          templateName.replaceAll('_', ' '),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            color: isDark ? _kWaUnreadGreen : _kWaHeaderLight,
                            fontSize: 11,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              if (mediaUrl.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(bottom: 7),
                  child: GestureDetector(
                    key: const Key('wa_message_header_image'),
                    onTap: () => _openImageViewer(
                      context,
                      templateName.isNotEmpty
                          ? templateName.replaceAll('_', ' ')
                          : 'Media',
                      mediaUrl,
                    ),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(10),
                      child: _CrmMediaImage(
                        url: mediaUrl,
                        width: double.infinity,
                        height: 176,
                        fit: BoxFit.cover,
                        unavailableLabel: 'Template image unavailable',
                      ),
                    ),
                  ),
                ),
              if (videoUrl.isNotEmpty || documentUrl.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: _MediaUnavailable(
                    label: videoUrl.isNotEmpty
                        ? 'Video attachment'
                        : 'Document attachment',
                    icon: videoUrl.isNotEmpty
                        ? Icons.play_circle_outline_rounded
                        : Icons.description_outlined,
                  ),
                ),
              Text(
                text,
                style: TextStyle(
                  fontSize: 14.5,
                  height: 1.35,
                  color: textColor,
                ),
              ),
              if (failed && friendlyFailure.isNotEmpty) ...[
                const SizedBox(height: 6),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(8),
                  decoration: BoxDecoration(
                    color: Theme.of(context)
                        .colorScheme
                        .errorContainer
                        .withValues(alpha: 0.65),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        friendlyFailure,
                        style: TextStyle(
                          color: Theme.of(context).colorScheme.onErrorContainer,
                          fontSize: 11.5,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      if (is24hClosed && onSendTemplate != null) ...[
                        const SizedBox(height: 6),
                        TextButton.icon(
                          style: TextButton.styleFrom(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 8, vertical: 4),
                            minimumSize: const Size(0, 30),
                            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                          ),
                          onPressed: onSendTemplate,
                          icon:
                              const Icon(Icons.description_outlined, size: 15),
                          label: const Text(
                            'Send Approved Template',
                            style: TextStyle(
                                fontSize: 12, fontWeight: FontWeight.w700),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
              if (_text(variables, ['footerText', 'footer']).isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(
                  _text(variables, ['footerText', 'footer']),
                  style: TextStyle(fontSize: 11.5, color: metaColor),
                ),
              ],
              for (final button in buttons)
                Container(
                  width: double.infinity,
                  margin: const EdgeInsets.only(top: 6),
                  padding: const EdgeInsets.only(top: 7, bottom: 2),
                  decoration: BoxDecoration(
                    border: Border(
                      top: BorderSide(
                        color: isDark
                            ? Colors.white.withValues(alpha: 0.12)
                            : Colors.black.withValues(alpha: 0.08),
                      ),
                    ),
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(
                        _buttonIcon(_text(button, ['type'])),
                        size: 16,
                        color: isDark ? _kWaBlueTick : const Color(0xFF007BFC),
                      ),
                      const SizedBox(width: 6),
                      Flexible(
                        child: Text(
                          _text(button, ['text', 'title'], 'Action'),
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w600,
                            color:
                                isDark ? _kWaBlueTick : const Color(0xFF007BFC),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              const SizedBox(height: 3),
              Align(
                alignment: Alignment.bottomRight,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (timeStr.isNotEmpty)
                      Text(
                        timeStr,
                        style: TextStyle(
                          fontSize: 10.5,
                          color: metaColor,
                          fontFeatures: const [FontFeature.tabularFigures()],
                        ),
                      ),
                    if (mine && status.isNotEmpty) ...[
                      const SizedBox(width: 4),
                      _WhatsAppStatusTick(status: status, metaColor: metaColor),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _WhatsAppStatusTick extends StatelessWidget {
  const _WhatsAppStatusTick({required this.status, required this.metaColor});
  final String status;
  final Color metaColor;

  @override
  Widget build(BuildContext context) {
    return switch (status) {
      'read' => const Icon(
          Icons.done_all_rounded,
          size: 15,
          color: _kWaBlueTick,
        ),
      'delivered' => Icon(
          Icons.done_all_rounded,
          size: 15,
          color: metaColor,
        ),
      'sent' => Icon(
          Icons.done_rounded,
          size: 15,
          color: metaColor,
        ),
      'failed' => const Icon(
          Icons.error_outline_rounded,
          size: 14,
          color: Color(0xFFEF4444),
        ),
      'sending' => Icon(
          Icons.access_time_rounded,
          size: 13,
          color: metaColor,
        ),
      _ => const SizedBox.shrink(),
    };
  }
}

class _ChatDateSeparator extends StatelessWidget {
  const _ChatDateSeparator({required this.label});
  final String label;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return Center(
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 10),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
        decoration: BoxDecoration(
          color: isDark ? const Color(0xFF182229) : const Color(0xFFE7F3FF),
          borderRadius: BorderRadius.circular(10),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withValues(alpha: 0.06),
              blurRadius: 3,
              offset: const Offset(0, 1),
            ),
          ],
        ),
        child: Text(
          label,
          style: TextStyle(
            fontSize: 11.5,
            fontWeight: FontWeight.w700,
            color: isDark ? const Color(0xFF8696A0) : const Color(0xFF54656F),
          ),
        ),
      ),
    );
  }
}

class _WhatsAppAvatar extends StatelessWidget {
  const _WhatsAppAvatar({
    required this.name,
    this.avatarUrl = '',
    this.radius = 22,
    this.fontSize,
  });

  final String name;
  final String avatarUrl;
  final double radius;
  final double? fontSize;

  static const _palettes = <(Color bg, Color fg)>[
    (Color(0xFFDCFCE7), Color(0xFF166534)),
    (Color(0xFFCFFAFE), Color(0xFF0E7490)),
    (Color(0xFFDBEAFE), Color(0xFF1D4ED8)),
    (Color(0xFFFEF3C7), Color(0xFFB45309)),
    (Color(0xFFF3E8FF), Color(0xFF7E22CE)),
    (Color(0xFFFFE4E6), Color(0xFFBE123C)),
  ];

  @override
  Widget build(BuildContext context) {
    final hash = name.codeUnits.fold<int>(0, (acc, c) => acc + c);
    final palette = _palettes[hash % _palettes.length];
    final cleanUrl = normalizeCrmMediaUrl(avatarUrl);
    final initials = _initials(name);
    final textStyle = TextStyle(
      color: palette.$2,
      fontSize: fontSize ?? (radius * 0.62),
      fontWeight: FontWeight.w800,
    );

    final dataBytes = decodeCrmDataImageBytes(cleanUrl);
    if (dataBytes != null) {
      return CircleAvatar(
        radius: radius,
        backgroundColor: palette.$1,
        backgroundImage: MemoryImage(dataBytes),
      );
    }
    if (cleanUrl.startsWith('http://') || cleanUrl.startsWith('https://')) {
      return CircleAvatar(
        radius: radius,
        backgroundColor: palette.$1,
        backgroundImage: NetworkImage(cleanUrl),
        onBackgroundImageError: (_, __) {},
        child: null,
      );
    }
    return CircleAvatar(
      radius: radius,
      backgroundColor: palette.$1,
      child: Text(initials.isEmpty ? '?' : initials, style: textStyle),
    );
  }
}

class _WhatsAppWallpaperPainter extends CustomPainter {
  const _WhatsAppWallpaperPainter({required this.isDark});
  final bool isDark;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = isDark
          ? Colors.white.withValues(alpha: 0.028)
          : const Color(0xFF8D7B68).withValues(alpha: 0.075)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.1;

    const step = 54.0;
    for (double y = 14; y < size.height; y += step) {
      for (double x = 14; x < size.width; x += step) {
        final offsetX = ((y ~/ step).isOdd) ? step * 0.5 : 0.0;
        final cx = x + offsetX;
        canvas.drawCircle(Offset(cx, y), 6.5, paint);
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            Rect.fromCenter(
              center: Offset(cx + 22, y + 18),
              width: 11,
              height: 8,
            ),
            const Radius.circular(3),
          ),
          paint,
        );
      }
    }
  }

  @override
  bool shouldRepaint(covariant _WhatsAppWallpaperPainter oldDelegate) =>
      oldDelegate.isDark != isDark;
}

class _CrmMediaImage extends StatelessWidget {
  const _CrmMediaImage({
    required this.url,
    required this.unavailableLabel,
    this.width,
    this.height,
    this.fit = BoxFit.cover,
  });

  final String url;
  final String unavailableLabel;
  final double? width;
  final double? height;
  final BoxFit fit;

  @override
  Widget build(BuildContext context) {
    final normalized = normalizeCrmMediaUrl(url);
    if (normalized.isEmpty) {
      return _MediaUnavailable(label: unavailableLabel);
    }
    final dataBytes = decodeCrmDataImageBytes(normalized);
    if (dataBytes != null) {
      return Image.memory(
        dataBytes,
        width: width,
        height: height,
        fit: fit,
        errorBuilder: (_, __, ___) =>
            _MediaUnavailable(label: unavailableLabel),
      );
    }
    return Image.network(
      normalized,
      width: width,
      height: height,
      fit: fit,
      loadingBuilder: (context, child, loadingProgress) {
        if (loadingProgress == null) return child;
        return Container(
          width: width,
          height: height ?? 160,
          color: Theme.of(context)
              .colorScheme
              .surfaceContainerHighest
              .withValues(alpha: 0.6),
          alignment: Alignment.center,
          child: const SizedBox(
            width: 22,
            height: 22,
            child: CircularProgressIndicator(
              strokeWidth: 2.2,
              color: _kWaAccentGreen,
            ),
          ),
        );
      },
      errorBuilder: (_, __, ___) => _MediaUnavailable(label: unavailableLabel),
    );
  }
}

void _openImageViewer(BuildContext context, String title, String url) {
  final normalized = normalizeCrmMediaUrl(url);
  final dataBytes = decodeCrmDataImageBytes(normalized);
  showDialog<void>(
    context: context,
    barrierColor: Colors.black87,
    builder: (ctx) => Dialog.fullscreen(
      backgroundColor: Colors.black,
      child: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
              child: Row(
                children: [
                  IconButton(
                    onPressed: () => Navigator.pop(ctx),
                    icon: const Icon(Icons.close_rounded, color: Colors.white),
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 16,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ],
              ),
            ),
            Expanded(
              child: InteractiveViewer(
                minScale: 0.8,
                maxScale: 4.0,
                child: Center(
                  child: dataBytes != null
                      ? Image.memory(
                          dataBytes,
                          fit: BoxFit.contain,
                          errorBuilder: (_, __, ___) => const Text(
                            'Image could not be loaded.',
                            style: TextStyle(color: Colors.white70),
                          ),
                        )
                      : Image.network(
                          normalized,
                          fit: BoxFit.contain,
                          loadingBuilder: (context, child, loadingProgress) {
                            if (loadingProgress == null) return child;
                            return const CircularProgressIndicator(
                              color: _kWaAccentGreen,
                            );
                          },
                          errorBuilder: (_, __, ___) => const Text(
                            'Image could not be loaded.',
                            style: TextStyle(color: Colors.white70),
                          ),
                        ),
                ),
              ),
            ),
          ],
        ),
      ),
    ),
  );
}

Future<void> _copyToClipboard(
  BuildContext context,
  String value,
  String toastMessage,
) async {
  if (value.trim().isEmpty) return;
  await Clipboard.setData(ClipboardData(text: value.trim()));
  if (!context.mounted) return;
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(content: Text(toastMessage)),
  );
}

Future<void> _dialOrCopyPhone(BuildContext context, String phone) async {
  final cleaned = phone.trim();
  if (cleaned.isEmpty) return;
  try {
    await _kDocumentPickerChannel.invokeMethod<bool>(
      'dialPhone',
      {'phone': cleaned},
    );
  } catch (_) {
    if (!context.mounted) return;
    await _copyToClipboard(
      context,
      cleaned,
      'Phone number copied: $cleaned',
    );
  }
}

String _chatDayKey(String raw) {
  final dt = DateTime.tryParse(raw)?.toLocal();
  if (dt == null) return '';
  return DateFormat('yyyy-MM-dd').format(dt);
}

String _formatChatDayLabel(String raw) {
  final dt = DateTime.tryParse(raw)?.toLocal();
  if (dt == null) return '';
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  final target = DateTime(dt.year, dt.month, dt.day);
  final diff = today.difference(target).inDays;
  if (diff == 0) return 'Today';
  if (diff == 1) return 'Yesterday';
  if (diff > 1 && diff < 7) return DateFormat('EEEE').format(dt);
  return DateFormat('d MMM yyyy').format(dt);
}

String _formatInboxTimestamp(String raw) {
  final dt = DateTime.tryParse(raw)?.toLocal();
  if (dt == null) return '';
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  final target = DateTime(dt.year, dt.month, dt.day);
  final diff = today.difference(target).inDays;
  if (diff == 0) return DateFormat('h:mm a').format(dt);
  if (diff == 1) return 'Yesterday';
  if (diff > 1 && diff < 7) return DateFormat('EEE').format(dt);
  return DateFormat('dd/MM/yy').format(dt);
}

class _MediaUnavailable extends StatelessWidget {
  const _MediaUnavailable({
    required this.label,
    this.icon = Icons.broken_image_outlined,
  });

  final String label;
  final IconData icon;

  @override
  Widget build(BuildContext context) => Container(
        width: double.infinity,
        padding: const EdgeInsets.all(14),
        color: Theme.of(context).colorScheme.surfaceContainerHighest,
        child: Row(
          children: [
            Icon(icon),
            const SizedBox(width: 8),
            Expanded(child: Text(label)),
          ],
        ),
      );
}

IconData _buttonIcon(String type) {
  final value = type.toUpperCase();
  if (value.contains('PHONE')) return Icons.phone_outlined;
  if (value.contains('URL')) return Icons.open_in_new_rounded;
  return Icons.reply_rounded;
}

String _renderTemplateBody(String body, List<String> values) {
  var rendered = body;
  for (var index = 0; index < values.length; index++) {
    rendered = rendered.replaceAll('{{${index + 1}}}', values[index]);
  }
  return rendered;
}

String _safeError(Object error) => error
    .toString()
    .replaceFirst('ApiException: ', '')
    .replaceFirst('Exception: ', '');

Map<String, dynamic> _map(dynamic value) =>
    value is Map ? Map<String, dynamic>.from(value) : const <String, dynamic>{};

List<Map<String, dynamic>> _maps(dynamic value) => value is List
    ? value
        .whereType<Map>()
        .map((item) => Map<String, dynamic>.from(item))
        .toList(growable: false)
    : const <Map<String, dynamic>>[];

IconData _sectionIcon(String section) => switch (section) {
      'Contacts' => Icons.contacts_outlined,
      'Templates' => Icons.description_outlined,
      'Campaigns' => Icons.campaign_outlined,
      _ => Icons.forum_outlined,
    };

String _text(Map<String, dynamic> data, List<String> keys,
    [String fallback = '']) {
  for (final key in keys) {
    final value = data[key];
    if (value != null && value.toString().trim().isNotEmpty) {
      return value.toString().trim();
    }
  }
  return fallback;
}

int _number(Map<String, dynamic> data, List<String> keys) =>
    int.tryParse(_text(data, keys, '0')) ?? 0;

String _initials(String name) => name
    .trim()
    .split(RegExp(r'\s+'))
    .take(2)
    .where((part) => part.isNotEmpty)
    .map((part) => part[0].toUpperCase())
    .join();

String _time(String value) {
  final date = DateTime.tryParse(value)?.toLocal();
  return date == null ? '' : DateFormat('h:mm a').format(date);
}
