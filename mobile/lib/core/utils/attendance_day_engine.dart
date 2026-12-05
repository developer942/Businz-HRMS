/// Canonical Attendance Day Cycle Engine (Flutter Mobile — mirrors backend & web).
///
/// - Default Attendance Day Start: 05:00 AM (Asia/Kolkata, UTC+05:30)
/// - Default Attendance Day End:   Next calendar day 05:00 AM (Asia/Kolkata)
/// - Does NOT reset attendance at 12:00 AM midnight.
class AttendanceDayWindow {
  final String calendarDate;
  final String attendanceDate;
  final String previousAttendanceDate;
  final String nextAttendanceDate;
  final String dayStartTime;
  final int dayStartMinutes;
  final bool isBeforeDayCutoff;
  final DateTime dayStartUtc;
  final DateTime dayEndUtc;

  const AttendanceDayWindow({
    required this.calendarDate,
    required this.attendanceDate,
    required this.previousAttendanceDate,
    required this.nextAttendanceDate,
    required this.dayStartTime,
    required this.dayStartMinutes,
    required this.isBeforeDayCutoff,
    required this.dayStartUtc,
    required this.dayEndUtc,
  });
}

class AttendanceDayEngine {
  static const String defaultDayStartTime = '05:00';
  static const String defaultTimeZone = 'Asia/Kolkata';
  static const Duration istOffset = Duration(hours: 5, minutes: 30);
  static const int overnightCheckoutGraceMinutes = 120;

  static String normalizeDayStartTime(String? raw) {
    if (raw == null || raw.trim().isEmpty) return defaultDayStartTime;
    final s = raw.trim();
    final m24 = RegExp(r'^(\d{1,2}):(\d{2})(?::\d{2})?$').firstMatch(s);
    if (m24 != null) {
      final h = int.tryParse(m24.group(1)!) ?? -1;
      final mi = int.tryParse(m24.group(2)!) ?? -1;
      if (h >= 0 && h <= 23 && mi >= 0 && mi <= 59) {
        return '${h.toString().padLeft(2, '0')}:${mi.toString().padLeft(2, '0')}';
      }
    }
    final m12 = RegExp(r'^(\d{1,2}):(\d{2})\s*(AM|PM)$', caseSensitive: false).firstMatch(s);
    if (m12 != null) {
      var h = int.tryParse(m12.group(1)!) ?? -1;
      final mi = int.tryParse(m12.group(2)!) ?? -1;
      final ap = m12.group(3)!.toUpperCase();
      if (h >= 1 && h <= 12 && mi >= 0 && mi <= 59) {
        if (ap == 'PM' && h < 12) h += 12;
        if (ap == 'AM' && h == 12) h = 0;
        return '${h.toString().padLeft(2, '0')}:${mi.toString().padLeft(2, '0')}';
      }
    }
    return defaultDayStartTime;
  }

  static int parseDayStartMinutes(String? raw) {
    final norm = normalizeDayStartTime(raw);
    final parts = norm.split(':');
    return int.parse(parts[0]) * 60 + int.parse(parts[1]);
  }

  static String addDaysToYmd(String dateStr, int days) {
    final m = RegExp(r'^(\d{4})-(\d{2})-(\d{2})').firstMatch(dateStr.trim());
    if (m == null) return dateStr;
    final d = DateTime.utc(
      int.parse(m.group(1)!),
      int.parse(m.group(2)!),
      int.parse(m.group(3)!) + days,
    );
    return '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
  }

  static DateTime buildIstInstantUtc(String dateStr, int hour, int minute, [int second = 0]) {
    final parts = dateStr.split('-');
    final y = int.parse(parts[0]);
    final mo = int.parse(parts[1]);
    final da = int.parse(parts[2]);
    return DateTime.utc(y, mo, da, hour, minute, second).subtract(istOffset);
  }

  /// Resolves the active Attendance Day window for [instant] in Asia/Kolkata (UTC+05:30).
  static AttendanceDayWindow resolveWindow(
    DateTime instant, {
    String? dayStartTime,
  }) {
    final normStart = normalizeDayStartTime(dayStartTime);
    final startMins = parseDayStartMinutes(normStart);
    final startH = startMins ~/ 60;
    final startM = startMins % 60;

    final istWall = instant.toUtc().add(istOffset);
    final calDate =
        '${istWall.year.toString().padLeft(4, '0')}-${istWall.month.toString().padLeft(2, '0')}-${istWall.day.toString().padLeft(2, '0')}';
    final nowMins = istWall.hour * 60 + istWall.minute;
    final isBeforeCutoff = nowMins < startMins;

    final attendanceDate = isBeforeCutoff ? addDaysToYmd(calDate, -1) : calDate;
    final prevDate = addDaysToYmd(attendanceDate, -1);
    final nextDate = addDaysToYmd(attendanceDate, 1);

    return AttendanceDayWindow(
      calendarDate: calDate,
      attendanceDate: attendanceDate,
      previousAttendanceDate: prevDate,
      nextAttendanceDate: nextDate,
      dayStartTime: normStart,
      dayStartMinutes: startMins,
      isBeforeDayCutoff: isBeforeCutoff,
      dayStartUtc: buildIstInstantUtc(attendanceDate, startH, startM),
      dayEndUtc: buildIstInstantUtc(nextDate, startH, startM),
    );
  }

  static String currentAttendanceDate({DateTime? now, String? dayStartTime}) {
    return resolveWindow(now ?? DateTime.now(), dayStartTime: dayStartTime).attendanceDate;
  }

  /// Checks whether an error returned by POST /tracking/points indicates the backend
  /// already expired/closed the GPS tracking session (e.g., at 05:00 AM cutoff or Punch Out).
  static bool isSessionExpiredTrackingError(Object error) {
    final msg = error.toString().toLowerCase();
    return msg.contains('tracking_session_expired') ||
        msg.contains('session expired') ||
        msg.contains('auto closed') ||
        msg.contains('missing punch') ||
        msg.contains('already completed') ||
        msg.contains('not active') ||
        msg.contains('trip not found') ||
        msg.contains('(409)') ||
        msg.contains('(410)') ||
        msg.contains('status 409') ||
        msg.contains('status 410');
  }
}
