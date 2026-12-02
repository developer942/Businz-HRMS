import 'dart:convert';
import 'dart:typed_data';

class CardCapturedImage {
  const CardCapturedImage({
    required this.bytes,
    required this.mimeType,
    required this.base64Data,
  });

  factory CardCapturedImage.fromBytes(Uint8List bytes, String mimeType) {
    final normalizedMime = mimeType.isEmpty ? 'image/jpeg' : mimeType;
    return CardCapturedImage(
      bytes: bytes,
      mimeType: normalizedMime,
      base64Data: base64Encode(bytes),
    );
  }

  final Uint8List bytes;
  final String mimeType;
  final String base64Data;

  String get dataUrl => 'data:$mimeType;base64,$base64Data';
}

class CardFieldConflict {
  const CardFieldConflict({
    required this.field,
    required this.label,
    required this.frontValue,
    required this.backValue,
    required this.recommendedValue,
    required this.recommendedSource,
    required this.reason,
    this.manualValue,
    this.combinedValue,
  });

  factory CardFieldConflict.fromMap(Map<String, dynamic> map) {
    return CardFieldConflict(
      field: (map['field'] ?? '').toString(),
      label: (map['label'] ?? '').toString(),
      frontValue: (map['frontValue'] ?? '').toString(),
      backValue: (map['backValue'] ?? '').toString(),
      manualValue: map['manualValue']?.toString(),
      combinedValue: map['combinedValue']?.toString(),
      recommendedValue: (map['recommendedValue'] ?? '').toString(),
      recommendedSource: (map['recommendedSource'] ?? 'front').toString(),
      reason: (map['reason'] ?? '').toString(),
    );
  }

  final String field;
  final String label;
  final String frontValue;
  final String backValue;
  final String? manualValue;
  final String? combinedValue;
  final String recommendedValue;
  final String recommendedSource;
  final String reason;

  Map<String, dynamic> toMap() => {
        'field': field,
        'label': label,
        'frontValue': frontValue,
        'backValue': backValue,
        if (manualValue != null) 'manualValue': manualValue,
        if (combinedValue != null) 'combinedValue': combinedValue,
        'recommendedValue': recommendedValue,
        'recommendedSource': recommendedSource,
        'reason': reason,
      };
}

String normalizeAlphaNum(String value) => value
    .toLowerCase()
    .replaceAll(RegExp(r'[^a-z0-9\u0900-\u0DFF]+'), ' ')
    .replaceAll(RegExp(r'\s+'), ' ')
    .trim();

String normalizeCompanyCanonical(String value) => normalizeAlphaNum(value)
    .replaceAll(RegExp(r'\bprivate\s+limited\b'), 'pvt ltd')
    .replaceAll(RegExp(r'\bpvt\s+limited\b'), 'pvt ltd')
    .replaceAll(RegExp(r'\bprivate\s+ltd\b'), 'pvt ltd')
    .replaceAll(RegExp(r'\blimited\b'), 'ltd')
    .replaceAll(RegExp(r'\bincorporated\b'), 'inc')
    .replaceAll(RegExp(r'\bcorporation\b'), 'corp')
    .replaceAll(RegExp(r'\bcompany\b'), 'co')
    .replaceAll(RegExp(r'\s+'), ' ')
    .trim();

String normalizeWebsiteCanonical(String value) {
  final cleaned = value.trim().toLowerCase();
  if (cleaned.isEmpty) return '';
  final withScheme = RegExp(r'^https?://').hasMatch(cleaned)
      ? cleaned
      : 'https://$cleaned';
  final uri = Uri.tryParse(withScheme);
  if (uri == null || uri.host.isEmpty) {
    return cleaned
        .replaceFirst(RegExp(r'^https?://'), '')
        .replaceFirst(RegExp(r'^www\.'), '')
        .replaceFirst(RegExp(r'/+$'), '');
  }
  final host = uri.host.replaceFirst(RegExp(r'^www\.'), '').toLowerCase();
  final path = uri.path.replaceFirst(RegExp(r'/+$'), '').toLowerCase();
  return '$host$path';
}

String canonicalPhoneKey(String phone) {
  final digits = phone.replaceAll(RegExp(r'\D'), '');
  if (digits.length == 10 && RegExp(r'^[6-9]').hasMatch(digits)) {
    return '91$digits';
  }
  if (digits.length == 11 &&
      digits.startsWith('0') &&
      RegExp(r'^[6-9]').hasMatch(digits.substring(1))) {
    return '91${digits.substring(1)}';
  }
  return digits;
}

String formatDisplayPhone(String raw) {
  final trimmed = raw.trim();
  final key = canonicalPhoneKey(trimmed);
  if (key.length == 12 &&
      key.startsWith('91') &&
      RegExp(r'^[6-9]').hasMatch(key.substring(2))) {
    final mob = key.substring(2);
    return '+91 ${mob.substring(0, 5)} ${mob.substring(5)}';
  }
  return trimmed;
}

bool _isLikelyMobile(String phone) {
  final key = canonicalPhoneKey(phone);
  return (key.length == 12 &&
          key.startsWith('91') &&
          RegExp(r'^[6-9]').hasMatch(key.substring(2))) ||
      (key.length == 10 && RegExp(r'^[6-9]').hasMatch(key));
}

String _strField(Map<String, dynamic>? map, List<String> keys) {
  if (map == null) return '';
  for (final k in keys) {
    final v = map[k];
    if (v != null && v.toString().trim().isNotEmpty) {
      return v.toString().trim();
    }
  }
  return '';
}

List<String> _strListField(Map<String, dynamic>? map, List<String> keys) {
  if (map == null) return const [];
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

List<String> collectUniquePhones(
  Map<String, dynamic>? front,
  Map<String, dynamic>? back,
) {
  final raw = <String>[];
  void pushSide(Map<String, dynamic>? side) {
    if (side == null) return;
    raw.addAll(_strListField(side, ['phone_numbers', 'phones']));
    final p1 = _strField(side, ['contactNumber', 'phone', 'phoneNumber']);
    final p2 = _strField(side, ['alternateContactNumber', 'alternate_contact_number']);
    if (p1.isNotEmpty) raw.add(p1);
    if (p2.isNotEmpty) raw.add(p2);
  }

  pushSide(front);
  pushSide(back);

  final seen = <String>{};
  final mobiles = <String>[];
  final others = <String>[];

  for (final item in raw) {
    final formatted = formatDisplayPhone(item);
    final key = canonicalPhoneKey(formatted);
    if (key.length < 7 || !seen.add(key)) continue;
    if (_isLikelyMobile(formatted)) {
      mobiles.add(formatted);
    } else {
      others.add(formatted);
    }
  }
  return [...mobiles, ...others];
}

List<String> collectUniqueEmails(
  Map<String, dynamic>? front,
  Map<String, dynamic>? back,
) {
  final raw = <String>[];
  void pushSide(Map<String, dynamic>? side) {
    if (side == null) return;
    raw.addAll(_strListField(side, ['emails']));
    final em = _strField(side, ['email']);
    if (em.isNotEmpty) raw.add(em);
  }

  pushSide(front);
  pushSide(back);

  final seen = <String>{};
  final out = <String>[];
  for (final item in raw) {
    final normalized = item.trim().toLowerCase();
    if (normalized.isEmpty || !seen.add(normalized)) continue;
    out.add(normalized);
  }
  return out;
}

({String value, CardFieldConflict? conflict}) _mergeSingleField({
  required String field,
  required String label,
  required String frontVal,
  required String backVal,
  required String Function(String) normalizer,
  required bool allowSubstringExpansion,
}) {
  final f = frontVal.trim();
  final b = backVal.trim();
  if (f.isEmpty && b.isEmpty) return (value: '', conflict: null);
  if (f.isNotEmpty && b.isEmpty) return (value: f, conflict: null);
  if (f.isEmpty && b.isNotEmpty) return (value: b, conflict: null);

  final nf = normalizer(f);
  final nb = normalizer(b);
  if (nf == nb) {
    return (value: b.length > f.length ? b : f, conflict: null);
  }
  if (allowSubstringExpansion && nf.length >= 3 && nb.length >= 3) {
    if (nb.contains(nf)) return (value: b, conflict: null);
    if (nf.contains(nb)) return (value: f, conflict: null);
  }

  return (
    value: f,
    conflict: CardFieldConflict(
      field: field,
      label: label,
      frontValue: f,
      backValue: b,
      recommendedValue: f,
      recommendedSource: 'front',
      reason: 'Card Front shows "$f" while Card Back shows "$b". Choose the correct value.',
    ),
  );
}

({String primary, List<String> additional, CardFieldConflict? conflict})
    _mergeAddress(String frontAddr, String backAddr) {
  final f = frontAddr.trim();
  final b = backAddr.trim();
  if (f.isEmpty && b.isEmpty) {
    return (primary: '', additional: const [], conflict: null);
  }
  if (f.isNotEmpty && b.isEmpty) {
    return (primary: f, additional: const [], conflict: null);
  }
  if (f.isEmpty && b.isNotEmpty) {
    return (primary: b, additional: const [], conflict: null);
  }

  final nf = normalizeAlphaNum(f);
  final nb = normalizeAlphaNum(b);
  if (nf == nb) {
    return (primary: b.length > f.length ? b : f, additional: const [], conflict: null);
  }
  if (nf.length >= 6 && nb.contains(nf)) {
    return (primary: b, additional: const [], conflict: null);
  }
  if (nb.length >= 6 && nf.contains(nb)) {
    return (primary: f, additional: const [], conflict: null);
  }

  final combined = '$f | $b';
  return (
    primary: f,
    additional: [b],
    conflict: CardFieldConflict(
      field: 'address',
      label: 'Address',
      frontValue: f,
      backValue: b,
      combinedValue: combined,
      recommendedValue: combined,
      recommendedSource: 'front',
      reason: 'Different addresses were detected on Front and Back. Keep one or combine both.',
    ),
  );
}

/// Deterministic two-sided visiting card merger mirrored from backend & web.
Map<String, dynamic> mergeTwoSidedCardMaps(
  Map<String, dynamic>? front,
  Map<String, dynamic>? back, {
  String? frontError,
  String? backError,
  bool? frontAttempted,
  bool? backAttempted,
}) {
  final fTried = frontAttempted ?? (front != null || frontError != null);
  final bTried = backAttempted ?? (back != null || backError != null);
  final fOk = front != null && (frontError == null || frontError.isEmpty);
  final bOk = back != null && (backError == null || backError.isEmpty);

  final sideResults = <String, dynamic>{};
  if (fTried) {
    sideResults['front'] = fOk
        ? {'side': 'front', 'status': 'success', 'extracted': front}
        : {
            'side': 'front',
            'status': 'failed',
            'error': frontError ?? 'Card Front extraction failed',
          };
  }
  if (bTried) {
    sideResults['back'] = bOk
        ? {'side': 'back', 'status': 'success', 'extracted': back}
        : {
            'side': 'back',
            'status': 'failed',
            'error': backError ?? 'Card Back extraction failed',
          };
  }

  final sidesProcessed = <String>[
    if (fOk) 'front',
    if (bOk) 'back',
  ];
  final partialFailure = fTried && bTried && ((fOk && !bOk) || (!fOk && bOk));

  if (fOk && !bOk) {
    final out = Map<String, dynamic>.from(front);
    out['customerName'] = _strField(front, ['customerName', 'person_name', 'name']);
    out['companyName'] = _strField(front, ['companyName', 'company_name']);
    out['sidesProcessed'] = sidesProcessed;
    out['partialFailure'] = partialFailure;
    out['conflicts'] = const <Map<String, dynamic>>[];
    out['sideResults'] = sideResults;
    return out;
  }

  if (bOk && !fOk) {
    final out = Map<String, dynamic>.from(back);
    out['customerName'] = _strField(back, ['customerName', 'person_name', 'name']);
    out['companyName'] = _strField(back, ['companyName', 'company_name']);
    out['sidesProcessed'] = sidesProcessed;
    out['partialFailure'] = partialFailure;
    out['conflicts'] = const <Map<String, dynamic>>[];
    out['sideResults'] = sideResults;
    return out;
  }

  if (!fOk && !bOk) {
    return {
      'customerName': '',
      'companyName': '',
      'designation': '',
      'contactNumber': '',
      'alternateContactNumber': '',
      'phone_numbers': const <String>[],
      'email': '',
      'emails': const <String>[],
      'website': '',
      'address': '',
      'additionalAddresses': const <String>[],
      'sidesProcessed': const <String>[],
      'partialFailure': false,
      'conflicts': const <Map<String, dynamic>>[],
      'sideResults': sideResults,
      'overallStatus': 'unclear_image',
    };
  }

  final nameM = _mergeSingleField(
    field: 'customerName',
    label: 'Name',
    frontVal: _strField(front, ['person_name', 'customerName', 'name']),
    backVal: _strField(back, ['person_name', 'customerName', 'name']),
    normalizer: normalizeAlphaNum,
    allowSubstringExpansion: false,
  );
  final compM = _mergeSingleField(
    field: 'companyName',
    label: 'Company',
    frontVal: _strField(front, ['company_name', 'companyName']),
    backVal: _strField(back, ['company_name', 'companyName']),
    normalizer: normalizeCompanyCanonical,
    allowSubstringExpansion: true,
  );
  final desigM = _mergeSingleField(
    field: 'designation',
    label: 'Designation',
    frontVal: _strField(front, ['designation', 'jobTitle']),
    backVal: _strField(back, ['designation', 'jobTitle']),
    normalizer: normalizeAlphaNum,
    allowSubstringExpansion: true,
  );
  final webM = _mergeSingleField(
    field: 'website',
    label: 'Website',
    frontVal: _strField(front, ['website']),
    backVal: _strField(back, ['website']),
    normalizer: normalizeWebsiteCanonical,
    allowSubstringExpansion: false,
  );
  final addrM = _mergeAddress(
    _strField(front, ['address']),
    _strField(back, ['address']),
  );

  final phones = collectUniquePhones(front, back);
  final emails = collectUniqueEmails(front, back);

  final conflicts = <CardFieldConflict>[
    if (nameM.conflict != null) nameM.conflict!,
    if (compM.conflict != null) compM.conflict!,
    if (desigM.conflict != null) desigM.conflict!,
    if (webM.conflict != null) webM.conflict!,
    if (addrM.conflict != null) addrM.conflict!,
  ];

  final frontRaw = _strField(front, ['raw_text', 'rawText']);
  final backRaw = _strField(back, ['raw_text', 'rawText']);
  final rawText = [
    if (frontRaw.isNotEmpty) '[Front]\n$frontRaw',
    if (backRaw.isNotEmpty) '[Back]\n$backRaw',
  ].join('\n\n');

  return {
    'person_name': nameM.value.isNotEmpty ? nameM.value : null,
    'customerName': nameM.value,
    'company_name': compM.value.isNotEmpty ? compM.value : null,
    'companyName': compM.value,
    'designation': desigM.value,
    'phone_numbers': phones,
    'contactNumber': phones.isNotEmpty ? phones.first : '',
    'alternateContactNumber': phones.length > 1 ? phones[1] : '',
    'emails': emails,
    'email': emails.isNotEmpty ? emails.first : '',
    'website': webM.value,
    'address': addrM.primary,
    'additionalAddresses': addrM.additional,
    'raw_text': rawText,
    'sidesProcessed': sidesProcessed,
    'partialFailure': false,
    'conflicts': conflicts.map((c) => c.toMap()).toList(growable: false),
    'sideResults': sideResults,
    'overallStatus': conflicts.isNotEmpty ? 'needs_review' : 'valid',
  };
}

List<CardFieldConflict> extractConflictsWithManualEdits({
  required Map<String, String> currentValues,
  required Set<String> userEditedFields,
  required Map<String, dynamic> merged,
}) {
  final byField = <String, CardFieldConflict>{};
  final rawConflicts = merged['conflicts'];
  if (rawConflicts is List) {
    for (final item in rawConflicts.whereType<Map>()) {
      final parsed = CardFieldConflict.fromMap(Map<String, dynamic>.from(item));
      if (parsed.field.isNotEmpty) byField[parsed.field] = parsed;
    }
  }

  final sideResults = merged['sideResults'] is Map
      ? Map<String, dynamic>.from(merged['sideResults'] as Map)
      : const <String, dynamic>{};
  final frontExt = sideResults['front'] is Map &&
          (sideResults['front'] as Map)['extracted'] is Map
      ? Map<String, dynamic>.from((sideResults['front'] as Map)['extracted'] as Map)
      : null;
  final backExt = sideResults['back'] is Map &&
          (sideResults['back'] as Map)['extracted'] is Map
      ? Map<String, dynamic>.from((sideResults['back'] as Map)['extracted'] as Map)
      : null;

  final specs = [
    ('customerName', 'Name', _strField(merged, ['person_name', 'customerName', 'name']), normalizeAlphaNum),
    ('companyName', 'Company', _strField(merged, ['company_name', 'companyName']), normalizeCompanyCanonical),
    ('designation', 'Designation', _strField(merged, ['designation', 'jobTitle']), normalizeAlphaNum),
    ('website', 'Website', _strField(merged, ['website']), normalizeWebsiteCanonical),
    ('address', 'Address', _strField(merged, ['address']), normalizeAlphaNum),
  ];

  for (final (field, label, extractedVal, norm) in specs) {
    if (!userEditedFields.contains(field)) continue;
    final manualVal = (currentValues[field] ?? '').trim();
    if (manualVal.isEmpty) continue;

    final existing = byField[field];
    if (existing != null) {
      byField[field] = CardFieldConflict(
        field: existing.field,
        label: existing.label,
        frontValue: existing.frontValue,
        backValue: existing.backValue,
        manualValue: manualVal,
        combinedValue: existing.combinedValue,
        recommendedValue: manualVal,
        recommendedSource: 'manual',
        reason: 'Your edited value ("$manualVal") was kept. Compare with Front and Back values below.',
      );
      continue;
    }

    if (extractedVal.isNotEmpty && norm(manualVal) != norm(extractedVal)) {
      final fKeys = field == 'customerName'
          ? ['person_name', 'customerName', 'name']
          : field == 'companyName'
              ? ['company_name', 'companyName']
              : [field];
      final fVal = _strField(frontExt, fKeys);
      final bVal = _strField(backExt, fKeys);
      byField[field] = CardFieldConflict(
        field: field,
        label: label,
        frontValue: fVal.isNotEmpty ? fVal : (bVal.isEmpty ? extractedVal : ''),
        backValue: bVal.isNotEmpty ? bVal : (fVal.isEmpty ? extractedVal : ''),
        manualValue: manualVal,
        recommendedValue: manualVal,
        recommendedSource: 'manual',
        reason: 'Your manual edit ("$manualVal") was preserved. Scanned card text suggests "$extractedVal".',
      );
    }
  }

  return byField.values.toList(growable: false);
}
