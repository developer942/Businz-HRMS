import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../../app/providers.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/utils/file_share_helper.dart';
import '../../shared/presentation/async_content.dart';
import '../utils/card_merge_engine.dart';

enum ContactExportFormat { csv, excel }

const List<String> contactExportHeaders = [
  'S.No',
  'Customer ID',
  'Customer Name',
  'Company Name',
  'Designation',
  'Contact Number',
  'Alternate Contact Number',
  'Email Address',
  'Full Address',
  'Website',
  'Collected By',
  'Collected Date',
  'WhatsApp Consent Status',
  'Last WhatsApp Message Status',
];

List<List<String>> buildContactExportRows(
  List<Map<String, dynamic>> contacts,
) =>
    List<List<String>>.generate(contacts.length, (index) {
      final c = contacts[index];
      return [
        '${index + 1}',
        _value(c, ['customerId', 'customer_id'], '-'),
        _value(c, ['customerName', 'customer_name', 'name'], '-'),
        _value(c, ['companyName', 'company_name'], '-'),
        _value(c, ['designation', 'jobTitle'], '-'),
        _value(c, ['contactNumber', 'contact_number', 'phone'], '-'),
        _value(c, ['alternateContactNumber', 'alternate_contact_number'], '-'),
        _value(c, ['email'], '-'),
        _value(c, ['address'], '-'),
        _value(c, ['website'], '-'),
        _value(c, ['collectedByName', 'collected_by_name'], '-'),
        _formatDateDmy(_value(c, ['collectedDate', 'collected_date'], '')),
        _value(c, ['consentStatus', 'consent_status'], 'Unknown'),
        _value(
          c,
          ['lastMessageStatus', 'lastWhatsappStatus', 'last_whatsapp_status'],
          'No Message',
        ),
      ];
    }, growable: false);

Uint8List buildContactsExportBytes(
  List<Map<String, dynamic>> contacts,
  ContactExportFormat format, {
  String title = 'BUSINZ Contact Card Directory',
  String? dateLabel,
}) {
  final rows = buildContactExportRows(contacts);
  if (format == ContactExportFormat.csv) {
    return FileShareHelper.buildCsvBytes(
      headers: contactExportHeaders,
      rows: rows,
    );
  }
  final today = _todayIsoDate();
  final rangePart =
      (dateLabel != null && dateLabel.isNotEmpty) ? ' • Date: $dateLabel' : '';
  return FileShareHelper.buildExcelSpreadsheetXml(
    sheetName: 'Contacts',
    title: title,
    subtitle:
        'Exported on $today$rangePart • Total Contacts: ${contacts.length}',
    headers: contactExportHeaders,
    rows: rows,
  );
}

typedef CardImagePickerFn = Future<CardCapturedImage?> Function(
  ImageSource source,
  String side,
);

class ContactsScreen extends ConsumerStatefulWidget {
  const ContactsScreen({
    super.key,
    this.imagePickerOverride,
  });

  final CardImagePickerFn? imagePickerOverride;

  @override
  ConsumerState<ContactsScreen> createState() => _ContactsScreenState();
}

class _ContactsScreenState extends ConsumerState<ContactsScreen> {
  late Future<List<Map<String, dynamic>>> _future;
  final _search = TextEditingController();
  bool _scanning = false;
  bool _exporting = false;
  String? _dateFrom;
  String? _dateTo;

  bool get _hasDateFilter =>
      (_dateFrom != null && _dateFrom!.isNotEmpty) ||
      (_dateTo != null && _dateTo!.isNotEmpty);

  String get _dateFilterLabel {
    if (!_hasDateFilter) return 'Date';
    if (_dateFrom != null && _dateFrom == _dateTo) {
      return _formatDateDmy(_dateFrom!);
    }
    if (_dateFrom != null && _dateTo != null) {
      return '${_formatDateDmy(_dateFrom!)} – ${_formatDateDmy(_dateTo!)}';
    }
    if (_dateFrom != null) return 'From ${_formatDateDmy(_dateFrom!)}';
    return 'Until ${_formatDateDmy(_dateTo!)}';
  }

  String? get _dateFileSuffix {
    if (_dateFrom != null && _dateFrom == _dateTo) return _dateFrom;
    if (_dateFrom != null && _dateTo != null) return '${_dateFrom}_to_$_dateTo';
    if (_dateFrom != null) return 'from_$_dateFrom';
    if (_dateTo != null) return 'until_$_dateTo';
    return null;
  }

  @override
  void initState() {
    super.initState();
    _future = ref.read(hrmsRepositoryProvider).customers();
  }

  void _reload() {
    setState(() {
      _future = ref.read(hrmsRepositoryProvider).customers();
    });
  }

  void _selectSingleDate(String isoDate) {
    setState(() {
      _dateFrom = isoDate;
      _dateTo = isoDate;
    });
  }

  void _selectDateRange(String fromIso, String toIso) {
    setState(() {
      if (fromIso.compareTo(toIso) > 0) {
        _dateFrom = toIso;
        _dateTo = fromIso;
      } else {
        _dateFrom = fromIso;
        _dateTo = toIso;
      }
    });
  }

  void _clearDateFilter() {
    setState(() {
      _dateFrom = null;
      _dateTo = null;
    });
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _exportContacts(
    List<Map<String, dynamic>> contacts,
    ContactExportFormat format, {
    String prefix = 'BUSINZ_Contact_Data',
    String? dateSuffix,
    String? dateLabel,
  }) async {
    if (contacts.isEmpty) {
      _error('No contact records available to download for this selection.');
      return;
    }
    if (_exporting) return;
    setState(() => _exporting = true);
    try {
      final stamp = (dateSuffix ?? _todayIsoDate())
          .replaceAll(RegExp(r'[^a-zA-Z0-9_-]+'), '_')
          .replaceAll(RegExp(r'^_+|_+$'), '');
      final safePrefix = prefix
          .replaceAll(RegExp(r'[^a-zA-Z0-9_-]+'), '_')
          .replaceAll(RegExp(r'^_+|_+$'), '');
      final isCsv = format == ContactExportFormat.csv;
      final fileName =
          '${safePrefix.isEmpty ? 'BUSINZ_Contact_Data' : safePrefix}_$stamp.${isCsv ? 'csv' : 'xls'}';
      final mimeType = isCsv ? 'text/csv' : 'application/vnd.ms-excel';
      final bytes = buildContactsExportBytes(
        contacts,
        format,
        dateLabel: dateLabel,
      );

      await FileShareHelper.saveToDownloads(
        fileName: fileName,
        bytes: bytes,
        mimeType: mimeType,
      );

      if (!mounted) return;
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            content: Text(
              'Downloaded $fileName (${contacts.length} ${contacts.length == 1 ? 'contact' : 'contacts'})',
            ),
            action: SnackBarAction(
              label: 'Open',
              onPressed: () {
                FileShareHelper.openBytes(
                  fileName: fileName,
                  bytes: bytes,
                  mimeType: mimeType,
                );
              },
            ),
          ),
        );
    } catch (error) {
      if (mounted) {
        _error('Could not download contacts: $error');
      }
    } finally {
      if (mounted) setState(() => _exporting = false);
    }
  }

  Future<void> _showExportSheet(
    List<Map<String, dynamic>> contacts, {
    required String scopeLabel,
    String prefix = 'BUSINZ_Contact_Data',
    String? dateSuffix,
    String? dateLabel,
  }) async {
    if (contacts.isEmpty) {
      _error('No contact records available to download.');
      return;
    }
    final format = await showModalBottomSheet<ContactExportFormat>(
      context: context,
      useSafeArea: true,
      showDragHandle: true,
      builder: (sheetContext) => _ContactExportSheet(
        count: contacts.length,
        scopeLabel: scopeLabel,
      ),
    );
    if (format != null) {
      await _exportContacts(
        contacts,
        format,
        prefix: prefix,
        dateSuffix: dateSuffix,
        dateLabel: dateLabel,
      );
    }
  }

  Future<void> _showDateFilterSheet(List<Map<String, dynamic>> allContacts) async {
    final dateCounts = <String, int>{};
    for (final c in allContacts) {
      final iso = _extractIsoDate(
        _value(c, ['collectedDate', 'collected_date']),
      );
      if (iso.isNotEmpty) {
        dateCounts[iso] = (dateCounts[iso] ?? 0) + 1;
      }
    }
    final availableDates = dateCounts.keys.toList()..sort((a, b) => b.compareTo(a));

    final result = await showModalBottomSheet<_DateFilterSelection>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (sheetContext) => _ContactDateFilterSheet(
        currentFrom: _dateFrom,
        currentTo: _dateTo,
        availableDates: availableDates,
        dateCounts: dateCounts,
      ),
    );

    if (result == null || !mounted) return;
    if (result.pickSingleCalendar) {
      final initial = DateTime.tryParse(_dateFrom ?? '') ?? DateTime.now();
      final picked = await showDatePicker(
        context: context,
        initialDate: initial,
        firstDate: DateTime(2020),
        lastDate: DateTime(2100),
      );
      if (picked != null && mounted) {
        _selectSingleDate(_toIsoDate(picked));
      }
      return;
    }
    if (result.pickRangeCalendar) {
      final now = DateTime.now();
      final start = DateTime.tryParse(_dateFrom ?? '') ?? now;
      final end = DateTime.tryParse(_dateTo ?? '') ?? start;
      final range = await showDateRangePicker(
        context: context,
        firstDate: DateTime(2020),
        lastDate: DateTime(2100),
        initialDateRange: DateTimeRange(
          start: start.isAfter(end) ? end : start,
          end: start.isAfter(end) ? start : end,
        ),
      );
      if (range != null && mounted) {
        _selectDateRange(_toIsoDate(range.start), _toIsoDate(range.end));
      }
      return;
    }
    if (result.clear) {
      _clearDateFilter();
      return;
    }
    if (result.fromIso != null && result.toIso != null) {
      _selectDateRange(result.fromIso!, result.toIso!);
    }
  }

  Future<CardCapturedImage?> _pickCardImage(
    ImageSource source,
    String side,
  ) async {
    if (widget.imagePickerOverride != null) {
      return widget.imagePickerOverride!(source, side);
    }
    final image = await ImagePicker().pickImage(
      source: source,
      imageQuality: 85,
      maxWidth: 1800,
    );
    if (image == null) return null;
    final bytes = await image.readAsBytes();
    if (bytes.length > 5 * 1024 * 1024) {
      throw StateError(
        'Card ${side == 'back' ? 'Back' : 'Front'} image exceeds the 5 MB server limit.',
      );
    }
    final lower = image.name.toLowerCase();
    final mime = lower.endsWith('.png')
        ? 'image/png'
        : lower.endsWith('.webp')
            ? 'image/webp'
            : 'image/jpeg';
    return CardCapturedImage.fromBytes(bytes, mime);
  }

  Future<void> _chooseCapture() async {
    if (_scanning) return;
    setState(() => _scanning = true);
    try {
      final scanSessionKey =
          'scan-mob-${DateTime.now().microsecondsSinceEpoch}';
      final captureOutput = await showModalBottomSheet<_TwoSidedCaptureResult>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        showDragHandle: true,
        builder: (_) => _TwoSidedCardCaptureSheet(
          pickImage: _pickCardImage,
        ),
      );
      if (captureOutput == null || !mounted) return;

      final savedContact = await showModalBottomSheet<Map<String, dynamic>>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        showDragHandle: true,
        builder: (_) => _ContactReviewForm(
          extracted: captureOutput.extracted,
          frontImage: captureOutput.frontImage,
          backImage: captureOutput.backImage,
          frontExtracted: captureOutput.frontExtracted,
          backExtracted: captureOutput.backExtracted,
          pickImage: _pickCardImage,
          scanIdempotencyKey: scanSessionKey,
        ),
      );
      if (savedContact != null) {
        _reload();
        if (!mounted) return;
        final savedName = _value(
          savedContact,
          ['customerName', 'customer_name', 'name'],
          'Contact',
        );
        final savedId = _value(savedContact, ['customerId', 'customer_id'], '');
        ScaffoldMessenger.of(context)
          ..hideCurrentSnackBar()
          ..showSnackBar(
            SnackBar(
              content: Text('$savedName saved to directory.'),
              action: SnackBarAction(
                label: 'Download',
                onPressed: () {
                  _showExportSheet(
                    [savedContact],
                    scopeLabel: savedName,
                    prefix:
                        'BUSINZ_Contact_${savedId.isNotEmpty ? savedId : savedName}',
                  );
                },
              ),
            ),
          );
      }
    } finally {
      if (mounted) setState(() => _scanning = false);
    }
  }

  void _error(String message) => ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(message)),
      );

  Future<void> _confirmAndDeleteContact(Map<String, dynamic> contact) async {
    final targetId = _value(contact, ['id', 'customerId', 'customer_id']);
    if (targetId.isEmpty) {
      _error('Unable to delete this contact: missing contact ID.');
      return;
    }
    final name = _value(
      contact,
      ['customerName', 'customer_name', 'name'],
      'this contact',
    );
    final customerCode = _value(contact, ['customerId', 'customer_id']);

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogCtx) => AlertDialog(
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppTokens.radiusDialog),
        ),
        icon: Container(
          width: 44,
          height: 44,
          decoration: BoxDecoration(
            color: AppTokens.dangerBg,
            borderRadius: BorderRadius.circular(12),
          ),
          child: const Icon(
            Icons.delete_outline_rounded,
            color: AppTokens.danger,
            size: 24,
          ),
        ),
        title: const Text('Delete Contact?'),
        content: Text(
          'Are you sure you want to permanently delete $name${customerCode.isNotEmpty ? ' ($customerCode)' : ''}? This action cannot be undone.',
        ),
        actions: [
          TextButton(
            key: const Key('contact_delete_cancel'),
            onPressed: () => Navigator.pop(dialogCtx, false),
            child: const Text('Cancel'),
          ),
          FilledButton.icon(
            key: const Key('contact_delete_confirm'),
            style: FilledButton.styleFrom(
              backgroundColor: AppTokens.danger,
              foregroundColor: Colors.white,
            ),
            onPressed: () => Navigator.pop(dialogCtx, true),
            icon: const Icon(Icons.delete_outline_rounded, size: 18),
            label: const Text('Delete'),
          ),
        ],
      ),
    );

    if (confirmed != true || !mounted) return;

    try {
      await ref.read(hrmsRepositoryProvider).deleteCustomer(targetId);
      if (!mounted) return;
      _reload();
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(content: Text('Deleted $name successfully.')),
        );
    } catch (error) {
      if (!mounted) return;
      final cleanMsg = error.toString().replaceFirst('ApiException: ', '');
      _error(cleanMsg.isNotEmpty ? cleanMsg : 'Failed to delete contact.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _scanning ? null : _chooseCapture,
        icon: const Icon(Icons.document_scanner_outlined),
        label: const Text('Scan card'),
      ),
      body: FutureBuilder<List<Map<String, dynamic>>>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.hasError) {
            return AppErrorView(error: snapshot.error!, onRetry: _reload);
          }
          final all = snapshot.data ?? const [];
          final query = _search.text.trim().toLowerCase();
          final contacts = all.where((contact) {
            if (_hasDateFilter) {
              final isoDay = _extractIsoDate(
                _value(contact, ['collectedDate', 'collected_date']),
              );
              if (isoDay.isEmpty) return false;
              if (_dateFrom != null &&
                  _dateFrom!.isNotEmpty &&
                  isoDay.compareTo(_dateFrom!) < 0) {
                return false;
              }
              if (_dateTo != null &&
                  _dateTo!.isNotEmpty &&
                  isoDay.compareTo(_dateTo!) > 0) {
                return false;
              }
            }
            if (query.isEmpty) return true;
            return [
              _value(contact, ['customerId', 'customer_id']),
              _value(contact, ['customerName', 'customer_name', 'name']),
              _value(contact, ['companyName', 'company_name']),
              _value(contact, ['designation', 'jobTitle']),
              _value(contact, ['contactNumber', 'contact_number', 'phone']),
              _value(contact, ['email']),
            ].any((value) => value.toLowerCase().contains(query));
          }).toList(growable: false);

          final isFiltered = query.isNotEmpty || _hasDateFilter;
          final countText = !isFiltered
              ? '${all.length} ${all.length == 1 ? 'Contact' : 'Contacts'}'
              : '${contacts.length} of ${all.length} Contacts';
          final exportScopeLabel = _hasDateFilter
              ? 'Date: $_dateFilterLabel (${contacts.length} ${contacts.length == 1 ? 'contact' : 'contacts'})'
              : query.isEmpty
                  ? 'All ${contacts.length} contacts'
                  : '${contacts.length} filtered contacts';

          return RefreshIndicator(
            onRefresh: () async {
              _reload();
              await _future;
            },
            child: CustomScrollView(
              physics: const AlwaysScrollableScrollPhysics(),
              slivers: [
                SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        SearchBar(
                          controller: _search,
                          hintText: 'Search name, company, phone, ID…',
                          leading: const Icon(Icons.search_rounded),
                          onChanged: (_) => setState(() {}),
                          trailing: _search.text.isEmpty
                              ? null
                              : [
                                  IconButton(
                                    onPressed: () {
                                      _search.clear();
                                      setState(() {});
                                    },
                                    icon: const Icon(Icons.close_rounded),
                                  ),
                                ],
                        ),
                        const SizedBox(height: 12),
                        Row(
                          children: [
                            Container(
                              height: 40,
                              padding: const EdgeInsets.symmetric(
                                horizontal: 11,
                              ),
                              decoration: BoxDecoration(
                                color: scheme.surfaceContainerLowest,
                                borderRadius: BorderRadius.circular(
                                  AppTokens.radiusInput,
                                ),
                                border: Border.all(
                                  color: scheme.outlineVariant,
                                ),
                              ),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Icon(
                                    Icons.people_alt_outlined,
                                    size: 16,
                                    color: scheme.primary,
                                  ),
                                  const SizedBox(width: 6),
                                  Text(
                                    countText,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: Theme.of(context)
                                        .textTheme
                                        .labelLarge
                                        ?.copyWith(fontWeight: FontWeight.w700),
                                  ),
                                ],
                              ),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Align(
                                alignment: Alignment.centerLeft,
                                child: OutlinedButton.icon(
                                  key: const Key('contacts_date_filter_button'),
                                  onPressed: () => _showDateFilterSheet(all),
                                  style: OutlinedButton.styleFrom(
                                    minimumSize: const Size(0, 40),
                                    backgroundColor: _hasDateFilter
                                        ? scheme.primaryContainer
                                        : scheme.surfaceContainerLowest,
                                    side: BorderSide(
                                      color: _hasDateFilter
                                          ? scheme.primary
                                          : scheme.outlineVariant,
                                    ),
                                    foregroundColor: _hasDateFilter
                                        ? scheme.primary
                                        : scheme.onSurface,
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 12,
                                      vertical: 8,
                                    ),
                                  ),
                                  icon: const Icon(
                                    Icons.calendar_today_rounded,
                                    size: 15,
                                  ),
                                  label: Text(
                                    _dateFilterLabel,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            IconButton.filledTonal(
                              key: const Key('contacts_download_button'),
                              tooltip: _exporting ? 'Exporting…' : 'Download',
                              onPressed: (_exporting || contacts.isEmpty)
                                  ? null
                                  : () => _showExportSheet(
                                        contacts,
                                        scopeLabel: exportScopeLabel,
                                        dateSuffix: _dateFileSuffix,
                                        dateLabel: _hasDateFilter
                                            ? _dateFilterLabel
                                            : null,
                                      ),
                              style: IconButton.styleFrom(
                                minimumSize: const Size(40, 40),
                                fixedSize: const Size(40, 40),
                                shape: RoundedRectangleBorder(
                                  borderRadius: BorderRadius.circular(
                                    AppTokens.radiusInput,
                                  ),
                                ),
                              ),
                              icon: _exporting
                                  ? const SizedBox.square(
                                      dimension: 18,
                                      child: CircularProgressIndicator(
                                        strokeWidth: 2,
                                      ),
                                    )
                                  : const Icon(
                                      Icons.download_rounded,
                                      size: 20,
                                    ),
                            ),
                          ],
                        ),
                        if (_hasDateFilter) ...[
                          const SizedBox(height: 10),
                          Container(
                            key: const Key('contacts_selected_date_bar'),
                            padding: const EdgeInsets.all(12),
                            decoration: BoxDecoration(
                              color: scheme.primaryContainer.withValues(
                                alpha: 0.65,
                              ),
                              borderRadius: BorderRadius.circular(
                                AppTokens.radiusCard,
                              ),
                              border: Border.all(
                                color: scheme.primary.withValues(alpha: 0.35),
                              ),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Row(
                                  children: [
                                    Icon(
                                      Icons.event_available_rounded,
                                      size: 17,
                                      color: scheme.primary,
                                    ),
                                    const SizedBox(width: 6),
                                    Expanded(
                                      child: Text(
                                        'Selected Date: $_dateFilterLabel (${contacts.length})',
                                        style: Theme.of(context)
                                            .textTheme
                                            .labelLarge
                                            ?.copyWith(
                                              color: scheme.primary,
                                              fontWeight: FontWeight.w700,
                                            ),
                                      ),
                                    ),
                                    IconButton(
                                      key: const Key(
                                        'contacts_date_clear_button',
                                      ),
                                      visualDensity: VisualDensity.compact,
                                      tooltip: 'Clear date filter',
                                      onPressed: _clearDateFilter,
                                      icon: Icon(
                                        Icons.close_rounded,
                                        size: 18,
                                        color: scheme.primary,
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 8),
                                Row(
                                  children: [
                                    Expanded(
                                      child: OutlinedButton.icon(
                                        key: const Key(
                                          'contacts_date_csv_button',
                                        ),
                                        onPressed:
                                            (_exporting || contacts.isEmpty)
                                                ? null
                                                : () => _exportContacts(
                                                      contacts,
                                                      ContactExportFormat.csv,
                                                      dateSuffix:
                                                          _dateFileSuffix,
                                                      dateLabel:
                                                          _dateFilterLabel,
                                                    ),
                                        icon: const Icon(
                                          Icons.description_outlined,
                                          size: 16,
                                        ),
                                        label: const Text('Download CSV'),
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                    Expanded(
                                      child: FilledButton.icon(
                                        key: const Key(
                                          'contacts_date_excel_button',
                                        ),
                                        onPressed:
                                            (_exporting || contacts.isEmpty)
                                                ? null
                                                : () => _exportContacts(
                                                      contacts,
                                                      ContactExportFormat.excel,
                                                      dateSuffix:
                                                          _dateFileSuffix,
                                                      dateLabel:
                                                          _dateFilterLabel,
                                                    ),
                                        icon: const Icon(
                                          Icons.table_chart_outlined,
                                          size: 16,
                                        ),
                                        label: const Text('Download Excel'),
                                      ),
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
                if (contacts.isEmpty)
                  SliverFillRemaining(
                    hasScrollBody: false,
                    child: EmptyState(
                      icon: Icons.contact_page_outlined,
                      title: _hasDateFilter
                          ? 'No contacts on $_dateFilterLabel'
                          : 'No contacts found',
                      message: _hasDateFilter
                          ? 'Try picking another date or clear the date filter to see all contacts.'
                          : 'Scan a visiting card, review the extracted details, and save it to the existing customer directory.',
                      actionLabel: _hasDateFilter ? 'Clear Date Filter' : null,
                      onAction: _hasDateFilter ? _clearDateFilter : null,
                    ),
                  )
                else
                  SliverPadding(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 108),
                    sliver: SliverList.separated(
                      itemCount: contacts.length,
                      separatorBuilder: (_, __) => const SizedBox(height: 10),
                      itemBuilder: (context, index) {
                        final contact = contacts[index];
                        final customerId = _value(
                          contact,
                          ['customerId', 'customer_id'],
                        );
                        final name = _value(
                          contact,
                          ['customerName', 'customer_name', 'name'],
                          'Contact',
                        );
                        final company = _value(
                          contact,
                          ['companyName', 'company_name'],
                        );
                        final designation = _value(
                          contact,
                          ['designation', 'jobTitle'],
                        );
                        final phone = _value(
                          contact,
                          ['contactNumber', 'contact_number', 'phone'],
                        );
                        final rawDate = _value(
                          contact,
                          ['collectedDate', 'collected_date'],
                        );
                        final isoDate = _extractIsoDate(rawDate);
                        final formattedDate = _formatDateDmy(rawDate);
                        final consent = _value(
                          contact,
                          ['consentStatus', 'consent_status'],
                          'Unknown',
                        );

                        return Card(
                          child: InkWell(
                            borderRadius:
                                BorderRadius.circular(AppTokens.radiusCard),
                            onTap: () => showModalBottomSheet<void>(
                              context: context,
                              isScrollControlled: true,
                              useSafeArea: true,
                              showDragHandle: true,
                              builder: (_) => _ContactDetails(
                                contact: contact,
                                onDownload: (format) {
                                  Navigator.pop(context);
                                  _exportContacts(
                                    [contact],
                                    format,
                                    prefix:
                                        'BUSINZ_Contact_${customerId.isNotEmpty ? customerId : name}',
                                  );
                                },
                                onDelete: () {
                                  Navigator.pop(context);
                                  _confirmAndDeleteContact(contact);
                                },
                              ),
                            ),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 14,
                                vertical: 12,
                              ),
                              child: Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  CircleAvatar(
                                    backgroundColor: scheme.primaryContainer,
                                    foregroundColor: scheme.primary,
                                    child: Text(
                                      _initials(name),
                                      style: const TextStyle(
                                        fontWeight: FontWeight.w800,
                                        fontSize: 13,
                                      ),
                                    ),
                                  ),
                                  const SizedBox(width: 12),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Row(
                                          children: [
                                            Expanded(
                                              child: Text(
                                                name,
                                                maxLines: 1,
                                                overflow: TextOverflow.ellipsis,
                                                style: const TextStyle(
                                                  fontWeight: FontWeight.w700,
                                                  fontSize: 15,
                                                ),
                                              ),
                                            ),
                                            const SizedBox(width: 8),
                                            StatusPill(consent, compact: true),
                                            const SizedBox(width: 6),
                                            Tooltip(
                                              message: 'Delete contact',
                                              child: InkWell(
                                                key: Key(
                                                  'contact_card_delete_${customerId.isNotEmpty ? customerId : index}',
                                                ),
                                                borderRadius:
                                                    BorderRadius.circular(8),
                                                onTap: () =>
                                                    _confirmAndDeleteContact(
                                                  contact,
                                                ),
                                                child: Container(
                                                  padding:
                                                      const EdgeInsets.all(4),
                                                  decoration: BoxDecoration(
                                                    color: AppTokens.dangerBg,
                                                    borderRadius:
                                                        BorderRadius.circular(
                                                      8,
                                                    ),
                                                    border: Border.all(
                                                      color: const Color(
                                                        0xFFFECACA,
                                                      ),
                                                    ),
                                                  ),
                                                  child: const Icon(
                                                    Icons
                                                        .delete_outline_rounded,
                                                    size: 15,
                                                    color: AppTokens.danger,
                                                  ),
                                                ),
                                              ),
                                            ),
                                          ],
                                        ),
                                        if (customerId.isNotEmpty ||
                                            designation.isNotEmpty) ...[
                                          const SizedBox(height: 3),
                                          Text(
                                            [customerId, designation]
                                                .where((v) => v.isNotEmpty)
                                                .join(' • '),
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: Theme.of(context)
                                                .textTheme
                                                .bodySmall
                                                ?.copyWith(
                                                  color: scheme.primary,
                                                  fontWeight: FontWeight.w600,
                                                ),
                                          ),
                                        ],
                                        if (company.isNotEmpty ||
                                            phone.isNotEmpty) ...[
                                          const SizedBox(height: 4),
                                          Text(
                                            [company, phone]
                                                .where((v) => v.isNotEmpty)
                                                .join(' • '),
                                            maxLines: 2,
                                            overflow: TextOverflow.ellipsis,
                                            style: Theme.of(context)
                                                .textTheme
                                                .bodySmall,
                                          ),
                                        ],
                                        if (formattedDate.isNotEmpty &&
                                            isoDate.isNotEmpty) ...[
                                          const SizedBox(height: 6),
                                          InkWell(
                                            key: Key(
                                              'contact_card_date_${customerId.isNotEmpty ? customerId : index}',
                                            ),
                                            borderRadius:
                                                BorderRadius.circular(8),
                                            onTap: () =>
                                                _selectSingleDate(isoDate),
                                            child: Container(
                                              padding:
                                                  const EdgeInsets.symmetric(
                                                horizontal: 8,
                                                vertical: 3,
                                              ),
                                              decoration: BoxDecoration(
                                                color: (_dateFrom == isoDate &&
                                                        _dateTo == isoDate)
                                                    ? scheme.primaryContainer
                                                    : scheme.surfaceContainer,
                                                borderRadius:
                                                    BorderRadius.circular(8),
                                              ),
                                              child: Row(
                                                mainAxisSize: MainAxisSize.min,
                                                children: [
                                                  Icon(
                                                    Icons
                                                        .calendar_today_outlined,
                                                    size: 12,
                                                    color: scheme.primary,
                                                  ),
                                                  const SizedBox(width: 4),
                                                  Text(
                                                    formattedDate,
                                                    style: Theme.of(context)
                                                        .textTheme
                                                        .labelSmall
                                                        ?.copyWith(
                                                          color: scheme.primary,
                                                          fontWeight:
                                                              FontWeight.w700,
                                                        ),
                                                  ),
                                                ],
                                              ),
                                            ),
                                          ),
                                        ],
                                      ],
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        );
                      },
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

class _DateFilterSelection {
  const _DateFilterSelection({
    this.fromIso,
    this.toIso,
    this.clear = false,
    this.pickSingleCalendar = false,
    this.pickRangeCalendar = false,
  });

  final String? fromIso;
  final String? toIso;
  final bool clear;
  final bool pickSingleCalendar;
  final bool pickRangeCalendar;
}

class _ContactDateFilterSheet extends StatelessWidget {
  const _ContactDateFilterSheet({
    required this.currentFrom,
    required this.currentTo,
    required this.availableDates,
    required this.dateCounts,
  });

  final String? currentFrom;
  final String? currentTo;
  final List<String> availableDates;
  final Map<String, int> dateCounts;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final now = DateTime.now();
    final todayIso = _toIsoDate(now);
    final yesterdayIso = _toIsoDate(now.subtract(const Duration(days: 1)));
    final last7Iso = _toIsoDate(now.subtract(const Duration(days: 6)));
    final monthStartIso = _toIsoDate(DateTime(now.year, now.month, 1));

    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(20, 4, 20, 28),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  'Filter Contacts by Date',
                  style: Theme.of(context)
                      .textTheme
                      .titleLarge
                      ?.copyWith(fontWeight: FontWeight.w800),
                ),
              ),
              if (currentFrom != null || currentTo != null)
                TextButton(
                  onPressed: () => Navigator.pop(
                    context,
                    const _DateFilterSelection(clear: true),
                  ),
                  child: const Text('Clear'),
                ),
            ],
          ),
          const SizedBox(height: 4),
          Text(
            'Pick a date or range, then download CSV or Excel for that date.',
            style: Theme.of(context).textTheme.bodySmall,
          ),
          const SizedBox(height: 14),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              ActionChip(
                label: const Text('Today'),
                onPressed: () => Navigator.pop(
                  context,
                  _DateFilterSelection(fromIso: todayIso, toIso: todayIso),
                ),
              ),
              ActionChip(
                label: const Text('Yesterday'),
                onPressed: () => Navigator.pop(
                  context,
                  _DateFilterSelection(
                    fromIso: yesterdayIso,
                    toIso: yesterdayIso,
                  ),
                ),
              ),
              ActionChip(
                label: const Text('Last 7 Days'),
                onPressed: () => Navigator.pop(
                  context,
                  _DateFilterSelection(fromIso: last7Iso, toIso: todayIso),
                ),
              ),
              ActionChip(
                label: const Text('This Month'),
                onPressed: () => Navigator.pop(
                  context,
                  _DateFilterSelection(fromIso: monthStartIso, toIso: todayIso),
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          Row(
            children: [
              Expanded(
                child: FilledButton.tonalIcon(
                  key: const Key('date_sheet_pick_single'),
                  onPressed: () => Navigator.pop(
                    context,
                    const _DateFilterSelection(pickSingleCalendar: true),
                  ),
                  icon: const Icon(Icons.event_outlined, size: 18),
                  label: const Text('Pick Single Date'),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: OutlinedButton.icon(
                  key: const Key('date_sheet_pick_range'),
                  onPressed: () => Navigator.pop(
                    context,
                    const _DateFilterSelection(pickRangeCalendar: true),
                  ),
                  icon: const Icon(Icons.date_range_outlined, size: 18),
                  label: const Text('Pick Date Range'),
                ),
              ),
            ],
          ),
          if (availableDates.isNotEmpty) ...[
            const SizedBox(height: 16),
            Text(
              'Collected Dates',
              style: Theme.of(context)
                  .textTheme
                  .labelLarge
                  ?.copyWith(fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: availableDates.take(12).map((iso) {
                final selected = currentFrom == iso && currentTo == iso;
                final count = dateCounts[iso] ?? 0;
                return ChoiceChip(
                  key: Key('available_date_chip_$iso'),
                  selected: selected,
                  selectedColor: scheme.primaryContainer,
                  label: Text('${_formatDateDmy(iso)} ($count)'),
                  onSelected: (_) => Navigator.pop(
                    context,
                    _DateFilterSelection(fromIso: iso, toIso: iso),
                  ),
                );
              }).toList(growable: false),
            ),
          ],
        ],
      ),
    );
  }
}

class _ContactExportSheet extends StatelessWidget {
  const _ContactExportSheet({
    required this.count,
    required this.scopeLabel,
  });

  final int count;
  final String scopeLabel;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 4, 20, 28),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Download Contact Data',
            style: Theme.of(context)
                .textTheme
                .titleLarge
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 4),
          Text(
            '$scopeLabel • Choose file format to save to Downloads',
            style: Theme.of(context).textTheme.bodySmall,
          ),
          const SizedBox(height: 16),
          _ExportFormatTile(
            key: const Key('export_contacts_excel_option'),
            icon: Icons.table_chart_outlined,
            iconBg: AppTokens.successBg,
            iconColor: AppTokens.success,
            title: 'Download Excel (.xls)',
            subtitle:
                'Formatted spreadsheet for Excel, Google Sheets & Numbers ($count ${count == 1 ? 'row' : 'rows'})',
            onTap: () => Navigator.pop(context, ContactExportFormat.excel),
          ),
          const SizedBox(height: 10),
          _ExportFormatTile(
            key: const Key('export_contacts_csv_option'),
            icon: Icons.description_outlined,
            iconBg: scheme.primaryContainer,
            iconColor: scheme.primary,
            title: 'Download CSV (.csv)',
            subtitle:
                'Universal UTF-8 comma-separated file for CRM & spreadsheets ($count ${count == 1 ? 'row' : 'rows'})',
            onTap: () => Navigator.pop(context, ContactExportFormat.csv),
          ),
        ],
      ),
    );
  }
}

class _ExportFormatTile extends StatelessWidget {
  const _ExportFormatTile({
    super.key,
    required this.icon,
    required this.iconBg,
    required this.iconColor,
    required this.title,
    required this.subtitle,
    required this.onTap,
  });

  final IconData icon;
  final Color iconBg;
  final Color iconColor;
  final String title;
  final String subtitle;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Material(
      color: scheme.surfaceContainerLowest,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppTokens.radiusCard),
        side: BorderSide(color: scheme.outlineVariant),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(AppTokens.radiusCard),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
          child: Row(
            children: [
              Container(
                width: 44,
                height: 44,
                decoration: BoxDecoration(
                  color: iconBg,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Icon(icon, color: iconColor, size: 22),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      style: Theme.of(context)
                          .textTheme
                          .titleSmall
                          ?.copyWith(fontWeight: FontWeight.w700),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      subtitle,
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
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
      ),
    );
  }
}

class _TwoSidedCaptureResult {
  const _TwoSidedCaptureResult({
    required this.extracted,
    required this.frontImage,
    this.backImage,
    this.frontExtracted,
    this.backExtracted,
  });

  final Map<String, dynamic> extracted;
  final CardCapturedImage frontImage;
  final CardCapturedImage? backImage;
  final Map<String, dynamic>? frontExtracted;
  final Map<String, dynamic>? backExtracted;
}

Widget _renderCardImageSource(String? rawUrl, {BoxFit fit = BoxFit.contain}) {
  if (rawUrl == null || rawUrl.trim().isEmpty) {
    return const SizedBox.shrink();
  }
  final trimmed = rawUrl.trim();
  if (trimmed.startsWith('data:image/')) {
    final commaIdx = trimmed.indexOf(',');
    if (commaIdx != -1) {
      try {
        final bytes = base64Decode(trimmed.substring(commaIdx + 1));
        return Image.memory(bytes, fit: fit);
      } catch (_) {
        return const Center(child: Icon(Icons.broken_image_outlined));
      }
    }
  }
  return Image.network(
    trimmed,
    fit: fit,
    errorBuilder: (_, __, ___) =>
        const Center(child: Icon(Icons.broken_image_outlined)),
  );
}

Future<void> _showFullCardPreviewDialog(
  BuildContext context, {
  String? frontUrl,
  Uint8List? frontBytes,
  String? backUrl,
  Uint8List? backBytes,
  String initialSide = 'front',
}) async {
  var activeSide = initialSide;
  final hasFront = frontBytes != null || (frontUrl != null && frontUrl.isNotEmpty);
  final hasBack = backBytes != null || (backUrl != null && backUrl.isNotEmpty);
  if (!hasFront && !hasBack) return;
  if (activeSide == 'back' && !hasBack) activeSide = 'front';
  if (activeSide == 'front' && !hasFront) activeSide = 'back';

  await showDialog<void>(
    context: context,
    builder: (dialogCtx) => StatefulBuilder(
      builder: (ctx, setDialogState) {
        final showingBack = activeSide == 'back';
        return Dialog(
          insetPadding: const EdgeInsets.all(16),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(AppTokens.radiusDialog),
          ),
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        showingBack ? 'Card Back Preview' : 'Card Front Preview',
                        style: Theme.of(ctx)
                            .textTheme
                            .titleMedium
                            ?.copyWith(fontWeight: FontWeight.w800),
                      ),
                    ),
                    IconButton(
                      onPressed: () => Navigator.pop(dialogCtx),
                      icon: const Icon(Icons.close_rounded),
                    ),
                  ],
                ),
                if (hasFront && hasBack) ...[
                  const SizedBox(height: 6),
                  SegmentedButton<String>(
                    segments: const [
                      ButtonSegment(value: 'front', label: Text('Card Front')),
                      ButtonSegment(value: 'back', label: Text('Card Back')),
                    ],
                    selected: {activeSide},
                    onSelectionChanged: (sel) =>
                        setDialogState(() => activeSide = sel.first),
                  ),
                ],
                const SizedBox(height: 12),
                ConstrainedBox(
                  constraints: const BoxConstraints(maxHeight: 380),
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(12),
                    child: Container(
                      color: Theme.of(ctx).colorScheme.surfaceContainerLowest,
                      child: showingBack
                          ? (backBytes != null
                              ? Image.memory(backBytes, fit: BoxFit.contain)
                              : _renderCardImageSource(backUrl))
                          : (frontBytes != null
                              ? Image.memory(frontBytes, fit: BoxFit.contain)
                              : _renderCardImageSource(frontUrl)),
                    ),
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

class _TwoSidedCardCaptureSheet extends ConsumerStatefulWidget {
  const _TwoSidedCardCaptureSheet({required this.pickImage});

  final CardImagePickerFn pickImage;

  @override
  ConsumerState<_TwoSidedCardCaptureSheet> createState() =>
      _TwoSidedCardCaptureSheetState();
}

class _TwoSidedCardCaptureSheetState
    extends ConsumerState<_TwoSidedCardCaptureSheet> {
  CardCapturedImage? _front;
  CardCapturedImage? _back;
  Map<String, dynamic>? _frontExtracted;
  Map<String, dynamic>? _backExtracted;
  String? _frontError;
  String? _backError;
  String? _generalError;
  bool _extracting = false;
  String? _retryingSide;
  int _extractRequestId = 0;

  Future<void> _captureSide(String side, ImageSource source) async {
    try {
      final captured = await widget.pickImage(source, side);
      if (captured == null || !mounted) return;
      setState(() {
        // Invalidate any in-flight OCR so stale responses cannot overwrite the new image
        _extractRequestId += 1;
        _extracting = false;
        _retryingSide = null;
        _generalError = null;
        if (side == 'front') {
          _front = captured;
          _frontExtracted = null;
          _frontError = null;
        } else {
          _back = captured;
          _backExtracted = null;
          _backError = null;
        }
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        final msg = error.toString().replaceFirst('Bad state: ', '');
        if (side == 'front') {
          _frontError = msg;
        } else {
          _backError = msg;
        }
      });
    }
  }

  void _removeBack() {
    setState(() {
      _extractRequestId += 1;
      _extracting = false;
      _retryingSide = null;
      _back = null;
      _backExtracted = null;
      _backError = null;
      _generalError = null;
    });
  }

  Future<void> _extract() async {
    if (_front == null || _extracting) return;
    final reqId = ++_extractRequestId;
    setState(() {
      _extracting = true;
      _retryingSide = null;
      _frontError = null;
      _backError = null;
      _generalError = null;
    });

    try {
      final response =
          await ref.read(hrmsRepositoryProvider).scanContactCard(
                _front!.base64Data,
                _front!.mimeType,
                backImageBase64: _back?.base64Data,
                backMimeType: _back?.mimeType,
                side: _back != null ? 'both' : 'front',
              );
      if (!mounted || reqId != _extractRequestId) return;

      final sideResults = response['sideResults'] is Map
          ? Map<String, dynamic>.from(response['sideResults'] as Map)
          : const <String, dynamic>{};
      final frontSR = sideResults['front'] is Map
          ? Map<String, dynamic>.from(sideResults['front'] as Map)
          : null;
      final backSR = sideResults['back'] is Map
          ? Map<String, dynamic>.from(sideResults['back'] as Map)
          : null;

      final fFailed = frontSR != null && frontSR['status'] == 'failed';
      final bFailed = backSR != null && backSR['status'] == 'failed';

      final fExt = !fFailed
          ? (frontSR?['extracted'] is Map
              ? Map<String, dynamic>.from(frontSR!['extracted'] as Map)
              : (_back == null ? response : null))
          : null;
      final bExt = !bFailed && _back != null
          ? (backSR?['extracted'] is Map
              ? Map<String, dynamic>.from(backSR!['extracted'] as Map)
              : null)
          : null;

      _frontExtracted = fExt;
      _backExtracted = bExt;

      if (fFailed || bFailed) {
        setState(() {
          _extracting = false;
          _frontError = fFailed
              ? (frontSR['error']?.toString() ?? 'Card Front failed to extract.')
              : null;
          _backError = bFailed
              ? (backSR['error']?.toString() ?? 'Card Back failed to extract.')
              : null;
        });
        return;
      }

      Navigator.pop(
        context,
        _TwoSidedCaptureResult(
          extracted: response,
          frontImage: _front!,
          backImage: _back,
          frontExtracted: _frontExtracted,
          backExtracted: _backExtracted,
        ),
      );
    } catch (error) {
      if (!mounted || reqId != _extractRequestId) return;
      setState(() {
        _extracting = false;
        _generalError = error.toString();
      });
    }
  }

  Future<void> _retryFailedSide(String side) async {
    final img = side == 'front' ? _front : _back;
    if (img == null || _extracting) return;
    final reqId = ++_extractRequestId;
    setState(() {
      _extracting = true;
      _retryingSide = side;
      _generalError = null;
      if (side == 'front') {
        _frontError = null;
      } else {
        _backError = null;
      }
    });

    try {
      final response =
          await ref.read(hrmsRepositoryProvider).scanContactCard(
                side == 'front' ? img.base64Data : '',
                side == 'front' ? img.mimeType : 'image/jpeg',
                backImageBase64: side == 'back' ? img.base64Data : null,
                backMimeType: side == 'back' ? img.mimeType : null,
                side: side,
              );
      if (!mounted || reqId != _extractRequestId) return;

      final sideResults = response['sideResults'] is Map
          ? Map<String, dynamic>.from(response['sideResults'] as Map)
          : const <String, dynamic>{};
      final sr = sideResults[side] is Map
          ? Map<String, dynamic>.from(sideResults[side] as Map)
          : null;
      final failed = sr != null && sr['status'] == 'failed';

      if (failed) {
        setState(() {
          _extracting = false;
          _retryingSide = null;
          final msg = sr['error']?.toString() ?? 'Extraction failed.';
          if (side == 'front') {
            _frontError = msg;
          } else {
            _backError = msg;
          }
        });
        return;
      }

      final extractedSide = sr?['extracted'] is Map
          ? Map<String, dynamic>.from(sr!['extracted'] as Map)
          : response;
      if (side == 'front') {
        _frontExtracted = extractedSide;
      } else {
        _backExtracted = extractedSide;
      }

      final merged = mergeTwoSidedCardMaps(
        _frontExtracted,
        _backExtracted,
        frontAttempted: _front != null,
        backAttempted: _back != null,
        frontError: _frontError,
        backError: _backError,
      );

      if (_frontError != null || _backError != null) {
        setState(() {
          _extracting = false;
          _retryingSide = null;
        });
        return;
      }

      Navigator.pop(
        context,
        _TwoSidedCaptureResult(
          extracted: merged,
          frontImage: _front!,
          backImage: _back,
          frontExtracted: _frontExtracted,
          backExtracted: _backExtracted,
        ),
      );
    } catch (error) {
      if (!mounted || reqId != _extractRequestId) return;
      setState(() {
        _extracting = false;
        _retryingSide = null;
        if (side == 'front') {
          _frontError = error.toString();
        } else {
          _backError = error.toString();
        }
      });
    }
  }

  void _continueWithSuccessfulSide(String side) {
    if (_front == null) return;
    final merged = mergeTwoSidedCardMaps(
      side == 'front' ? _frontExtracted : null,
      side == 'back' ? _backExtracted : null,
      frontAttempted: side == 'front',
      backAttempted: side == 'back',
    );
    Navigator.pop(
      context,
      _TwoSidedCaptureResult(
        extracted: merged,
        frontImage: _front!,
        backImage: _back,
        frontExtracted: _frontExtracted,
        backExtracted: _backExtracted,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final hasPartialFrontOnly =
        _backError != null && _frontError == null && _frontExtracted != null;
    final hasPartialBackOnly =
        _frontError != null && _backError == null && _backExtracted != null;

    return ConstrainedBox(
      constraints: BoxConstraints(
        maxHeight: MediaQuery.sizeOf(context).height * 0.88,
      ),
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          16,
          4,
          16,
          MediaQuery.viewInsetsOf(context).bottom + 24,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Scan Card',
              style: Theme.of(context)
                  .textTheme
                  .titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 14),

            // FRONT (Required)
            _buildSideCard(
              context: context,
              side: 'front',
              title: 'Front',
              badge: _front == null ? 'Required' : 'Added',
              image: _front,
              errorText: _frontError,
              onCamera: () => _captureSide('front', ImageSource.camera),
              onGallery: () => _captureSide('front', ImageSource.gallery),
              onEnlarge: _front == null
                  ? null
                  : () => _showFullCardPreviewDialog(
                        context,
                        frontBytes: _front?.bytes,
                        backBytes: _back?.bytes,
                        initialSide: 'front',
                      ),
            ),
            const SizedBox(height: 12),

            // BACK (Optional)
            _buildSideCard(
              context: context,
              side: 'back',
              title: 'Back',
              badge: _back == null ? 'Optional' : 'Added',
              image: _back,
              errorText: _backError,
              isOptionalEmpty: _back == null,
              onCamera: () => _captureSide('back', ImageSource.camera),
              onGallery: () => _captureSide('back', ImageSource.gallery),
              onRemove: _back == null ? null : _removeBack,
              onEnlarge: _back == null
                  ? null
                  : () => _showFullCardPreviewDialog(
                        context,
                        frontBytes: _front?.bytes,
                        backBytes: _back?.bytes,
                        initialSide: 'back',
                      ),
            ),

            if (_frontError != null || _backError != null || _generalError != null) ...[
              const SizedBox(height: 12),
              Container(
                key: const Key('mobile_partial_failure_banner'),
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: scheme.errorContainer.withValues(alpha: 0.45),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: scheme.error.withValues(alpha: 0.5)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (_frontError != null)
                      Text(
                        'Card Front failed: $_frontError',
                        style: TextStyle(
                          color: scheme.error,
                          fontWeight: FontWeight.w700,
                          fontSize: 13,
                        ),
                      ),
                    if (_backError != null)
                      Text(
                        'Card Back failed: $_backError',
                        style: TextStyle(
                          color: scheme.error,
                          fontWeight: FontWeight.w700,
                          fontSize: 13,
                        ),
                      ),
                    if (_generalError != null)
                      Text(
                        _generalError!,
                        style: TextStyle(
                          color: scheme.error,
                          fontWeight: FontWeight.w600,
                          fontSize: 13,
                        ),
                      ),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        if (_backError != null && _back != null)
                          FilledButton.tonalIcon(
                            key: const Key('mobile_retry_back_btn'),
                            onPressed: _extracting
                                ? null
                                : () => _retryFailedSide('back'),
                            icon: const Icon(Icons.refresh_rounded, size: 16),
                            label: const Text('Retry Back Side'),
                          ),
                        if (_frontError != null && _front != null)
                          FilledButton.tonalIcon(
                            key: const Key('mobile_retry_front_btn'),
                            onPressed: _extracting
                                ? null
                                : () => _retryFailedSide('front'),
                            icon: const Icon(Icons.refresh_rounded, size: 16),
                            label: const Text('Retry Front Side'),
                          ),
                        if (hasPartialFrontOnly)
                          OutlinedButton(
                            key: const Key('mobile_continue_front_only_btn'),
                            onPressed: _extracting
                                ? null
                                : () => _continueWithSuccessfulSide('front'),
                            child: const Text('Continue with Front Only'),
                          ),
                        if (hasPartialBackOnly)
                          OutlinedButton(
                            key: const Key('mobile_continue_back_only_btn'),
                            onPressed: _extracting
                                ? null
                                : () => _continueWithSuccessfulSide('back'),
                            child: const Text('Continue with Back Only'),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
            ],

            const SizedBox(height: 16),
            FilledButton.icon(
              key: const Key('mobile_extract_contact_details_btn'),
              onPressed: (_front == null || _extracting) ? null : _extract,
              icon: _extracting
                  ? const SizedBox.square(
                      dimension: 18,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Icon(Icons.auto_awesome_outlined),
              label: Text(
                _extracting
                    ? (_retryingSide != null
                        ? 'Retrying ${_retryingSide == 'back' ? 'Back' : 'Front'}…'
                        : 'Extracting…')
                    : (_back != null
                        ? 'Extract Front & Back'
                        : 'Extract Details'),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildSideCard({
    required BuildContext context,
    required String side,
    required String title,
    required String badge,
    required CardCapturedImage? image,
    required String? errorText,
    required VoidCallback onCamera,
    required VoidCallback onGallery,
    VoidCallback? onRemove,
    VoidCallback? onEnlarge,
    bool isOptionalEmpty = false,
  }) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      key: Key('mobile_card_${side}_slot'),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: errorText != null
            ? scheme.errorContainer.withValues(alpha: 0.25)
            : isOptionalEmpty
                ? scheme.surface
                : scheme.surfaceContainerLowest,
        borderRadius: BorderRadius.circular(AppTokens.radiusCard),
        border: Border.all(
          color: errorText != null
              ? scheme.error
              : image != null
                  ? scheme.primary.withValues(alpha: 0.5)
                  : scheme.outlineVariant,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  title,
                  style: Theme.of(context)
                      .textTheme
                      .titleSmall
                      ?.copyWith(fontWeight: FontWeight.w800),
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: image != null
                      ? scheme.primaryContainer
                      : scheme.surfaceContainer,
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  badge,
                  style: Theme.of(context).textTheme.labelSmall?.copyWith(
                        color: image != null
                            ? scheme.primary
                            : scheme.onSurfaceVariant,
                        fontWeight: FontWeight.w700,
                      ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          if (image != null) ...[
            GestureDetector(
              onTap: onEnlarge,
              child: ClipRRect(
                borderRadius: BorderRadius.circular(10),
                child: Container(
                  height: 120,
                  color: scheme.surfaceContainer,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      Image.memory(
                        image.bytes,
                        key: Key('mobile_card_${side}_preview'),
                        fit: BoxFit.contain,
                      ),
                      Positioned(
                        right: 6,
                        bottom: 6,
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                              horizontal: 8, vertical: 4),
                          decoration: BoxDecoration(
                            color: Colors.black54,
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: const Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(Icons.zoom_in,
                                  size: 14, color: Colors.white),
                              SizedBox(width: 4),
                              Text(
                                'Preview',
                                style: TextStyle(
                                  color: Colors.white,
                                  fontSize: 11,
                                  fontWeight: FontWeight.w600,
                                ),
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
            const SizedBox(height: 10),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                OutlinedButton.icon(
                  key: Key('mobile_retake_${side}_btn'),
                  onPressed: _extracting ? null : onCamera,
                  icon: const Icon(Icons.camera_alt_outlined, size: 16),
                  label: const Text('Retake'),
                ),
                OutlinedButton.icon(
                  key: Key('mobile_replace_${side}_btn'),
                  onPressed: _extracting ? null : onGallery,
                  icon: const Icon(Icons.photo_library_outlined, size: 16),
                  label: const Text('Replace'),
                ),
                if (onRemove != null)
                  TextButton.icon(
                    key: Key('mobile_remove_${side}_btn'),
                    onPressed: _extracting ? null : onRemove,
                    style: TextButton.styleFrom(foregroundColor: scheme.error),
                    icon: const Icon(Icons.delete_outline_rounded, size: 16),
                    label: const Text('Remove'),
                  ),
              ],
            ),
          ] else ...[
            Row(
              children: [
                Expanded(
                  child: FilledButton.tonalIcon(
                    key: Key('mobile_${side}_camera_btn'),
                    onPressed: _extracting ? null : onCamera,
                    icon: const Icon(Icons.camera_alt_outlined, size: 17),
                    label: const Text(
                      'Camera',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: OutlinedButton.icon(
                    key: Key('mobile_${side}_gallery_btn'),
                    onPressed: _extracting ? null : onGallery,
                    icon: const Icon(Icons.photo_library_outlined, size: 17),
                    label: const Text(
                      'Gallery',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

class _ContactReviewForm extends ConsumerStatefulWidget {
  const _ContactReviewForm({
    required this.extracted,
    required this.frontImage,
    required this.pickImage,
    required this.scanIdempotencyKey,
    this.backImage,
    this.frontExtracted,
    this.backExtracted,
  });

  final Map<String, dynamic> extracted;
  final CardCapturedImage frontImage;
  final CardCapturedImage? backImage;
  final Map<String, dynamic>? frontExtracted;
  final Map<String, dynamic>? backExtracted;
  final CardImagePickerFn pickImage;
  final String scanIdempotencyKey;

  @override
  ConsumerState<_ContactReviewForm> createState() => _ContactReviewFormState();
}

class _ContactReviewFormState extends ConsumerState<_ContactReviewForm> {
  final _key = GlobalKey<FormState>();
  late final TextEditingController _name;
  late final TextEditingController _company;
  late final TextEditingController _designation;
  late final TextEditingController _phone;
  late final TextEditingController _altPhone;
  late final TextEditingController _email;
  late final TextEditingController _website;
  late final TextEditingController _address;

  late Map<String, dynamic> _extracted;
  late CardCapturedImage _frontImage;
  CardCapturedImage? _backImage;
  Map<String, dynamic>? _frontExtracted;
  Map<String, dynamic>? _backExtracted;

  final Set<String> _userEditedFields = <String>{};
  List<CardFieldConflict> _conflicts = const [];
  List<String> _detectedPhones = const [];
  List<String> _detectedEmails = const [];
  List<String> _additionalAddresses = const [];

  String _consent = 'Unknown';
  bool _saving = false;
  bool _reExtracting = false;
  int _reExtractReqId = 0;
  String? _error;

  @override
  void initState() {
    super.initState();
    _extracted = Map<String, dynamic>.from(widget.extracted);
    _frontImage = widget.frontImage;
    _backImage = widget.backImage;
    _frontExtracted = widget.frontExtracted;
    _backExtracted = widget.backExtracted;

    final phones = _extractList(_extracted, ['phone_numbers', 'phones']);
    final emails = _extractList(_extracted, ['emails']);
    _detectedPhones = phones;
    _detectedEmails = emails;
    _additionalAddresses = _extractList(_extracted, ['additionalAddresses']);

    _name = TextEditingController(
      text: _value(_extracted, ['customerName', 'person_name', 'name']),
    );
    _company = TextEditingController(
      text: _value(_extracted, ['companyName', 'company_name']),
    );
    _designation = TextEditingController(
      text: _value(_extracted, ['designation', 'jobTitle']),
    );
    _phone = TextEditingController(
      text: _value(
        _extracted,
        ['contactNumber', 'phone', 'phoneNumber'],
        phones.isNotEmpty ? phones.first : '',
      ),
    );
    _altPhone = TextEditingController(
      text: _value(
        _extracted,
        ['alternateContactNumber', 'alternate_contact_number'],
        phones.length > 1 ? phones[1] : '',
      ),
    );
    _email = TextEditingController(
      text: _value(
        _extracted,
        ['email'],
        emails.isNotEmpty ? emails.first : '',
      ),
    );
    _website = TextEditingController(text: _value(_extracted, ['website']));
    _address = TextEditingController(text: _value(_extracted, ['address']));

    _conflicts = extractConflictsWithManualEdits(
      currentValues: _currentFieldMap(),
      userEditedFields: _userEditedFields,
      merged: _extracted,
    );
  }

  Map<String, String> _currentFieldMap() => {
        'customerName': _name.text,
        'companyName': _company.text,
        'designation': _designation.text,
        'website': _website.text,
        'address': _address.text,
      };

  List<String> _extractList(Map<String, dynamic> map, List<String> keys) {
    for (final k in keys) {
      final v = map[k];
      if (v is List) {
        return v
            .map((e) => e?.toString().trim() ?? '')
            .where((e) => e.isNotEmpty)
            .toList(growable: false);
      }
    }
    return const [];
  }

  void _applyMergedUpdate(
    Map<String, dynamic> merged, {
    bool clearUneditedMissing = false,
  }) {
    _extracted = merged;
    _detectedPhones = _extractList(merged, ['phone_numbers', 'phones']);
    _detectedEmails = _extractList(merged, ['emails']);
    _additionalAddresses = _extractList(merged, ['additionalAddresses']);

    void applyIfUnedited(
      String field,
      TextEditingController ctrl,
      String nextVal,
    ) {
      if (_userEditedFields.contains(field)) return;
      if (nextVal.isNotEmpty) {
        ctrl.text = nextVal;
      } else if (clearUneditedMissing) {
        ctrl.text = '';
      }
    }

    applyIfUnedited(
      'customerName',
      _name,
      _value(merged, ['customerName', 'person_name', 'name']),
    );
    applyIfUnedited(
      'companyName',
      _company,
      _value(merged, ['companyName', 'company_name']),
    );
    applyIfUnedited(
      'designation',
      _designation,
      _value(merged, ['designation', 'jobTitle']),
    );
    applyIfUnedited(
      'contactNumber',
      _phone,
      _value(
        merged,
        ['contactNumber', 'phone', 'phoneNumber'],
        _detectedPhones.isNotEmpty ? _detectedPhones.first : '',
      ),
    );
    applyIfUnedited(
      'alternateContactNumber',
      _altPhone,
      _value(
        merged,
        ['alternateContactNumber', 'alternate_contact_number'],
        _detectedPhones.length > 1 ? _detectedPhones[1] : '',
      ),
    );
    applyIfUnedited(
      'email',
      _email,
      _value(
        merged,
        ['email'],
        _detectedEmails.isNotEmpty ? _detectedEmails.first : '',
      ),
    );
    applyIfUnedited('website', _website, _value(merged, ['website']));
    applyIfUnedited('address', _address, _value(merged, ['address']));

    _conflicts = extractConflictsWithManualEdits(
      currentValues: _currentFieldMap(),
      userEditedFields: _userEditedFields,
      merged: merged,
    );
  }

  Future<void> _updateCardSideDuringReview(
    String side,
    ImageSource source,
  ) async {
    try {
      final captured = await widget.pickImage(source, side);
      if (captured == null || !mounted) return;
      final reqId = ++_reExtractReqId;
      setState(() {
        _reExtracting = true;
        _error = null;
        if (side == 'front') {
          _frontImage = captured;
        } else {
          _backImage = captured;
        }
      });

      final singleRes =
          await ref.read(hrmsRepositoryProvider).scanContactCard(
                side == 'front' ? captured.base64Data : '',
                side == 'front' ? captured.mimeType : 'image/jpeg',
                backImageBase64: side == 'back' ? captured.base64Data : null,
                backMimeType: side == 'back' ? captured.mimeType : null,
                side: side,
              );
      if (!mounted || reqId != _reExtractReqId) return;

      final sideResults = singleRes['sideResults'] is Map
          ? Map<String, dynamic>.from(singleRes['sideResults'] as Map)
          : const <String, dynamic>{};
      final sr = sideResults[side] is Map
          ? Map<String, dynamic>.from(sideResults[side] as Map)
          : null;
      final failed = sr != null && sr['status'] == 'failed';
      if (failed) {
        setState(() {
          _reExtracting = false;
          _error =
              'Card ${side == 'back' ? 'Back' : 'Front'} failed: ${sr['error'] ?? 'extraction error'}';
        });
        return;
      }

      final extractedSide = sr?['extracted'] is Map
          ? Map<String, dynamic>.from(sr!['extracted'] as Map)
          : singleRes;
      if (side == 'front') {
        _frontExtracted = extractedSide;
      } else {
        _backExtracted = extractedSide;
      }

      final merged = mergeTwoSidedCardMaps(
        _frontExtracted,
        _backExtracted,
        frontAttempted: true,
        backAttempted: _backImage != null,
      );
      setState(() {
        _reExtracting = false;
        _applyMergedUpdate(merged);
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _reExtracting = false;
        _error = err.toString();
      });
    }
  }

  void _removeBackDuringReview() {
    _reExtractReqId += 1;
    setState(() {
      _reExtracting = false;
      _backImage = null;
      _backExtracted = null;
      if (_frontExtracted != null) {
        final frontOnly = mergeTwoSidedCardMaps(
          _frontExtracted,
          null,
          frontAttempted: true,
          backAttempted: false,
        );
        _applyMergedUpdate(frontOnly, clearUneditedMissing: true);
      }
    });
  }

  void _resolveConflict(
    CardFieldConflict conflict,
    String chosenValue,
    String choiceKind,
  ) {
    final map = <String, TextEditingController>{
      'customerName': _name,
      'companyName': _company,
      'designation': _designation,
      'website': _website,
      'address': _address,
    };
    final ctrl = map[conflict.field];
    if (ctrl != null) {
      ctrl.text = chosenValue;
      _userEditedFields.add(conflict.field);
    }
    setState(() {
      if (conflict.field == 'address') {
        if (choiceKind == 'combined') {
          _additionalAddresses = const [];
        } else if (choiceKind == 'front' && conflict.backValue.isNotEmpty) {
          _additionalAddresses = [conflict.backValue];
        } else if (choiceKind == 'back' && conflict.frontValue.isNotEmpty) {
          _additionalAddresses = [conflict.frontValue];
        }
      }
      _conflicts = _conflicts
          .where((c) => c.field != conflict.field)
          .toList(growable: false);
    });
  }

  @override
  void dispose() {
    for (final controller in [
      _name,
      _company,
      _designation,
      _phone,
      _altPhone,
      _email,
      _website,
      _address,
    ]) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    if (_saving) return;
    if (!(_key.currentState?.validate() ?? false)) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final duplicateResponse = await ref
          .read(hrmsRepositoryProvider)
          .checkCustomerDuplicate(_phone.text.trim());
      final duplicateData = duplicateResponse['data'];
      final isDuplicate =
          duplicateData is Map && duplicateData['isDuplicate'] == true;
      if (isDuplicate) {
        final existing = duplicateData['existingCustomer'];
        final existingName = existing is Map
            ? _value(Map<String, dynamic>.from(existing),
                ['customerName', 'name'], 'an existing contact')
            : 'an existing contact';
        throw StateError('This phone number already belongs to $existingName.');
      }

      final usedKeys = <String>{
        if (_phone.text.trim().isNotEmpty) canonicalPhoneKey(_phone.text.trim()),
        if (_altPhone.text.trim().isNotEmpty)
          canonicalPhoneKey(_altPhone.text.trim()),
      };
      final extraPhones = _detectedPhones
          .where((p) => !usedKeys.contains(canonicalPhoneKey(p)))
          .toList(growable: false);
      final primaryEmailLower = _email.text.trim().toLowerCase();
      final extraEmails = _detectedEmails
          .where((em) => em.toLowerCase() != primaryEmailLower)
          .toList(growable: false);
      final cardSides = <String>[
        'front',
        if (_backImage != null) 'back',
      ];

      final payload = <String, dynamic>{
        'customerName': _name.text.trim(),
        'companyName': _company.text.trim(),
        'designation': _designation.text.trim(),
        'contactNumber': _phone.text.trim(),
        if (_altPhone.text.trim().isNotEmpty)
          'alternateContactNumber': _altPhone.text.trim(),
        'email': _email.text.trim(),
        'website': _website.text.trim(),
        'address': _address.text.trim(),
        'visitingCardUrl': _frontImage.dataUrl,
        if (_backImage != null) 'visitingCardBackUrl': _backImage!.dataUrl,
        'additionalContactDetails': {
          if (extraPhones.isNotEmpty) 'extraPhones': extraPhones,
          if (extraEmails.isNotEmpty) 'extraEmails': extraEmails,
          if (_additionalAddresses.isNotEmpty)
            'additionalAddresses': _additionalAddresses,
          'cardSidesCaptured': cardSides,
        },
        'scanIdempotencyKey': widget.scanIdempotencyKey,
        'consentStatus': _consent,
      };
      final response =
          await ref.read(hrmsRepositoryProvider).saveCustomer(payload);
      final savedData = response['data'];
      final resultContact = savedData is Map
          ? Map<String, dynamic>.from(savedData)
          : Map<String, dynamic>.from(payload);
      if (mounted) Navigator.pop(context, resultContact);
    } catch (error) {
      if (mounted) setState(() => _error = error.toString());
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final needsReview = _extracted['review_required_fields'];

    return FractionallySizedBox(
      heightFactor: .95,
      child: Padding(
        padding: EdgeInsets.fromLTRB(
          16,
          4,
          16,
          MediaQuery.viewInsetsOf(context).bottom + 24,
        ),
        child: SingleChildScrollView(
          child: Form(
            key: _key,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Review scanned contact',
                  style: Theme.of(context)
                      .textTheme
                      .headlineSmall
                      ?.copyWith(fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 4),
                Text(
                  _backImage != null
                      ? 'Combined from Card Front & Back. Confirm every field before saving.'
                      : 'OCR can make mistakes. Confirm every field before saving.',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 12),

                // Compact Front & Back Previews visible during review (tap to enlarge)
                Row(
                  children: [
                    Expanded(
                      child: _reviewThumb(
                        context: context,
                        label: 'Card Front',
                        image: _frontImage,
                        onTap: () => _showFullCardPreviewDialog(
                          context,
                          frontBytes: _frontImage.bytes,
                          backBytes: _backImage?.bytes,
                          initialSide: 'front',
                        ),
                        onReplace: () => _updateCardSideDuringReview(
                            'front', ImageSource.gallery),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: _backImage != null
                          ? _reviewThumb(
                              context: context,
                              label: 'Card Back',
                              image: _backImage!,
                              onTap: () => _showFullCardPreviewDialog(
                                context,
                                frontBytes: _frontImage.bytes,
                                backBytes: _backImage?.bytes,
                                initialSide: 'back',
                              ),
                              onReplace: () => _updateCardSideDuringReview(
                                  'back', ImageSource.gallery),
                              onRemove: _removeBackDuringReview,
                            )
                          : OutlinedButton.icon(
                              key: const Key('mobile_review_add_back_btn'),
                              onPressed: (_saving || _reExtracting)
                                  ? null
                                  : () => _updateCardSideDuringReview(
                                      'back', ImageSource.gallery),
                              style: OutlinedButton.styleFrom(
                                minimumSize: const Size(0, 74),
                              ),
                              icon: const Icon(Icons.add_a_photo_outlined,
                                  size: 18),
                              label: const Text(
                                'Add Back Side',
                                textAlign: TextAlign.center,
                              ),
                            ),
                    ),
                  ],
                ),

                if (_reExtracting) ...[
                  const SizedBox(height: 10),
                  const LinearProgressIndicator(),
                ],

                if (_conflicts.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  Container(
                    key: const Key('mobile_conflicts_summary'),
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: const Color(0xFFFFFBEB),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: const Color(0xFFFCD34D)),
                    ),
                    child: Text(
                      '${_conflicts.length} ${_conflicts.length == 1 ? 'conflict' : 'conflicts'} found between Card Front and Card Back (${_conflicts.map((c) => c.label).join(', ')}). Select the correct value below.',
                      style: const TextStyle(
                        color: Color(0xFF92400E),
                        fontSize: 12.5,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ] else if (needsReview is List && needsReview.isNotEmpty) ...[
                  const SizedBox(height: 10),
                  Text(
                    'Needs review: ${needsReview.join(', ')}',
                    style: TextStyle(
                      color: scheme.error,
                      fontWeight: FontWeight.w600,
                      fontSize: 12.5,
                    ),
                  ),
                ],

                const SizedBox(height: 14),
                _field(_name, 'Name', fieldKey: 'customerName', required: true),
                _conflictChips('customerName'),
                _field(_company, 'Company', fieldKey: 'companyName'),
                _conflictChips('companyName'),
                _field(_designation, 'Designation', fieldKey: 'designation'),
                _conflictChips('designation'),

                if (_detectedPhones.length > 1) ...[
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: _detectedPhones.map((ph) {
                        final selected = _phone.text.trim() == ph;
                        return ChoiceChip(
                          selected: selected,
                          label: Text(ph, style: const TextStyle(fontSize: 12)),
                          onSelected: (_) {
                            setState(() {
                              _phone.text = ph;
                              _userEditedFields.add('contactNumber');
                              final alt = _detectedPhones.firstWhere(
                                (p) => p != ph,
                                orElse: () => '',
                              );
                              if (alt.isNotEmpty) {
                                _altPhone.text = alt;
                                _userEditedFields.add('alternateContactNumber');
                              }
                            });
                          },
                        );
                      }).toList(growable: false),
                    ),
                  ),
                ],
                _field(
                  _phone,
                  'Phone number',
                  fieldKey: 'contactNumber',
                  required: true,
                  keyboard: TextInputType.phone,
                ),
                _field(
                  _altPhone,
                  'Alternate / Office phone',
                  fieldKey: 'alternateContactNumber',
                  keyboard: TextInputType.phone,
                ),

                if (_detectedEmails.length > 1) ...[
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: _detectedEmails.map((em) {
                        final selected = _email.text.trim().toLowerCase() ==
                            em.toLowerCase();
                        return ChoiceChip(
                          selected: selected,
                          label: Text(em, style: const TextStyle(fontSize: 12)),
                          onSelected: (_) {
                            setState(() {
                              _email.text = em;
                              _userEditedFields.add('email');
                            });
                          },
                        );
                      }).toList(growable: false),
                    ),
                  ),
                ],
                _field(
                  _email,
                  'Email',
                  fieldKey: 'email',
                  keyboard: TextInputType.emailAddress,
                ),
                _field(
                  _website,
                  'Website',
                  fieldKey: 'website',
                  keyboard: TextInputType.url,
                ),
                _conflictChips('website'),
                _field(_address, 'Address', fieldKey: 'address', lines: 3),
                _conflictChips('address'),
                if (_additionalAddresses.isNotEmpty &&
                    !_conflicts.any((c) => c.field == 'address')) ...[
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Text(
                      'Additional address (saved): ${_additionalAddresses.join(' | ')}',
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ),
                ],

                DropdownButtonFormField<String>(
                  initialValue: _consent,
                  decoration:
                      const InputDecoration(labelText: 'WhatsApp consent'),
                  items: ['Unknown', 'Opted In', 'Not Opted In']
                      .map((v) => DropdownMenuItem(value: v, child: Text(v)))
                      .toList(),
                  onChanged: _saving
                      ? null
                      : (value) => setState(() => _consent = value!),
                ),
                if (_error != null) ...[
                  const SizedBox(height: 12),
                  Text(_error!, style: TextStyle(color: scheme.error)),
                ],
                const SizedBox(height: 18),
                FilledButton.icon(
                  key: const Key('mobile_save_contact_btn'),
                  onPressed: (_saving || _reExtracting) ? null : _save,
                  icon: _saving
                      ? const SizedBox.square(
                          dimension: 18,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.white,
                          ),
                        )
                      : const Icon(Icons.save_outlined),
                  label: Text(_saving ? 'Saving…' : 'Check duplicate & save'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _reviewThumb({
    required BuildContext context,
    required String label,
    required CardCapturedImage image,
    required VoidCallback onTap,
    required VoidCallback onReplace,
    VoidCallback? onRemove,
  }) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.all(6),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerLowest,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: scheme.outlineVariant),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  label,
                  style: Theme.of(context)
                      .textTheme
                      .labelSmall
                      ?.copyWith(fontWeight: FontWeight.w700),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              InkWell(
                onTap: (_saving || _reExtracting) ? null : onReplace,
                child: Icon(Icons.refresh_rounded,
                    size: 16, color: scheme.primary),
              ),
              if (onRemove != null) ...[
                const SizedBox(width: 6),
                InkWell(
                  key: const Key('mobile_review_remove_back_btn'),
                  onTap: (_saving || _reExtracting) ? null : onRemove,
                  child: Icon(Icons.close_rounded,
                      size: 16, color: scheme.error),
                ),
              ],
            ],
          ),
          const SizedBox(height: 4),
          GestureDetector(
            onTap: onTap,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(6),
              child: SizedBox(
                height: 54,
                child: Image.memory(image.bytes, fit: BoxFit.contain),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _conflictChips(String field) {
    final matches = _conflicts.where((c) => c.field == field).toList();
    if (matches.isEmpty) return const SizedBox.shrink();
    final c = matches.first;
    return Container(
      key: Key('mobile_conflict_$field'),
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: const Color(0xFFFFFBEB),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: const Color(0xFFFCD34D)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            c.reason,
            style: const TextStyle(
              color: Color(0xFF92400E),
              fontSize: 12,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 6),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              if (c.manualValue != null && c.manualValue!.isNotEmpty)
                ActionChip(
                  label: Text('Keep mine: ${c.manualValue}',
                      style: const TextStyle(fontSize: 12)),
                  onPressed: () =>
                      _resolveConflict(c, c.manualValue!, 'manual'),
                ),
              if (c.frontValue.isNotEmpty)
                ActionChip(
                  label: Text('Front: ${c.frontValue}',
                      style: const TextStyle(fontSize: 12)),
                  onPressed: () => _resolveConflict(c, c.frontValue, 'front'),
                ),
              if (c.backValue.isNotEmpty)
                ActionChip(
                  label: Text('Back: ${c.backValue}',
                      style: const TextStyle(fontSize: 12)),
                  onPressed: () => _resolveConflict(c, c.backValue, 'back'),
                ),
              if (c.combinedValue != null && c.combinedValue!.isNotEmpty)
                ActionChip(
                  label: const Text('Combine Both',
                      style: TextStyle(fontSize: 12)),
                  onPressed: () =>
                      _resolveConflict(c, c.combinedValue!, 'combined'),
                ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _field(
    TextEditingController controller,
    String label, {
    required String fieldKey,
    bool required = false,
    TextInputType? keyboard,
    int lines = 1,
  }) =>
      Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: TextFormField(
          key: Key('mobile_review_field_$fieldKey'),
          controller: controller,
          enabled: !_saving,
          keyboardType: keyboard,
          minLines: lines,
          maxLines: lines,
          onChanged: (_) => _userEditedFields.add(fieldKey),
          decoration: InputDecoration(labelText: label),
          validator: required
              ? (value) => value == null || value.trim().isEmpty
                  ? '$label is required'
                  : null
              : null,
        ),
      );
}

class _ContactDetails extends StatelessWidget {
  const _ContactDetails({
    required this.contact,
    required this.onDownload,
    this.onDelete,
  });

  final Map<String, dynamic> contact;
  final ValueChanged<ContactExportFormat> onDownload;
  final VoidCallback? onDelete;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final name = _value(
      contact,
      ['customerName', 'customer_name', 'name'],
      'Contact',
    );
    final customerId = _value(contact, ['customerId', 'customer_id']);
    final company =
        _value(contact, ['companyName', 'company_name'], 'No company');
    final designation = _value(contact, ['designation', 'jobTitle']);
    final phone = _value(
      contact,
      ['contactNumber', 'contact_number', 'phone'],
      'No phone',
    );
    final altPhone = _value(
      contact,
      ['alternateContactNumber', 'alternate_contact_number'],
    );
    final email = _value(contact, ['email'], 'No email');
    final website = _value(contact, ['website']);
    final address = _value(contact, ['address'], 'No address');
    final frontCardUrl =
        _value(contact, ['visitingCardUrl', 'visiting_card_url']);
    final backCardUrl =
        _value(contact, ['visitingCardBackUrl', 'visiting_card_back_url']);
    final rawAdditional = contact['additionalContactDetails'] ??
        contact['additional_contact_details'];
    final additionalMap = rawAdditional is Map
        ? Map<String, dynamic>.from(rawAdditional)
        : const <String, dynamic>{};
    final extraPhones = (additionalMap['extraPhones'] is List)
        ? (additionalMap['extraPhones'] as List)
            .map((e) => e.toString())
            .where((e) => e.isNotEmpty)
            .toList(growable: false)
        : const <String>[];
    final extraEmails = (additionalMap['extraEmails'] is List)
        ? (additionalMap['extraEmails'] as List)
            .map((e) => e.toString())
            .where((e) => e.isNotEmpty)
            .toList(growable: false)
        : const <String>[];
    final extraAddresses = (additionalMap['additionalAddresses'] is List)
        ? (additionalMap['additionalAddresses'] as List)
            .map((e) => e.toString())
            .where((e) => e.isNotEmpty)
            .toList(growable: false)
        : const <String>[];

    final collectedBy =
        _value(contact, ['collectedByName', 'collected_by_name']);
    final collectedDate =
        _formatDateDmy(_value(contact, ['collectedDate', 'collected_date']));
    final consent =
        _value(contact, ['consentStatus', 'consent_status'], 'Unknown');

    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              CircleAvatar(
                radius: 22,
                backgroundColor: scheme.primaryContainer,
                foregroundColor: scheme.primary,
                child: Text(
                  _initials(name),
                  style: const TextStyle(fontWeight: FontWeight.w800),
                ),
              ),
              const SizedBox(width: 12),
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
                    if (customerId.isNotEmpty)
                      Text(
                        customerId,
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(
                              color: scheme.primary,
                              fontWeight: FontWeight.w700,
                            ),
                      ),
                  ],
                ),
              ),
              StatusPill(consent),
            ],
          ),
          if (frontCardUrl.isNotEmpty || backCardUrl.isNotEmpty) ...[
            const SizedBox(height: 14),
            Row(
              children: [
                if (frontCardUrl.isNotEmpty)
                  Expanded(
                    child: GestureDetector(
                      onTap: () => _showFullCardPreviewDialog(
                        context,
                        frontUrl: frontCardUrl,
                        backUrl: backCardUrl,
                        initialSide: 'front',
                      ),
                      child: Container(
                        padding: const EdgeInsets.all(6),
                        decoration: BoxDecoration(
                          color: scheme.surfaceContainerLowest,
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: scheme.outlineVariant),
                        ),
                        child: Column(
                          children: [
                            Text(
                              'Card Front',
                              style: Theme.of(context)
                                  .textTheme
                                  .labelSmall
                                  ?.copyWith(fontWeight: FontWeight.w700),
                            ),
                            const SizedBox(height: 4),
                            SizedBox(
                              height: 76,
                              child: _renderCardImageSource(frontCardUrl),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                if (frontCardUrl.isNotEmpty && backCardUrl.isNotEmpty)
                  const SizedBox(width: 10),
                if (backCardUrl.isNotEmpty)
                  Expanded(
                    child: GestureDetector(
                      onTap: () => _showFullCardPreviewDialog(
                        context,
                        frontUrl: frontCardUrl,
                        backUrl: backCardUrl,
                        initialSide: 'back',
                      ),
                      child: Container(
                        padding: const EdgeInsets.all(6),
                        decoration: BoxDecoration(
                          color: scheme.surfaceContainerLowest,
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: scheme.outlineVariant),
                        ),
                        child: Column(
                          children: [
                            Text(
                              'Card Back',
                              style: Theme.of(context)
                                  .textTheme
                                  .labelSmall
                                  ?.copyWith(fontWeight: FontWeight.w700),
                            ),
                            const SizedBox(height: 4),
                            SizedBox(
                              height: 76,
                              child: _renderCardImageSource(backCardUrl),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ],
          const SizedBox(height: 14),
          _info(Icons.business_outlined, company),
          if (designation.isNotEmpty)
            _info(Icons.badge_outlined, designation),
          _info(Icons.phone_outlined, phone),
          if (altPhone.isNotEmpty)
            _info(Icons.phone_forwarded_outlined, 'Alt: $altPhone'),
          if (extraPhones.isNotEmpty)
            _info(Icons.dialpad_outlined, 'More phones: ${extraPhones.join(', ')}'),
          _info(Icons.email_outlined, email),
          if (extraEmails.isNotEmpty)
            _info(Icons.alternate_email_outlined,
                'More emails: ${extraEmails.join(', ')}'),
          if (website.isNotEmpty) _info(Icons.language_outlined, website),
          _info(Icons.location_on_outlined, address),
          if (extraAddresses.isNotEmpty)
            _info(Icons.location_city_outlined,
                'Other address: ${extraAddresses.join(' | ')}'),
          if (collectedBy.isNotEmpty || collectedDate.isNotEmpty)
            _info(
              Icons.person_pin_outlined,
              [
                if (collectedBy.isNotEmpty) 'Collected by $collectedBy',
                if (collectedDate.isNotEmpty) collectedDate,
              ].join(' • '),
            ),
          const SizedBox(height: 16),
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  key: const Key('contact_detail_download_csv'),
                  onPressed: () => onDownload(ContactExportFormat.csv),
                  icon: const Icon(Icons.description_outlined, size: 18),
                  label: const Text('Download CSV'),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: FilledButton.icon(
                  key: const Key('contact_detail_download_excel'),
                  onPressed: () => onDownload(ContactExportFormat.excel),
                  icon: const Icon(Icons.table_chart_outlined, size: 18),
                  label: const Text('Download Excel'),
                ),
              ),
            ],
          ),
          if (onDelete != null) ...[
            const SizedBox(height: 10),
            OutlinedButton.icon(
              key: const Key('contact_detail_delete'),
              style: OutlinedButton.styleFrom(
                foregroundColor: AppTokens.danger,
                side: const BorderSide(color: Color(0xFFFECACA)),
                backgroundColor: AppTokens.dangerBg,
              ),
              onPressed: onDelete,
              icon: const Icon(Icons.delete_outline_rounded, size: 18),
              label: const Text('Delete Contact'),
            ),
          ],
        ],
      ),
    );
  }

  Widget _info(IconData icon, String text) => ListTile(
        dense: true,
        visualDensity: VisualDensity.compact,
        contentPadding: EdgeInsets.zero,
        leading: Icon(icon, size: 20),
        title: Text(text),
      );
}

String _value(Map<String, dynamic> data, List<String> keys,
    [String fallback = '']) {
  for (final key in keys) {
    final value = data[key];
    if (value != null && value.toString().trim().isNotEmpty) {
      return value.toString().trim();
    }
  }
  return fallback;
}

String _initials(String name) => name
    .trim()
    .split(RegExp(r'\s+'))
    .take(2)
    .where((part) => part.isNotEmpty)
    .map((part) => part[0].toUpperCase())
    .join();

String _toIsoDate(DateTime d) {
  final y = d.year.toString().padLeft(4, '0');
  final m = d.month.toString().padLeft(2, '0');
  final day = d.day.toString().padLeft(2, '0');
  return '$y-$m-$day';
}

String _todayIsoDate() => _toIsoDate(DateTime.now());

String _extractIsoDate(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty) return '';
  final isoMatch = RegExp(r'^(\d{4}-\d{2}-\d{2})').firstMatch(trimmed);
  if (isoMatch != null) return isoMatch.group(1)!;
  final dmyMatch = RegExp(r'^(\d{2})/(\d{2})/(\d{4})$').firstMatch(trimmed);
  if (dmyMatch != null) {
    return '${dmyMatch.group(3)}-${dmyMatch.group(2)}-${dmyMatch.group(1)}';
  }
  final parsed = DateTime.tryParse(trimmed);
  if (parsed != null) return _toIsoDate(parsed);
  return '';
}

String _formatDateDmy(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty) return '';
  final isoMatch = RegExp(r'^(\d{4})-(\d{2})-(\d{2})').firstMatch(trimmed);
  if (isoMatch != null) {
    return '${isoMatch.group(3)}/${isoMatch.group(2)}/${isoMatch.group(1)}';
  }
  return trimmed;
}
