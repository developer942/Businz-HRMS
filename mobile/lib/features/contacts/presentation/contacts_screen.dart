import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../../app/providers.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/utils/file_share_helper.dart';
import '../../shared/presentation/async_content.dart';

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

class ContactsScreen extends ConsumerStatefulWidget {
  const ContactsScreen({super.key});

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

  void _reload() =>
      setState(() => _future = ref.read(hrmsRepositoryProvider).customers());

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

  Future<void> _capture(ImageSource source) async {
    final image = await ImagePicker().pickImage(
      source: source,
      imageQuality: 78,
      maxWidth: 1800,
    );
    if (image == null) return;
    final bytes = await image.readAsBytes();
    if (bytes.length > 5 * 1024 * 1024) {
      _error('The compressed card image exceeds the 5 MB server limit.');
      return;
    }
    final lower = image.name.toLowerCase();
    final mime = lower.endsWith('.png')
        ? 'image/png'
        : lower.endsWith('.webp')
            ? 'image/webp'
            : 'image/jpeg';
    final encoded = base64Encode(bytes);
    setState(() => _scanning = true);
    try {
      final extracted =
          await ref.read(hrmsRepositoryProvider).scanContactCard(encoded, mime);
      if (!mounted) return;
      final savedContact = await showModalBottomSheet<Map<String, dynamic>>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        showDragHandle: true,
        builder: (_) => _ContactReviewForm(
          extracted: extracted,
          cardDataUrl: 'data:$mime;base64,$encoded',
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
    } catch (error) {
      if (mounted) _error(error.toString());
    } finally {
      if (mounted) setState(() => _scanning = false);
    }
  }

  Future<void> _chooseCapture() async {
    final source = await showModalBottomSheet<ImageSource>(
      context: context,
      useSafeArea: true,
      showDragHandle: true,
      builder: (context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text('Scan business card',
                style: Theme.of(context)
                    .textTheme
                    .titleLarge
                    ?.copyWith(fontWeight: FontWeight.w800)),
            const SizedBox(height: 14),
            ListTile(
              leading: const Icon(Icons.camera_alt_outlined),
              title: const Text('Use camera'),
              subtitle: const Text('Capture the card with the native camera'),
              onTap: () => Navigator.pop(context, ImageSource.camera),
            ),
            ListTile(
              leading: const Icon(Icons.photo_library_outlined),
              title: const Text('Choose existing image'),
              onTap: () => Navigator.pop(context, ImageSource.gallery),
            ),
          ],
        ),
      ),
    );
    if (source != null) await _capture(source);
  }

  void _error(String message) => ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(message)),
      );

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _scanning ? null : _chooseCapture,
        icon: _scanning
            ? const SizedBox.square(
                dimension: 18,
                child: CircularProgressIndicator(strokeWidth: 2),
              )
            : const Icon(Icons.document_scanner_outlined),
        label: Text(_scanning ? 'Reading card…' : 'Scan card'),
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
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 11,
                                vertical: 8,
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
                                    style: Theme.of(context)
                                        .textTheme
                                        .labelLarge
                                        ?.copyWith(fontWeight: FontWeight.w700),
                                  ),
                                ],
                              ),
                            ),
                            OutlinedButton.icon(
                              key: const Key('contacts_date_filter_button'),
                              onPressed: () => _showDateFilterSheet(all),
                              style: OutlinedButton.styleFrom(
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
                              label: Text(_dateFilterLabel),
                            ),
                            FilledButton.tonalIcon(
                              key: const Key('contacts_download_button'),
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
                              icon: _exporting
                                  ? const SizedBox.square(
                                      dimension: 16,
                                      child: CircularProgressIndicator(
                                        strokeWidth: 2,
                                      ),
                                    )
                                  : const Icon(
                                      Icons.download_rounded,
                                      size: 18,
                                    ),
                              label: Text(
                                _exporting ? 'Exporting…' : 'Download',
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

class _ContactReviewForm extends ConsumerStatefulWidget {
  const _ContactReviewForm({
    required this.extracted,
    required this.cardDataUrl,
  });

  final Map<String, dynamic> extracted;
  final String cardDataUrl;

  @override
  ConsumerState<_ContactReviewForm> createState() => _ContactReviewFormState();
}

class _ContactReviewFormState extends ConsumerState<_ContactReviewForm> {
  final _key = GlobalKey<FormState>();
  late final TextEditingController _name;
  late final TextEditingController _company;
  late final TextEditingController _designation;
  late final TextEditingController _phone;
  late final TextEditingController _email;
  late final TextEditingController _website;
  late final TextEditingController _address;
  String _consent = 'Unknown';
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final e = widget.extracted;
    _name = TextEditingController(
        text: _value(e, ['customerName', 'person_name', 'name']));
    _company =
        TextEditingController(text: _value(e, ['companyName', 'company_name']));
    _designation =
        TextEditingController(text: _value(e, ['designation', 'jobTitle']));
    _phone = TextEditingController(
        text: _value(e, ['contactNumber', 'phone', 'phoneNumber'],
            _firstList(e, ['phone_numbers', 'phones'])));
    _email = TextEditingController(
        text: _value(e, ['email'], _firstList(e, ['emails'])));
    _website = TextEditingController(text: _value(e, ['website']));
    _address = TextEditingController(text: _value(e, ['address']));
  }

  @override
  void dispose() {
    for (final controller in [
      _name,
      _company,
      _designation,
      _phone,
      _email,
      _website,
      _address,
    ]) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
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
      final payload = {
        'customerName': _name.text.trim(),
        'companyName': _company.text.trim(),
        'designation': _designation.text.trim(),
        'contactNumber': _phone.text.trim(),
        'email': _email.text.trim(),
        'website': _website.text.trim(),
        'address': _address.text.trim(),
        'visitingCardUrl': widget.cardDataUrl,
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
    final needsReview = widget.extracted['review_required_fields'];
    return FractionallySizedBox(
      heightFactor: .94,
      child: Padding(
        padding: EdgeInsets.fromLTRB(
          20,
          4,
          20,
          MediaQuery.viewInsetsOf(context).bottom + 24,
        ),
        child: SingleChildScrollView(
          child: Form(
            key: _key,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('Review scanned contact',
                    style: Theme.of(context)
                        .textTheme
                        .headlineSmall
                        ?.copyWith(fontWeight: FontWeight.w800)),
                const SizedBox(height: 6),
                const Text(
                    'OCR can make mistakes. Confirm every field before saving.'),
                if (needsReview is List && needsReview.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  Text('Needs review: ${needsReview.join(', ')}',
                      style: TextStyle(
                          color: Theme.of(context).colorScheme.error,
                          fontWeight: FontWeight.w600)),
                ],
                const SizedBox(height: 18),
                _field(_name, 'Name', required: true),
                _field(_company, 'Company'),
                _field(_designation, 'Designation'),
                _field(_phone, 'Phone number',
                    required: true, keyboard: TextInputType.phone),
                _field(_email, 'Email', keyboard: TextInputType.emailAddress),
                _field(_website, 'Website', keyboard: TextInputType.url),
                _field(_address, 'Address', lines: 3),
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
                  Text(_error!,
                      style: TextStyle(
                          color: Theme.of(context).colorScheme.error)),
                ],
                const SizedBox(height: 20),
                FilledButton.icon(
                  onPressed: _saving ? null : _save,
                  icon: _saving
                      ? const SizedBox.square(
                          dimension: 18,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.save_outlined),
                  label: const Text('Check duplicate & save'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _field(
    TextEditingController controller,
    String label, {
    bool required = false,
    TextInputType? keyboard,
    int lines = 1,
  }) =>
      Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: TextFormField(
          controller: controller,
          enabled: !_saving,
          keyboardType: keyboard,
          minLines: lines,
          maxLines: lines,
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
  });

  final Map<String, dynamic> contact;
  final ValueChanged<ContactExportFormat> onDownload;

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
          const SizedBox(height: 14),
          _info(Icons.business_outlined, company),
          if (designation.isNotEmpty)
            _info(Icons.badge_outlined, designation),
          _info(Icons.phone_outlined, phone),
          if (altPhone.isNotEmpty)
            _info(Icons.phone_forwarded_outlined, 'Alt: $altPhone'),
          _info(Icons.email_outlined, email),
          if (website.isNotEmpty) _info(Icons.language_outlined, website),
          _info(Icons.location_on_outlined, address),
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

String _firstList(Map<String, dynamic> data, List<String> keys) {
  for (final key in keys) {
    final value = data[key];
    if (value is List && value.isNotEmpty) return value.first.toString();
  }
  return '';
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
