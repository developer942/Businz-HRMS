import 'package:intl/intl.dart';

import '../../../core/utils/employee_filters.dart';
import '../../../core/utils/holiday_matcher.dart';
import '../../../core/utils/payroll_calculator.dart';
import '../../shared/data/hrms_repository.dart';

enum ChatSender { user, assistant }

class ChatMetric {
  const ChatMetric({
    required this.label,
    required this.value,
    this.tone = 'primary',
  });

  final String label;
  final String value;
  final String tone; // primary | success | warning | danger
}

class ChatListItem {
  const ChatListItem({
    required this.title,
    required this.subtitle,
    required this.status,
    this.meta,
  });

  final String title;
  final String subtitle;
  final String status;
  final String? meta;
}

class ChatRichPayload {
  const ChatRichPayload({
    this.title,
    this.metrics = const [],
    this.items = const [],
    this.navigationTarget,
    this.navigationLabel,
  });

  final String? title;
  final List<ChatMetric> metrics;
  final List<ChatListItem> items;
  final String? navigationTarget;
  final String? navigationLabel;

  bool get hasContent => metrics.isNotEmpty || items.isNotEmpty;
}

class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.sender,
    required this.text,
    required this.timestamp,
    this.payload,
    this.suggestions = const [],
    this.isError = false,
    this.modelBadge,
  });

  final String id;
  final ChatSender sender;
  final String text;
  final String timestamp;
  final ChatRichPayload? payload;
  final List<String> suggestions;
  final bool isError;
  final String? modelBadge;
}

class DetectedQuery {
  const DetectedQuery({
    required this.intent,
    required this.language,
    required this.entities,
    this.search,
  });

  final String intent;
  final String language;
  final Map<String, dynamic> entities;
  final String? search;
}

class _AttendanceDaySnapshot {
  const _AttendanceDaySnapshot({
    required this.dateIso,
    required this.totalStaff,
    required this.onTime,
    required this.lateList,
    required this.onLeave,
    required this.absent,
  });

  final String dateIso;
  final int totalStaff;
  final List<ChatListItem> onTime;
  final List<ChatListItem> lateList;
  final List<ChatListItem> onLeave;
  final List<ChatListItem> absent;

  int get presentTotal => onTime.length + lateList.length;
}

class ChatBotEngine {
  static String formatNowTime([DateTime? now]) =>
      DateFormat('hh:mm a').format(now ?? DateTime.now());

  /// Returns date in Asia/Kolkata (+05:30) as YYYY-MM-DD so mobile matches
  /// PostgreSQL attendance dates.
  static String istDateIso({int offsetDays = 0, DateTime? now}) {
    final utc = (now ?? DateTime.now()).toUtc();
    final ist = utc.add(const Duration(hours: 5, minutes: 30)).add(
          Duration(days: offsetDays),
        );
    final y = ist.year.toString().padLeft(4, '0');
    final m = ist.month.toString().padLeft(2, '0');
    final d = ist.day.toString().padLeft(2, '0');
    return '$y-$m-$d';
  }

  static String detectLanguage(String text) {
    if (RegExp(r'[\u0B80-\u0BFF]').hasMatch(text)) return 'ta';
    if (RegExp(r'[\u0900-\u097F]').hasMatch(text)) return 'hi';
    final lower = text.toLowerCase();
    final tanglishWords = RegExp(
      r'\b(inniku|nethu|yaru|yaaru|evlo|enna|irukku|iruka|eppadi|vanakkam|sollu|pannu|kudu|peru|mattum)\b',
    );
    if (tanglishWords.hasMatch(lower)) return 'tanglish';
    return 'en';
  }

  static String? extractResolvedDate(String text, {DateTime? now}) {
    final lower = text.toLowerCase();
    if (RegExp(r'\b(yesterday|nethu|netru)\b').hasMatch(lower) ||
        text.contains('நேற்று')) {
      return istDateIso(offsetDays: -1, now: now);
    }
    if (RegExp(r'\b(today|inniku|indru)\b').hasMatch(lower) ||
        text.contains('இன்று')) {
      return istDateIso(now: now);
    }
    final isoMatch = RegExp(r'\b(20\d{2})-(\d{2})-(\d{2})\b').firstMatch(text);
    if (isoMatch != null) return isoMatch.group(0);
    final dmyMatch =
        RegExp(r'\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b').firstMatch(text);
    if (dmyMatch != null) {
      final d = dmyMatch.group(1)!.padLeft(2, '0');
      final m = dmyMatch.group(2)!.padLeft(2, '0');
      final y = dmyMatch.group(3)!;
      return '$y-$m-$d';
    }
    return null;
  }

  static DetectedQuery detectQuery(String rawText, {DateTime? now}) {
    final text = rawText.trim();
    final lower = text.toLowerCase();
    final lang = detectLanguage(text);
    final entities = <String, dynamic>{};
    final resolvedDate = extractResolvedDate(text, now: now);
    if (resolvedDate != null) {
      entities['resolvedDate'] = resolvedDate;
    }

    final empCodeMatch =
        RegExp(r'\b((?:VRM|EMP)-\d{2,5})\b', caseSensitive: false)
            .firstMatch(text);
    if (empCodeMatch != null) {
      entities['employeeId'] = empCodeMatch.group(1)!.toUpperCase();
    }

    if (RegExp(
      r'^(hi|hello|hey|good\s*(morning|afternoon|evening)|vanakkam|namaste|dai|eppadi\s*iruk\w*)[!.?\s]*$',
    ).hasMatch(lower)) {
      return DetectedQuery(
        intent: 'GREETING',
        language: lang,
        entities: entities,
      );
    }
    if (RegExp(r'\b(who are you|what can you do|help)\b').hasMatch(lower)) {
      return DetectedQuery(
        intent: 'HELP',
        language: lang,
        entities: entities,
      );
    }
    if (RegExp(r'^(thanks?|thank you|nandri|ok|okay|super|great)[!.?\s]*$')
        .hasMatch(lower)) {
      return DetectedQuery(
        intent: 'THANKS',
        language: lang,
        entities: entities,
      );
    }

    if (RegExp(r'\b(absent|not present|absentee|absentees)\b')
            .hasMatch(lower) ||
        text.contains('வராத')) {
      return DetectedQuery(
        intent: 'GET_ABSENT_EMPLOYEES',
        language: lang,
        entities: entities,
      );
    }

    if (RegExp(r'\b(late|tardy|delayed)\b').hasMatch(lower) ||
        text.contains('தாமத')) {
      return DetectedQuery(
        intent: 'GET_LATE_EMPLOYEES',
        language: lang,
        entities: entities,
      );
    }

    if (RegExp(r'\b(on leave|who.*leave|leave today|inniku leave|nethu.*leave)\b')
            .hasMatch(lower)) {
      return DetectedQuery(
        intent: 'GET_ON_LEAVE_EMPLOYEES',
        language: lang,
        entities: entities,
      );
    }

    if (lower.contains('attendance') &&
        RegExp(r'\b(policy|policies|rule|rules|grace|shift)\b')
            .hasMatch(lower)) {
      return DetectedQuery(
        intent: 'GET_ATTENDANCE_POLICIES',
        language: lang,
        entities: entities,
      );
    }

    if (RegExp(r'\b(attendance|present|check.?in|punch|muster)\b')
            .hasMatch(lower) ||
        text.contains('வருகை')) {
      return DetectedQuery(
        intent: 'GET_ATTENDANCE',
        language: lang,
        entities: entities,
      );
    }

    if (RegExp(r'\b(overdue|delayed)\b').hasMatch(lower) &&
        RegExp(r'\b(task|tasks|work|deliverable)\b').hasMatch(lower)) {
      return DetectedQuery(
        intent: 'GET_OVERDUE_TASKS',
        language: lang,
        entities: entities,
      );
    }
    if (RegExp(r'\b(task|tasks|todo|deliverables)\b').hasMatch(lower)) {
      return DetectedQuery(
        intent: 'GET_TASKS',
        language: lang,
        entities: entities,
      );
    }

    if (lower.contains('sandwich')) {
      return DetectedQuery(
        intent: 'GET_SANDWICH_POLICY',
        language: lang,
        entities: entities,
      );
    }
    if (lower.contains('leave') &&
        RegExp(r'\b(policy|policies|rule|rules|quota)\b').hasMatch(lower)) {
      return DetectedQuery(
        intent: 'GET_LEAVE_POLICIES',
        language: lang,
        entities: entities,
      );
    }

    if (RegExp(r'\b(pending|approval|approvals|leave|leaves|claims?|petty|advance)\b')
            .hasMatch(lower) ||
        text.contains('விடுப்பு')) {
      return DetectedQuery(
        intent: 'GET_PENDING_APPROVALS',
        language: lang,
        entities: entities,
      );
    }

    if (RegExp(r'\b(payroll|salary|salaries|payslip|wages|payout)\b')
            .hasMatch(lower) ||
        text.contains('சம்பளம்')) {
      return DetectedQuery(
        intent: 'GET_PAYROLL',
        language: lang,
        entities: entities,
      );
    }

    if (RegExp(
      r'\b(how many|total|count|headcount|evlo|strength)\b',
    ).hasMatch(lower) &&
        RegExp(r'\b(employee|employees|staff|team|people|peru|member|members)\b')
            .hasMatch(lower)) {
      return DetectedQuery(
        intent: 'GET_EMPLOYEE_COUNT',
        language: lang,
        entities: entities,
      );
    }

    if (entities.containsKey('employeeId') ||
        RegExp(
          r'\b(employee|employees|staff|directory|find|search|contact|details)\b',
        ).hasMatch(lower)) {
      String? search;
      if (entities.containsKey('employeeId')) {
        search = entities['employeeId'] as String;
      } else {
        final cleaned = text
            .replaceAll(
              RegExp(
                r'\b(find|search|show|list|get|all|employee|employees|staff|directory|details|of|for|in|department|dept)\b',
                caseSensitive: false,
              ),
              '',
            )
            .trim();
        if (cleaned.length >= 2 && cleaned.length <= 40) {
          search = cleaned;
        }
      }
      return DetectedQuery(
        intent: 'GET_EMPLOYEE_LIST',
        language: lang,
        entities: entities,
        search: search,
      );
    }

    return DetectedQuery(
      intent: 'GENERAL_AI',
      language: lang,
      entities: entities,
    );
  }

  /// Processes a CEO prompt using live HRMS repository data (exact parity with
  /// the CEO Dashboard) plus Gemini AI for policy explanations & free-form Q&A.
  static Future<ChatMessage> processQuery({
    required String prompt,
    required HrmsRepository repository,
    required List<ChatMessage> history,
  }) async {
    final detected = detectQuery(prompt);
    final nowLabel = formatNowTime();
    final msgId = 'asst-${DateTime.now().microsecondsSinceEpoch}';
    final dateIso = detected.entities['resolvedDate']?.toString() ?? istDateIso();
    final dateLabel = dateIso == istDateIso()
        ? 'Today'
        : dateIso == istDateIso(offsetDays: -1)
            ? 'Yesterday'
            : dateIso;

    if (detected.intent == 'GREETING') {
      final greeting = switch (detected.language) {
        'ta' =>
          'வணக்கம்! நான் உங்கள் BUSINZ Chat Bot. இன்றைய வருகை, விடுப்பு, பணிகள், ஊழியர்கள் அல்லது சம்பளம் பற்றி கேளுங்கள்.',
        'tanglish' =>
          'Vanakkam! Naan unga BUSINZ Chat Bot. Inniku absent yaru, late yaru, pending approvals, overdue tasks, payroll pathi edhuvum kelunga!',
        _ =>
          'Hello! Ask me about today\'s attendance, absent or late staff, pending approvals, overdue tasks, employee directory, or payroll.',
      };
      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text: greeting,
        timestamp: nowLabel,
        suggestions: const [
          'Today absent',
          'Today attendance',
          'Pending approvals',
          'Overdue tasks',
        ],
      );
    }

    if (detected.intent == 'HELP') {
      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text:
            'I check live BUSINZ HRMS data matching your Executive Dashboard:\n• Today / Yesterday attendance, absent & late lists\n• All pending approvals (Leaves, Claims, Petty Cash, Advances)\n• Active & overdue tasks across departments\n• Employee headcount & instant staff search\n• Monthly payroll totals & HR policies',
        timestamp: nowLabel,
        suggestions: const [
          'Today absent',
          'Pending approvals',
          'Overdue tasks',
          'Total employees',
        ],
      );
    }

    if (detected.intent == 'THANKS') {
      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text: detected.language == 'tanglish'
            ? 'Welcome! Vera edhavadhu check pannanuma?'
            : 'You\'re welcome! Let me know what else you want to check.',
        timestamp: nowLabel,
        suggestions: const ['Today attendance', 'Overdue tasks'],
      );
    }

    // 1. Live Attendance / Absent / Late / On Leave (100% parity with CEO Dashboard)
    if (detected.intent == 'GET_ATTENDANCE' ||
        detected.intent == 'GET_ABSENT_EMPLOYEES' ||
        detected.intent == 'GET_LATE_EMPLOYEES' ||
        detected.intent == 'GET_ON_LEAVE_EMPLOYEES') {
      return _executeAttendanceQuery(
        repository: repository,
        intent: detected.intent,
        dateIso: dateIso,
        dateLabel: dateLabel,
        msgId: msgId,
        timestamp: nowLabel,
      );
    }

    // 2. Live Pending Approvals (Leaves + Claims + Petty Cash + Advances)
    if (detected.intent == 'GET_PENDING_APPROVALS') {
      return _executePendingApprovalsQuery(
        repository: repository,
        msgId: msgId,
        timestamp: nowLabel,
      );
    }

    // 3. Live Tasks & Overdue Tasks
    if (detected.intent == 'GET_TASKS' ||
        detected.intent == 'GET_OVERDUE_TASKS') {
      return _executeTasksQuery(
        repository: repository,
        onlyOverdue: detected.intent == 'GET_OVERDUE_TASKS',
        msgId: msgId,
        timestamp: nowLabel,
      );
    }

    // 4. Live Employee Count & Directory Search
    if (detected.intent == 'GET_EMPLOYEE_COUNT' ||
        detected.intent == 'GET_EMPLOYEE_LIST') {
      return _executeEmployeeQuery(
        repository: repository,
        onlyCount: detected.intent == 'GET_EMPLOYEE_COUNT',
        search: detected.search,
        msgId: msgId,
        timestamp: nowLabel,
      );
    }

    // 5. Live Payroll Summary
    if (detected.intent == 'GET_PAYROLL') {
      return _executePayrollQuery(
        repository: repository,
        msgId: msgId,
        timestamp: nowLabel,
      );
    }

    // 6. Policies via /api/v1/ai/query + optional Gemini summary
    if (detected.intent == 'GET_LEAVE_POLICIES' ||
        detected.intent == 'GET_SANDWICH_POLICY' ||
        detected.intent == 'GET_ATTENDANCE_POLICIES') {
      try {
        final raw = await repository.aiQuery(
          intent: detected.intent,
          entities: detected.entities,
        );
        final data = raw['data'] is Map
            ? Map<String, dynamic>.from(raw['data'] as Map)
            : raw;
        final facts = (data['verifiedFacts'] ?? data['text'] ?? '').toString();
        final aiReply = await _tryGemini(
          repository: repository,
          prompt: prompt,
          verifiedFacts: facts,
          language: detected.language,
          history: history,
        );
        return ChatMessage(
          id: msgId,
          sender: ChatSender.assistant,
          text: aiReply?.text ??
              (facts.isNotEmpty
                  ? facts
                  : 'No configured policy records found.'),
          timestamp: nowLabel,
          modelBadge: aiReply?.model,
          suggestions: const ['Today attendance', 'Pending approvals'],
        );
      } catch (_) {}
    }

    // 7. General / Free-form AI Questions → attach live executive snapshot + Gemini
    final snapshot = await _buildLiveSnapshot(repository);
    final aiReply = await _tryGemini(
      repository: repository,
      prompt: prompt,
      verifiedFacts: snapshot,
      language: detected.language,
      history: history,
    );

    if (aiReply != null) {
      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text: aiReply.text,
        timestamp: nowLabel,
        modelBadge: aiReply.model,
        suggestions: const [
          'Today absent',
          'Pending approvals',
          'Overdue tasks',
        ],
      );
    }

    // Graceful offline / unconfigured Gemini fallback: still give live snapshot!
    return ChatMessage(
      id: msgId,
      sender: ChatSender.assistant,
      text: snapshot.isNotEmpty
          ? 'Here is your live executive snapshot right now:\n$snapshot\n\nTap a quick action below for detailed lists.'
          : 'Try asking about today\'s absent staff, attendance summary, pending approvals, overdue tasks, employees, or payroll.',
      timestamp: nowLabel,
      suggestions: const [
        'Today absent',
        'Today attendance',
        'Pending approvals',
        'Overdue tasks',
      ],
    );
  }

  static Future<_AttendanceDaySnapshot> _computeAttendanceSnapshot(
    HrmsRepository repository,
    String dateIso,
  ) async {
    final results = await Future.wait<dynamic>([
      repository
          .employees(activeOnly: true)
          .catchError((_) => <Map<String, dynamic>>[]),
      repository
          .fetchAttendanceRange(fromIso: dateIso, toIso: dateIso)
          .catchError((_) => <Map<String, dynamic>>[]),
      repository.leaves().catchError((_) => <Map<String, dynamic>>[]),
      repository.holidays().catchError((_) => <Map<String, dynamic>>[]),
      repository.weeklySchedules().catchError((_) => <Map<String, dynamic>>[]),
    ]);

    final activeStaff = excludeCeoEmployees(
      results[0] as List<Map<String, dynamic>>,
    );
    final attRows = results[1] as List<Map<String, dynamic>>;
    final leaveRows = results[2] as List<Map<String, dynamic>>;
    final holidays = results[3] as List<Map<String, dynamic>>;
    final weeklySchedules = results[4] as List<Map<String, dynamic>>;
    final targetDate = DateTime.tryParse(dateIso);

    // Map attendance rows by BOTH employee code and UUID (lowercased)
    final attByKey = <String, Map<String, dynamic>>{};
    for (final row in attRows) {
      final rawEmp = (row['employee_id'] ?? row['employeeId'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      if (rawEmp.isNotEmpty) {
        attByKey[rawEmp] = row;
      }
    }

    // Approved leaves covering dateIso
    final onLeaveKeys = <String>{};
    for (final lv in leaveRows) {
      final st = (lv['status'] ?? '').toString().trim().toLowerCase();
      if (st != 'approved') continue;
      final start = (lv['start_date'] ?? lv['startDate'] ?? '').toString();
      final end = (lv['end_date'] ?? lv['endDate'] ?? start).toString();
      final sIso = start.length >= 10 ? start.substring(0, 10) : start;
      final eIso = end.length >= 10 ? end.substring(0, 10) : end;
      if (sIso.isNotEmpty &&
          dateIso.compareTo(sIso) >= 0 &&
          dateIso.compareTo(eIso) <= 0) {
        for (final k in ['employee_id', 'employeeId', 'user_id']) {
          final v = (lv[k] ?? '').toString().trim().toLowerCase();
          if (v.isNotEmpty) onLeaveKeys.add(v);
        }
      }
    }

    final onTime = <ChatListItem>[];
    final lateList = <ChatListItem>[];
    final onLeave = <ChatListItem>[];
    final absent = <ChatListItem>[];

    for (final emp in activeStaff) {
      final code =
          (emp['employeeId'] ?? emp['employee_id'] ?? '').toString().trim();
      final uuid = (emp['id'] ?? '').toString().trim();
      final name = _empFullName(emp);
      final dept =
          (emp['department'] ?? emp['departmentName'] ?? 'General').toString();
      final codeKey = code.toLowerCase();
      final uuidKey = uuid.toLowerCase();

      final empMeta = emp['profile_data'] is Map
          ? Map<String, dynamic>.from(emp['profile_data'] as Map)
          : const <String, dynamic>{};
      final empJoinIso = normalizeCalendarDateOnly(
        emp['joiningDate'] ?? emp['joining_date'] ?? empMeta['joiningDate'],
      );
      final empExitIso = normalizeCalendarDateOnly(
        emp['exitDate'] ?? emp['exit_date'] ?? empMeta['exitDate'],
      );
      if (empJoinIso != null && dateIso.compareTo(empJoinIso) < 0) continue;
      if (empExitIso != null && dateIso.compareTo(empExitIso) > 0) continue;

      final empLocation = (emp['workLocation'] ??
              emp['work_location'] ??
              emp['branch'] ??
              emp['location'] ??
              empMeta['workLocation'] ??
              empMeta['branch'] ??
              '')
          .toString()
          .trim();
      final empWeeklyOff = emp['weekly_off'] ??
          emp['weeklyOff'] ??
          empMeta['weeklyOff'] ??
          (empMeta['shiftDetails'] is Map
              ? (empMeta['shiftDetails'] as Map)['weeklyOff']
              : null);
      final isHoliday = findHolidayForDate(
            holidays,
            dateIso,
            employeeLocation: empLocation,
          ) !=
          null;
      final isWeekOff = targetDate != null &&
          PayrollCalculator.isDateWeeklyOff(
            targetDate,
            empWeeklyOff,
            weeklySchedules,
          );

      final rec = attByKey[codeKey] ?? attByKey[uuidKey];
      final hasLeave =
          onLeaveKeys.contains(codeKey) || onLeaveKeys.contains(uuidKey);

      if (rec != null) {
        final st = (rec['status'] ?? '').toString().trim().toLowerCase();
        final lateSt = (rec['late_status'] ?? rec['lateStatus'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
        final checkIn = _formatTimeShort(
          (rec['check_in'] ?? rec['checkIn'] ?? '').toString(),
        );
        final sub = code.isNotEmpty ? '$code • $dept' : dept;

        if (st == 'holiday' || st == 'week off' || st == 'weekly off') {
          // Off-day row — neither Present nor Absent
          continue;
        } else if (st == 'absent') {
          absent.add(ChatListItem(title: name, subtitle: sub, status: 'Absent'));
        } else if (st.contains('leave')) {
          onLeave.add(
            ChatListItem(title: name, subtitle: sub, status: 'On Leave'),
          );
        } else if (st.contains('miss')) {
          // Missing Punch without verified check-in is not counted as on-time Present
          continue;
        } else if (st == 'late' || lateSt.contains('late')) {
          lateList.add(
            ChatListItem(
              title: name,
              subtitle: checkIn.isNotEmpty ? '$sub • In $checkIn' : sub,
              status: 'Late',
            ),
          );
        } else {
          onTime.add(
            ChatListItem(
              title: name,
              subtitle: checkIn.isNotEmpty ? '$sub • In $checkIn' : sub,
              status: 'Present',
            ),
          );
        }
      } else if (isHoliday || isWeekOff) {
        // Company Holiday or employee Weekly Off — never mark Absent!
        continue;
      } else if (hasLeave) {
        onLeave.add(
          ChatListItem(
            title: name,
            subtitle: code.isNotEmpty ? '$code • $dept' : dept,
            status: 'On Leave',
          ),
        );
      } else {
        absent.add(
          ChatListItem(
            title: name,
            subtitle: code.isNotEmpty ? '$code • $dept' : dept,
            status: 'Absent',
          ),
        );
      }
    }

    onTime.sort((a, b) => a.title.compareTo(b.title));
    lateList.sort((a, b) => a.title.compareTo(b.title));
    onLeave.sort((a, b) => a.title.compareTo(b.title));
    absent.sort((a, b) => a.title.compareTo(b.title));

    return _AttendanceDaySnapshot(
      dateIso: dateIso,
      totalStaff: activeStaff.length,
      onTime: onTime,
      lateList: lateList,
      onLeave: onLeave,
      absent: absent,
    );
  }

  static Future<ChatMessage> _executeAttendanceQuery({
    required HrmsRepository repository,
    required String intent,
    required String dateIso,
    required String dateLabel,
    required String msgId,
    required String timestamp,
  }) async {
    try {
      final snap = await _computeAttendanceSnapshot(repository, dateIso);

      if (intent == 'GET_ABSENT_EMPLOYEES') {
        final msg = snap.absent.isEmpty
            ? 'No employees are marked absent for $dateLabel (${snap.presentTotal} of ${snap.totalStaff} present).'
            : '${snap.absent.length} employee(s) are absent for $dateLabel out of ${snap.totalStaff} active staff.';
        return ChatMessage(
          id: msgId,
          sender: ChatSender.assistant,
          text: msg,
          timestamp: timestamp,
          payload: ChatRichPayload(
            title: 'Absent Employees ($dateLabel)',
            metrics: [
              ChatMetric(
                label: 'Absent',
                value: '${snap.absent.length}',
                tone: 'danger',
              ),
              ChatMetric(
                label: 'Present',
                value: '${snap.presentTotal}',
                tone: 'success',
              ),
              ChatMetric(
                label: 'Total Staff',
                value: '${snap.totalStaff}',
              ),
            ],
            items: snap.absent,
            navigationTarget: 'reports',
            navigationLabel: 'Open Attendance Report',
          ),
          suggestions: const ['Late today', 'Today attendance', 'Pending approvals'],
        );
      }

      if (intent == 'GET_LATE_EMPLOYEES') {
        final msg = snap.lateList.isEmpty
            ? 'No late arrivals recorded for $dateLabel.'
            : '${snap.lateList.length} employee(s) arrived late for $dateLabel.';
        return ChatMessage(
          id: msgId,
          sender: ChatSender.assistant,
          text: msg,
          timestamp: timestamp,
          payload: ChatRichPayload(
            title: 'Late Arrivals ($dateLabel)',
            metrics: [
              ChatMetric(
                label: 'Late',
                value: '${snap.lateList.length}',
                tone: 'warning',
              ),
              ChatMetric(
                label: 'On Time',
                value: '${snap.onTime.length}',
                tone: 'success',
              ),
              ChatMetric(
                label: 'Date',
                value: dateLabel,
              ),
            ],
            items: snap.lateList,
            navigationTarget: 'reports',
            navigationLabel: 'Open Attendance Report',
          ),
          suggestions: const ['Today absent', 'Today attendance'],
        );
      }

      if (intent == 'GET_ON_LEAVE_EMPLOYEES') {
        final msg = snap.onLeave.isEmpty
            ? 'No employees are on approved leave for $dateLabel.'
            : '${snap.onLeave.length} employee(s) are on approved leave for $dateLabel.';
        return ChatMessage(
          id: msgId,
          sender: ChatSender.assistant,
          text: msg,
          timestamp: timestamp,
          payload: ChatRichPayload(
            title: 'On Leave ($dateLabel)',
            metrics: [
              ChatMetric(
                label: 'On Leave',
                value: '${snap.onLeave.length}',
                tone: 'warning',
              ),
              ChatMetric(
                label: 'Absent',
                value: '${snap.absent.length}',
                tone: 'danger',
              ),
            ],
            items: snap.onLeave,
            navigationTarget: 'reports',
            navigationLabel: 'Open Attendance Report',
          ),
          suggestions: const ['Today absent', 'Pending approvals'],
        );
      }

      final rate = snap.totalStaff > 0
          ? ((snap.presentTotal / snap.totalStaff) * 100).round()
          : 0;
      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text:
            '$dateLabel attendance is $rate% (${snap.presentTotal} of ${snap.totalStaff} staff): ${snap.onTime.length} on time, ${snap.lateList.length} late, ${snap.absent.length} absent, ${snap.onLeave.length} on leave.',
        timestamp: timestamp,
        payload: ChatRichPayload(
          title: 'Attendance Overview ($dateLabel)',
          metrics: [
            ChatMetric(
              label: 'On Time',
              value: '${snap.onTime.length}',
              tone: 'success',
            ),
            ChatMetric(
              label: 'Late',
              value: '${snap.lateList.length}',
              tone: 'warning',
            ),
            ChatMetric(
              label: 'Absent',
              value: '${snap.absent.length}',
              tone: 'danger',
            ),
            ChatMetric(
              label: 'Staff',
              value: '${snap.totalStaff}',
            ),
          ],
          navigationTarget: 'reports',
          navigationLabel: 'Open Attendance Report',
        ),
        suggestions: const ['Today absent', 'Late today', 'Pending approvals'],
      );
    } catch (_) {
      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text: 'Unable to load attendance records right now. Please try again.',
        timestamp: timestamp,
        isError: true,
        suggestions: const ['Total employees', 'Overdue tasks'],
      );
    }
  }

  static Future<ChatMessage> _executePendingApprovalsQuery({
    required HrmsRepository repository,
    required String msgId,
    required String timestamp,
  }) async {
    try {
      final results = await Future.wait<List<Map<String, dynamic>>>([
        repository.leaves().catchError((_) => <Map<String, dynamic>>[]),
        repository
            .fieldAllowanceRequests()
            .catchError((_) => <Map<String, dynamic>>[]),
        repository
            .pettyCashRequests()
            .catchError((_) => <Map<String, dynamic>>[]),
        repository.loanRecords().catchError((_) => <Map<String, dynamic>>[]),
      ]);

      final pendingLeaves = results[0]
          .where((r) => (r['status'] ?? '').toString().toLowerCase() == 'pending')
          .toList();
      final pendingClaims = results[1]
          .where((r) => (r['status'] ?? '')
              .toString()
              .toLowerCase()
              .contains('pending'))
          .toList();
      final pendingPetty = results[2]
          .where((r) => (r['status'] ?? '')
              .toString()
              .toLowerCase()
              .contains('pending'))
          .toList();
      final pendingLoans = results[3]
          .where((r) => (r['status'] ?? '')
              .toString()
              .toLowerCase()
              .contains('pending'))
          .toList();

      final items = <ChatListItem>[];
      for (final r in pendingLeaves) {
        final name =
            (r['employee_name'] ?? r['employeeName'] ?? 'Employee').toString();
        final type = (r['leave_type'] ?? r['leaveType'] ?? 'Leave').toString();
        final start = (r['start_date'] ?? r['startDate'] ?? '').toString();
        items.add(ChatListItem(
          title: name,
          subtitle:
              '$type${start.length >= 10 ? ' • ${start.substring(0, 10)}' : ''}',
          status: 'Leave',
        ));
      }
      for (final r in pendingClaims) {
        final name =
            (r['employee_name'] ?? r['employeeName'] ?? 'Employee').toString();
        final purpose = (r['purpose'] ?? 'Field Claim').toString();
        items.add(ChatListItem(
          title: name,
          subtitle: 'Claim • $purpose',
          status: 'Pending',
        ));
      }
      for (final r in pendingPetty) {
        final name =
            (r['custodian_name'] ?? r['employee_name'] ?? 'Custodian')
                .toString();
        final amt = (r['requested_amount'] ?? r['amount'] ?? '').toString();
        items.add(ChatListItem(
          title: name,
          subtitle: 'Petty Cash${amt.isNotEmpty ? ' • ₹$amt' : ''}',
          status: 'Pending',
        ));
      }
      for (final r in pendingLoans) {
        final name =
            (r['employee_name'] ?? r['employeeName'] ?? 'Employee').toString();
        final amt = (r['amount'] ?? r['requested_amount'] ?? '').toString();
        items.add(ChatListItem(
          title: name,
          subtitle: 'Advance Salary${amt.isNotEmpty ? ' • ₹$amt' : ''}',
          status: 'Pending',
        ));
      }

      final total = items.length;
      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text: total == 0
            ? 'All clear! You have 0 pending approvals right now.'
            : 'You have $total pending approval(s): ${pendingLeaves.length} leave, ${pendingClaims.length} claims, ${pendingPetty.length} petty cash, ${pendingLoans.length} advance salary.',
        timestamp: timestamp,
        payload: ChatRichPayload(
          title: 'Pending Approvals',
          metrics: [
            ChatMetric(
              label: 'Total',
              value: '$total',
              tone: total > 0 ? 'warning' : 'success',
            ),
            ChatMetric(label: 'Leaves', value: '${pendingLeaves.length}'),
            ChatMetric(label: 'Claims', value: '${pendingClaims.length}'),
            ChatMetric(
              label: 'Finance',
              value: '${pendingPetty.length + pendingLoans.length}',
            ),
          ],
          items: items.take(25).toList(),
          navigationTarget: 'approvals',
          navigationLabel: 'Open Approvals',
        ),
        suggestions: const ['Today absent', 'Overdue tasks'],
      );
    } catch (_) {
      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text: 'Unable to load pending approvals right now.',
        timestamp: timestamp,
        isError: true,
      );
    }
  }

  static Future<ChatMessage> _executeTasksQuery({
    required HrmsRepository repository,
    required bool onlyOverdue,
    required String msgId,
    required String timestamp,
  }) async {
    try {
      final tasks = await repository.tasks();
      final todayIso = istDateIso();
      int openCount = 0;
      int inProgressCount = 0;
      int completedCount = 0;
      final overdueItems = <ChatListItem>[];
      final activeItems = <ChatListItem>[];

      for (final t in tasks) {
        final statusRaw =
            (t['overall_status'] ?? t['status'] ?? 'OPEN').toString().trim();
        final statusUpper = statusRaw.toUpperCase();
        final due = (t['due_date'] ?? t['dueDate'] ?? '').toString().trim();
        final dueIso = due.length >= 10 ? due.substring(0, 10) : '';
        final isCompleted = statusUpper == 'COMPLETED' ||
            statusUpper == 'CLOSED' ||
            statusUpper == 'DONE';
        final isOverdue =
            !isCompleted && dueIso.isNotEmpty && dueIso.compareTo(todayIso) < 0;

        if (isCompleted) {
          completedCount++;
        } else if (statusUpper.contains('PROGRESS') ||
            statusUpper.contains('REVIEW')) {
          inProgressCount++;
        } else {
          openCount++;
        }

        final title = (t['title'] ?? t['task_title'] ?? 'Untitled Task').toString();
        final assignee = (t['assigned_to_name'] ??
                t['assignee_name'] ??
                t['department'] ??
                'Team')
            .toString();
        final item = ChatListItem(
          title: title,
          subtitle: dueIso.isNotEmpty ? '$assignee • Due $dueIso' : assignee,
          status: isOverdue ? 'Overdue' : statusRaw,
        );
        if (isOverdue) overdueItems.add(item);
        if (!isCompleted) activeItems.add(item);
      }

      final display = (onlyOverdue ? overdueItems : activeItems).take(25).toList();
      final summary = onlyOverdue
          ? overdueItems.isEmpty
              ? 'Great news — there are 0 overdue tasks right now.'
              : '${overdueItems.length} overdue task(s) out of ${tasks.length} total tasks.'
          : '${tasks.length} total tasks: $openCount open, $inProgressCount in progress, $completedCount completed, and ${overdueItems.length} overdue.';

      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text: summary,
        timestamp: timestamp,
        payload: ChatRichPayload(
          title: onlyOverdue ? 'Overdue Tasks' : 'Active Tasks',
          metrics: [
            ChatMetric(label: 'Total', value: '${tasks.length}'),
            ChatMetric(
              label: 'Overdue',
              value: '${overdueItems.length}',
              tone: overdueItems.isNotEmpty ? 'danger' : 'success',
            ),
            ChatMetric(label: 'Active', value: '$inProgressCount'),
            ChatMetric(
              label: 'Done',
              value: '$completedCount',
              tone: 'success',
            ),
          ],
          items: display,
          navigationTarget: 'tasks',
          navigationLabel: 'Open Tasks',
        ),
        suggestions: const ['Today attendance', 'Pending approvals'],
      );
    } catch (_) {
      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text: 'Unable to load task records right now.',
        timestamp: timestamp,
        isError: true,
      );
    }
  }

  static Future<ChatMessage> _executeEmployeeQuery({
    required HrmsRepository repository,
    required bool onlyCount,
    String? search,
    required String msgId,
    required String timestamp,
  }) async {
    try {
      final all = excludeCeoEmployees(
        await repository.employees(activeOnly: false),
      );
      final active = all
          .where((e) =>
              (e['status'] ?? 'Active').toString().toLowerCase() == 'active')
          .toList();
      final inactiveCount = all.length - active.length;

      if (onlyCount && (search == null || search.isEmpty)) {
        return ChatMessage(
          id: msgId,
          sender: ChatSender.assistant,
          text:
              'Total workforce: ${active.length} active staff (${all.length} registered, $inactiveCount inactive).',
          timestamp: timestamp,
          payload: ChatRichPayload(
            title: 'Employee Headcount',
            metrics: [
              ChatMetric(
                label: 'Active',
                value: '${active.length}',
                tone: 'success',
              ),
              ChatMetric(label: 'Registered', value: '${all.length}'),
              ChatMetric(label: 'Inactive', value: '$inactiveCount'),
            ],
            navigationTarget: 'employees',
            navigationLabel: 'Open Directory',
          ),
          suggestions: const ['Employee directory', 'Today attendance'],
        );
      }

      final q = (search ?? '').trim().toLowerCase();
      final matched = q.isEmpty
          ? active
          : all.where((e) {
              final hay = [
                _empFullName(e),
                e['employeeId'],
                e['employee_id'],
                e['department'],
                e['departmentName'],
                e['designation'],
                e['phone'],
              ].map((v) => (v ?? '').toString().toLowerCase()).join(' ');
              return hay.contains(q);
            }).toList();

      final items = matched.take(25).map((e) {
        final code =
            (e['employeeId'] ?? e['employee_id'] ?? '').toString().trim();
        final dept =
            (e['department'] ?? e['departmentName'] ?? 'General').toString();
        final desig = (e['designation'] ?? '').toString().trim();
        final sub = [code, dept, if (desig.isNotEmpty) desig]
            .where((s) => s.isNotEmpty)
            .join(' • ');
        return ChatListItem(
          title: _empFullName(e),
          subtitle: sub,
          status: (e['status'] ?? 'Active').toString(),
        );
      }).toList();

      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text: q.isEmpty
            ? 'Showing ${items.length} of ${active.length} active employees.'
            : matched.isEmpty
                ? 'No employee matched "$search".'
                : 'Found ${matched.length} employee(s) matching "$search".',
        timestamp: timestamp,
        payload: ChatRichPayload(
          title: q.isEmpty ? 'Employee Directory' : 'Matches for "$search"',
          metrics: [
            ChatMetric(label: 'Matched', value: '${matched.length}'),
            ChatMetric(
              label: 'Active Staff',
              value: '${active.length}',
              tone: 'success',
            ),
          ],
          items: items,
          navigationTarget: 'employees',
          navigationLabel: 'Open Directory',
        ),
        suggestions: const ['Today absent', 'Payroll summary'],
      );
    } catch (_) {
      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text: 'Unable to load employee records right now.',
        timestamp: timestamp,
        isError: true,
      );
    }
  }

  static Future<ChatMessage> _executePayrollQuery({
    required HrmsRepository repository,
    required String msgId,
    required String timestamp,
  }) async {
    try {
      final records = await repository.payrollRecords();
      if (records.isEmpty) {
        return ChatMessage(
          id: msgId,
          sender: ChatSender.assistant,
          text: 'No payroll runs recorded for the current period yet.',
          timestamp: timestamp,
          payload: const ChatRichPayload(
            navigationTarget: 'payroll',
            navigationLabel: 'Open Payroll',
          ),
          suggestions: const ['Total employees', 'Today attendance'],
        );
      }

      double grossTotal = 0;
      double netTotal = 0;
      for (final r in records) {
        grossTotal += _toDouble(r['gross_salary'] ?? r['grossSalary']);
        netTotal += _toDouble(r['net_salary'] ?? r['netSalary']);
      }
      final fmt = NumberFormat.currency(
        locale: 'en_IN',
        symbol: '₹',
        decimalDigits: 0,
      );

      final items = records.take(15).map((r) {
        final name =
            (r['employee_name'] ?? r['employeeName'] ?? r['employee_id'] ?? 'Staff')
                .toString();
        final net = _toDouble(r['net_salary'] ?? r['netSalary']);
        final month = (r['month'] ?? r['payroll_month'] ?? '').toString();
        return ChatListItem(
          title: name,
          subtitle: 'Net ${fmt.format(net)}${month.isNotEmpty ? ' • $month' : ''}',
          status: (r['status'] ?? 'Processed').toString(),
        );
      }).toList();

      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text:
            'Payroll summary across ${records.length} record(s): Gross ${fmt.format(grossTotal)}, Net payout ${fmt.format(netTotal)}.',
        timestamp: timestamp,
        payload: ChatRichPayload(
          title: 'Payroll Summary',
          metrics: [
            ChatMetric(label: 'Records', value: '${records.length}'),
            ChatMetric(
              label: 'Net Payout',
              value: fmt.format(netTotal),
              tone: 'success',
            ),
          ],
          items: items,
          navigationTarget: 'payroll',
          navigationLabel: 'Open Payroll',
        ),
        suggestions: const ['Today attendance', 'Pending approvals'],
      );
    } catch (_) {
      return ChatMessage(
        id: msgId,
        sender: ChatSender.assistant,
        text: 'Unable to load payroll records right now.',
        timestamp: timestamp,
        isError: true,
      );
    }
  }

  static Future<String> _buildLiveSnapshot(HrmsRepository repository) async {
    try {
      final snap = await _computeAttendanceSnapshot(repository, istDateIso());
      final absentNames = snap.absent.take(15).map((e) => e.title).join(', ');
      final lateNames = snap.lateList.take(15).map((e) => e.title).join(', ');
      return [
        'Date: ${snap.dateIso}',
        'Total active staff: ${snap.totalStaff}',
        'Present: ${snap.presentTotal} (On Time: ${snap.onTime.length}, Late: ${snap.lateList.length})',
        'Absent: ${snap.absent.length}${absentNames.isNotEmpty ? ' ($absentNames)' : ''}',
        if (lateNames.isNotEmpty) 'Late staff: $lateNames',
        'On Leave: ${snap.onLeave.length}',
      ].join('\n');
    } catch (_) {
      return '';
    }
  }

  static Future<({String text, String? model})?> _tryGemini({
    required HrmsRepository repository,
    required String prompt,
    required String verifiedFacts,
    required String language,
    required List<ChatMessage> history,
  }) async {
    try {
      final compact = history
          .where((m) => m.id != 'msg-welcome' && !m.isError)
          .toList();
      final recent = compact.length > 4
          ? compact.sublist(compact.length - 4)
          : compact;
      final formattedHistory = recent
          .map((m) => {
                'role': m.sender == ChatSender.user ? 'user' : 'model',
                'text': m.text.length > 1500
                    ? m.text.substring(0, 1500)
                    : m.text,
              })
          .toList();

      final raw = await repository.aiGenerate(
        prompt: prompt,
        verifiedFacts: verifiedFacts,
        language: language,
        history: formattedHistory,
      );
      final data = raw['data'] is Map
          ? Map<String, dynamic>.from(raw['data'] as Map)
          : Map<String, dynamic>.from(raw);
      final text = (data['text'] ?? '').toString().trim();
      if (text.isEmpty) return null;
      final model = (data['modelUsed'] ?? '').toString().trim();
      return (text: text, model: model.isNotEmpty ? model : null);
    } catch (_) {
      return null;
    }
  }

  static String _empFullName(Map<String, dynamic> emp) {
    final full = (emp['name'] ?? emp['fullName'] ?? emp['full_name'] ?? '')
        .toString()
        .trim();
    if (full.isNotEmpty) return full;
    final first = (emp['firstName'] ?? emp['first_name'] ?? '').toString().trim();
    final last = (emp['lastName'] ?? emp['last_name'] ?? '').toString().trim();
    final combined = '$first $last'.trim();
    return combined.isNotEmpty ? combined : 'Employee';
  }

  static String _formatTimeShort(String raw) {
    final clean = raw.trim();
    if (clean.isEmpty || clean == '--:--') return '';
    final m = RegExp(r'^(\d{1,2}):(\d{2})').firstMatch(clean);
    if (m == null) return clean;
    final h = int.tryParse(m.group(1)!) ?? 0;
    final min = m.group(2)!;
    final suffix = h >= 12 ? 'PM' : 'AM';
    final h12 = h % 12 == 0 ? 12 : h % 12;
    return '$h12:$min $suffix';
  }

  static double _toDouble(dynamic value) {
    if (value is num) return value.toDouble();
    return double.tryParse((value ?? '').toString()) ?? 0.0;
  }
}
