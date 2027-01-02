import 'package:intl/intl.dart';

/// Canonical cross-platform holiday location matcher (mirrors Web
/// `HolidayCalendarSettings.tsx` and Backend `matchesHolidayLocation`).
///
/// Treats empty values and all company-wide labels (`All`, `All Sites`,
/// `All Sites & HQ`, `All Sites & Corporate`, `All Locations`, `All Branches`,
/// `Company Wide`, `Company Wide (All Sites)`, `Any`, etc.) as matching every
/// employee regardless of their assigned branch/location.
bool holidayAppliesToLocation(
  Map<String, dynamic> holiday,
  String? employeeLocation,
) {
  final rawLoc = (holiday['applicableLocation'] ??
          holiday['location'] ??
          holiday['branch'] ??
          '')
      .toString()
      .trim()
      .toLowerCase();
  if (rawLoc.isEmpty ||
      rawLoc == 'all' ||
      rawLoc == 'any' ||
      rawLoc.contains('all site') ||
      rawLoc.contains('all location') ||
      rawLoc.contains('all branch') ||
      rawLoc.contains('company wide') ||
      rawLoc.contains('company-wide') ||
      rawLoc.contains('all office') ||
      rawLoc.contains('pan india') ||
      rawLoc.contains('global')) {
    return true;
  }
  final empLoc = (employeeLocation ?? '').trim().toLowerCase();
  if (empLoc.isEmpty) return true;
  return empLoc.contains(rawLoc) || rawLoc.contains(empLoc);
}

/// Normalizes `YYYY-MM-DD`, `YYYY-MM-DDTHH:mm:ss...`, or `DD-MM-YYYY` /
/// `DD/MM/YYYY` into canonical `YYYY-MM-DD`, or `null` if invalid.
String? normalizeCalendarDateOnly(dynamic raw) {
  if (raw == null) return null;
  final s = raw.toString().trim();
  if (s.isEmpty || s.toLowerCase() == 'null') return null;
  final ymd = RegExp(r'^(\d{4})-(\d{1,2})-(\d{1,2})').firstMatch(s);
  if (ymd != null) {
    final y = int.tryParse(ymd.group(1)!);
    final m = int.tryParse(ymd.group(2)!);
    final d = int.tryParse(ymd.group(3)!);
    if (y != null &&
        m != null &&
        d != null &&
        m >= 1 &&
        m <= 12 &&
        d >= 1 &&
        d <= 31) {
      return '${y.toString().padLeft(4, '0')}-${m.toString().padLeft(2, '0')}-${d.toString().padLeft(2, '0')}';
    }
  }
  final dmy = RegExp(r'^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$').firstMatch(s);
  if (dmy != null) {
    final d = int.tryParse(dmy.group(1)!);
    final m = int.tryParse(dmy.group(2)!);
    final y = int.tryParse(dmy.group(3)!);
    if (y != null &&
        m != null &&
        d != null &&
        m >= 1 &&
        m <= 12 &&
        d >= 1 &&
        d <= 31) {
      return '${y.toString().padLeft(4, '0')}-${m.toString().padLeft(2, '0')}-${d.toString().padLeft(2, '0')}';
    }
  }
  final parsed = DateTime.tryParse(s);
  return parsed == null ? null : DateFormat('yyyy-MM-dd').format(parsed);
}

/// Expands single-day and multi-day company holidays (`endDate` or
/// `daysCount > 1`) into a `YYYY-MM-DD -> holiday` map for the requested
/// employee location and optional `[fromIso, toIso]` date bounds.
Map<String, Map<String, dynamic>> buildHolidayMapForRange({
  required List<Map<String, dynamic>> holidays,
  String? employeeLocation,
  bool ignoreLocationFilter = false,
  String? fromIso,
  String? toIso,
  bool requirePaid = false,
}) {
  final holidayByDate = <String, Map<String, dynamic>>{};
  for (final h in holidays) {
    if (requirePaid) {
      if (h['isPaid'] == false) continue;
      final type = (h['type'] ?? '').toString().trim().toLowerCase();
      if (type == 'unpaid') continue;
    }
    if (!ignoreLocationFilter &&
        !holidayAppliesToLocation(h, employeeLocation)) {
      continue;
    }
    final startIso = normalizeCalendarDateOnly(
      h['startDate'] ?? h['date'] ?? h['holidayDate'] ?? h['holiday_date'],
    );
    if (startIso == null) continue;
    final startDt = DateTime.tryParse(startIso);
    if (startDt == null) continue;

    final endIso = normalizeCalendarDateOnly(h['endDate'] ?? h['end_date']);
    final endDt = endIso != null ? DateTime.tryParse(endIso) : null;
    final daysCount = int.tryParse('${h['daysCount'] ?? 1}') ?? 1;
    DateTime effectiveEnd = startDt;
    if (endDt != null && !endDt.isBefore(startDt)) {
      effectiveEnd = endDt;
    } else if (daysCount > 1) {
      effectiveEnd = startDt.add(Duration(days: daysCount - 1));
    }

    var cur = startDt;
    var safety = 0;
    while (!cur.isAfter(effectiveEnd) && safety < 31) {
      final dIso = DateFormat('yyyy-MM-dd').format(cur);
      final afterStart = fromIso == null || dIso.compareTo(fromIso) >= 0;
      final beforeEnd = toIso == null || dIso.compareTo(toIso) <= 0;
      if (afterStart && beforeEnd) {
        holidayByDate.putIfAbsent(dIso, () => h);
      }
      cur = cur.add(const Duration(days: 1));
      safety++;
    }
  }
  return holidayByDate;
}

/// Returns the first matching holiday record for [dateIso] (or `null`).
Map<String, dynamic>? findHolidayForDate(
  List<Map<String, dynamic>> holidays,
  String dateIso, {
  String? employeeLocation,
  bool ignoreLocationFilter = false,
}) {
  final norm = normalizeCalendarDateOnly(dateIso);
  if (norm == null) return null;
  final map = buildHolidayMapForRange(
    holidays: holidays,
    employeeLocation: employeeLocation,
    ignoreLocationFilter: ignoreLocationFilter,
    fromIso: norm,
    toIso: norm,
  );
  return map[norm];
}
