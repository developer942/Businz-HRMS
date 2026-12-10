import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../app/providers.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../../core/widgets/apple_glass.dart';
import '../../auth/application/auth_controller.dart';
import '../application/chatbot_engine.dart';

class ChatBotScreen extends ConsumerStatefulWidget {
  const ChatBotScreen({
    super.key,
    this.onNavigateTab,
  });

  final ValueChanged<String>? onNavigateTab;

  @override
  ConsumerState<ChatBotScreen> createState() => _ChatBotScreenState();
}

class _ChatBotScreenState extends ConsumerState<ChatBotScreen> {
  final TextEditingController _inputController = TextEditingController();
  final ScrollController _scrollController = ScrollController();
  final FocusNode _inputFocusNode = FocusNode();
  final Map<String, String> _listFilters = {};

  final List<ChatMessage> _messages = [];
  bool _isSending = false;
  bool _hasInputText = false;
  bool _isFocused = false;
  String? _copiedId;

  static const _quickTiles =
      <({String label, String subtitle, String query, IconData icon, Color tint})>[
    (
      label: 'Today Absent',
      subtitle: 'Missing punches',
      query: 'Today absent',
      icon: Icons.person_off_rounded,
      tint: Color(0xFFEF4444),
    ),
    (
      label: 'Attendance',
      subtitle: 'Daily summary',
      query: 'Today attendance summary',
      icon: Icons.fact_check_rounded,
      tint: Color(0xFF22C55E),
    ),
    (
      label: 'Late Arrivals',
      subtitle: 'Late check-ins',
      query: 'Who is late today?',
      icon: Icons.schedule_rounded,
      tint: Color(0xFFF59E0B),
    ),
    (
      label: 'Approvals',
      subtitle: 'Leaves & claims',
      query: 'Pending approvals',
      icon: Icons.approval_rounded,
      tint: Color(0xFF0EA5E9),
    ),
    (
      label: 'Overdue Tasks',
      subtitle: 'Past due items',
      query: 'Show overdue tasks',
      icon: Icons.assignment_late_rounded,
      tint: Color(0xFFF97316),
    ),
    (
      label: 'Employees',
      subtitle: 'Staff directory',
      query: 'Total employees count',
      icon: Icons.groups_rounded,
      tint: Color(0xFF2DD4BF),
    ),
  ];

  @override
  void initState() {
    super.initState();
    _inputController.addListener(_onInputChanged);
    _inputFocusNode.addListener(_onFocusChanged);
  }

  @override
  void dispose() {
    _inputController.removeListener(_onInputChanged);
    _inputFocusNode.removeListener(_onFocusChanged);
    _inputController.dispose();
    _scrollController.dispose();
    _inputFocusNode.dispose();
    super.dispose();
  }

  void _onInputChanged() {
    final next = _inputController.text.trim().isNotEmpty;
    if (next != _hasInputText && mounted) {
      setState(() => _hasInputText = next);
    }
  }

  void _onFocusChanged() {
    if (_inputFocusNode.hasFocus != _isFocused && mounted) {
      setState(() => _isFocused = _inputFocusNode.hasFocus);
    }
  }

  void _resetChat() {
    setState(() {
      _messages.clear();
      _listFilters.clear();
      _isSending = false;
    });
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scrollController.hasClients) return;
      _scrollController.animateTo(
        _scrollController.position.maxScrollExtent,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOutCubic,
      );
    });
  }

  Future<void> _sendMessage([String? preset]) async {
    final text = (preset ?? _inputController.text).trim();
    if (text.isEmpty || _isSending) return;

    final userMsg = ChatMessage(
      id: 'user-${DateTime.now().microsecondsSinceEpoch}',
      sender: ChatSender.user,
      text: text,
      timestamp: ChatBotEngine.formatNowTime(),
    );

    final historySnapshot = List<ChatMessage>.from(_messages);

    setState(() {
      _messages.add(userMsg);
      _isSending = true;
      if (preset == null) {
        _inputController.clear();
      }
    });
    _scrollToBottom();

    try {
      final repo = ref.read(hrmsRepositoryProvider);
      final reply = await ChatBotEngine.processQuery(
        prompt: text,
        repository: repo,
        history: historySnapshot,
      );
      if (!mounted) return;
      setState(() {
        _messages.add(reply);
        _isSending = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _messages.add(
          ChatMessage(
            id: 'err-${DateTime.now().microsecondsSinceEpoch}',
            sender: ChatSender.assistant,
            text:
                'Unable to reach the server right now. Please check your internet and try again.',
            timestamp: ChatBotEngine.formatNowTime(),
            isError: true,
          ),
        );
        _isSending = false;
      });
    }
    _scrollToBottom();
  }

  Future<void> _copyMessage(ChatMessage msg) async {
    await Clipboard.setData(ClipboardData(text: msg.text));
    if (!mounted) return;
    setState(() => _copiedId = msg.id);
    Future.delayed(const Duration(seconds: 2), () {
      if (mounted && _copiedId == msg.id) {
        setState(() => _copiedId = null);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(authControllerProvider).value;
    if (user == null || !user.isCeo) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.shield_outlined,
                size: 46,
                color: Theme.of(context).colorScheme.onSurfaceVariant,
              ),
              const SizedBox(height: 12),
              Text(
                'Executive Access Only',
                style: Theme.of(context).textTheme.titleMedium,
              ),
              const SizedBox(height: 6),
              Text(
                'BUSINZ Chat Bot is enabled strictly for the CEO workspace.',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ],
          ),
        ),
      );
    }

    final isDark = Theme.of(context).brightness == Brightness.dark;
    // Scaffold(extendBody: true) already injects the floating bottom dock height
    // into MediaQuery.paddingOf(context).bottom when the keyboard is closed,
    // and shrinks body to the keyboard top (bottom padding = 0) when open.
    final bottomSafe = MediaQuery.paddingOf(context).bottom;
    final composerBottomPadding = bottomSafe + 10.0;

    final primaryText =
        isDark ? const Color(0xFFF8FAFC) : const Color(0xFF0F172A);
    final secondaryText =
        isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);
    final accentColor =
        isDark ? const Color(0xFF2DD4BF) : AppTokens.brandPrimary;
    final subtleBorder = isDark
        ? Colors.white.withValues(alpha: 0.11)
        : const Color(0xFFE2E8F0);
    final glassFill = isDark
        ? const Color(0xFF10202E).withValues(alpha: 0.86)
        : Colors.white.withValues(alpha: 0.94);

    return Column(
      children: [
        // Subtle status bar when conversation is active
        if (_messages.isNotEmpty) ...[
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: Row(
              children: [
                Container(
                  width: 7,
                  height: 7,
                  decoration: const BoxDecoration(
                    shape: BoxShape.circle,
                    color: Color(0xFF22C55E),
                  ),
                ),
                const SizedBox(width: 7),
                Expanded(
                  child: Text(
                    'Live HRMS Connected',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      color: secondaryText,
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                InkWell(
                  key: const Key('chatbot-reset-btn'),
                  borderRadius: BorderRadius.circular(999),
                  onTap: _resetChat,
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 11,
                      vertical: 5,
                    ),
                    decoration: BoxDecoration(
                      color: glassFill,
                      borderRadius: BorderRadius.circular(999),
                      border: Border.all(color: subtleBorder),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          Icons.add_comment_outlined,
                          size: 13.5,
                          color: accentColor,
                        ),
                        const SizedBox(width: 5),
                        Text(
                          'New Chat',
                          style: TextStyle(
                            fontSize: 11.5,
                            fontWeight: FontWeight.w600,
                            color: primaryText,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
          Divider(height: 1, color: subtleBorder),
        ],

        // Main body: Clean Welcome Hub OR Live Conversation Feed
        Expanded(
          child: _messages.isEmpty
              ? _WelcomeHub(
                  isDark: isDark,
                  primaryText: primaryText,
                  secondaryText: secondaryText,
                  accentColor: accentColor,
                  subtleBorder: subtleBorder,
                  glassFill: glassFill,
                  onTapTile: (q) => _sendMessage(q),
                )
              : ListView.builder(
                  controller: _scrollController,
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 14),
                  itemCount: _messages.length + (_isSending ? 1 : 0),
                  itemBuilder: (context, index) {
                    if (_isSending && index == _messages.length) {
                      return _TypingIndicatorCard(
                        glassFill: glassFill,
                        subtleBorder: subtleBorder,
                        accentColor: accentColor,
                        secondaryText: secondaryText,
                      );
                    }
                    final msg = _messages[index];
                    return Padding(
                      padding: const EdgeInsets.only(bottom: 14),
                      child: msg.sender == ChatSender.user
                          ? _UserMessageBubble(msg: msg)
                          : _AssistantMessageCard(
                              msg: msg,
                              isDark: isDark,
                              primaryText: primaryText,
                              secondaryText: secondaryText,
                              accentColor: accentColor,
                              subtleBorder: subtleBorder,
                              glassFill: glassFill,
                              isCopied: _copiedId == msg.id,
                              filterText: _listFilters[msg.id] ?? '',
                              onFilterChanged: (v) =>
                                  setState(() => _listFilters[msg.id] = v),
                              onCopy: () => _copyMessage(msg),
                              onTapSuggestion:
                                  _isSending ? null : (s) => _sendMessage(s),
                              onNavigateModule: widget.onNavigateTab,
                            ),
                    );
                  },
                ),
        ),

        // Clean single-line pill bottom composer
        Padding(
          padding: EdgeInsets.fromLTRB(16, 8, 16, composerBottomPadding),
          child: Container(
            key: const Key('chatbot-composer-bar'),
            padding: const EdgeInsets.fromLTRB(16, 4, 5, 4),
            decoration: BoxDecoration(
              color: isDark ? const Color(0xFF102130) : Colors.white,
              borderRadius: BorderRadius.circular(26),
              border: Border.all(
                color: _isFocused ? accentColor : subtleBorder,
                width: _isFocused ? 1.35 : 1.0,
              ),
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: isDark ? 0.28 : 0.07),
                  blurRadius: 12,
                  offset: const Offset(0, 3),
                ),
              ],
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                Expanded(
                  child: TextField(
                    key: const Key('chatbot-input-field'),
                    controller: _inputController,
                    focusNode: _inputFocusNode,
                    textInputAction: TextInputAction.send,
                    textAlignVertical: TextAlignVertical.center,
                    minLines: 1,
                    maxLines: 3,
                    onSubmitted: (_) => _sendMessage(),
                    style: TextStyle(
                      fontSize: 14,
                      color: primaryText,
                      fontWeight: FontWeight.w500,
                      height: 1.3,
                    ),
                    decoration: InputDecoration(
                      hintText: 'Ask attendance, tasks, payroll...',
                      hintMaxLines: 1,
                      hintStyle: TextStyle(
                        fontSize: 13.5,
                        color: secondaryText,
                      ),
                      border: InputBorder.none,
                      enabledBorder: InputBorder.none,
                      focusedBorder: InputBorder.none,
                      filled: false,
                      isDense: true,
                      contentPadding: const EdgeInsets.symmetric(vertical: 10),
                    ),
                  ),
                ),
                const SizedBox(width: 6),
                AnimatedContainer(
                  duration: const Duration(milliseconds: 160),
                  width: 36,
                  height: 36,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: (_hasInputText && !_isSending)
                        ? AppTokens.brandPrimary
                        : AppTokens.brandPrimary.withValues(alpha: 0.38),
                  ),
                  child: Material(
                    color: Colors.transparent,
                    shape: const CircleBorder(),
                    child: InkWell(
                      key: const Key('chatbot-send-btn'),
                      customBorder: const CircleBorder(),
                      onTap: _isSending ? null : () => _sendMessage(),
                      child: const Icon(
                        Icons.arrow_upward_rounded,
                        size: 19,
                        color: Colors.white,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _WelcomeHub extends StatelessWidget {
  const _WelcomeHub({
    required this.isDark,
    required this.primaryText,
    required this.secondaryText,
    required this.accentColor,
    required this.subtleBorder,
    required this.glassFill,
    required this.onTapTile,
  });

  final bool isDark;
  final Color primaryText;
  final Color secondaryText;
  final Color accentColor;
  final Color subtleBorder;
  final Color glassFill;
  final ValueChanged<String> onTapTile;

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Compact Executive Assistant banner (avoids duplicating AppBar title)
          BusinzGlossCard(
            borderRadius: 18,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
            child: Row(
              children: [
                Container(
                  width: 42,
                  height: 42,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    gradient: const LinearGradient(
                      colors: AppTokens.glossyBrandGradient,
                      begin: Alignment.topLeft,
                      end: Alignment.bottomRight,
                    ),
                    boxShadow: [
                      BoxShadow(
                        color: AppTokens.brandPrimary.withValues(alpha: 0.32),
                        blurRadius: 12,
                        offset: const Offset(0, 3),
                      ),
                    ],
                  ),
                  child: const Icon(
                    Icons.smart_toy_rounded,
                    size: 21,
                    color: Colors.white,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Executive Assistant',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w800,
                          color: primaryText,
                          letterSpacing: -0.2,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        'Live HRMS answers in English, Tamil & Tanglish',
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12,
                          color: secondaryText,
                          height: 1.3,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 18),
          Text(
            'Quick Executive Queries',
            style: TextStyle(
              fontSize: 12.5,
              fontWeight: FontWeight.w700,
              color: secondaryText,
              letterSpacing: 0.2,
            ),
          ),
          const SizedBox(height: 10),
          GridView.builder(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            itemCount: _ChatBotScreenState._quickTiles.length,
            gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: 2,
              crossAxisSpacing: 10,
              mainAxisSpacing: 10,
              childAspectRatio: 2.35,
            ),
            itemBuilder: (context, idx) {
              final tile = _ChatBotScreenState._quickTiles[idx];
              return Material(
                color: Colors.transparent,
                child: InkWell(
                  borderRadius: BorderRadius.circular(15),
                  onTap: () => onTapTile(tile.query),
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 10,
                    ),
                    decoration: BoxDecoration(
                      color: glassFill,
                      borderRadius: BorderRadius.circular(15),
                      border: Border.all(color: subtleBorder),
                    ),
                    child: Row(
                      children: [
                        Container(
                          width: 32,
                          height: 32,
                          decoration: BoxDecoration(
                            color: tile.tint.withValues(
                              alpha: isDark ? 0.18 : 0.12,
                            ),
                            borderRadius: BorderRadius.circular(9),
                          ),
                          child: Icon(tile.icon, size: 17, color: tile.tint),
                        ),
                        const SizedBox(width: 9),
                        Expanded(
                          child: Column(
                            mainAxisAlignment: MainAxisAlignment.center,
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              FittedBox(
                                fit: BoxFit.scaleDown,
                                alignment: Alignment.centerLeft,
                                child: Text(
                                  tile.label,
                                  maxLines: 1,
                                  style: TextStyle(
                                    fontSize: 12.5,
                                    fontWeight: FontWeight.w700,
                                    color: primaryText,
                                  ),
                                ),
                              ),
                              const SizedBox(height: 2),
                              FittedBox(
                                fit: BoxFit.scaleDown,
                                alignment: Alignment.centerLeft,
                                child: Text(
                                  tile.subtitle,
                                  maxLines: 1,
                                  style: TextStyle(
                                    fontSize: 10.5,
                                    color: secondaryText,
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
              );
            },
          ),
        ],
      ),
    );
  }
}

class _UserMessageBubble extends StatelessWidget {
  const _UserMessageBubble({required this.msg});
  final ChatMessage msg;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.end,
      children: [
        Flexible(
          child: Container(
            constraints: BoxConstraints(
              maxWidth: MediaQuery.sizeOf(context).width * 0.78,
            ),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: const BoxDecoration(
              color: AppTokens.brandPrimary,
              borderRadius: BorderRadius.only(
                topLeft: Radius.circular(18),
                topRight: Radius.circular(4),
                bottomLeft: Radius.circular(18),
                bottomRight: Radius.circular(18),
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Text(
                  msg.text,
                  style: const TextStyle(
                    fontSize: 14,
                    color: Colors.white,
                    height: 1.38,
                    fontWeight: FontWeight.w500,
                  ),
                ),
                const SizedBox(height: 3),
                Text(
                  msg.timestamp,
                  style: TextStyle(
                    fontSize: 10,
                    color: Colors.white.withValues(alpha: 0.78),
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _AssistantMessageCard extends StatelessWidget {
  const _AssistantMessageCard({
    required this.msg,
    required this.isDark,
    required this.primaryText,
    required this.secondaryText,
    required this.accentColor,
    required this.subtleBorder,
    required this.glassFill,
    required this.isCopied,
    required this.filterText,
    required this.onFilterChanged,
    required this.onCopy,
    required this.onTapSuggestion,
    required this.onNavigateModule,
  });

  final ChatMessage msg;
  final bool isDark;
  final Color primaryText;
  final Color secondaryText;
  final Color accentColor;
  final Color subtleBorder;
  final Color glassFill;
  final bool isCopied;
  final String filterText;
  final ValueChanged<String> onFilterChanged;
  final VoidCallback onCopy;
  final ValueChanged<String>? onTapSuggestion;
  final ValueChanged<String>? onNavigateModule;

  Color _toneColor(String tone) => switch (tone) {
        'success' => const Color(0xFF22C55E),
        'warning' => const Color(0xFFF59E0B),
        'danger' => const Color(0xFFEF4444),
        _ => accentColor,
      };

  @override
  Widget build(BuildContext context) {
    final payload = msg.payload;
    final subSurface = isDark
        ? Colors.white.withValues(alpha: 0.05)
        : const Color(0xFFF8FAFC);

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: glassFill,
        borderRadius: const BorderRadius.only(
          topLeft: Radius.circular(6),
          topRight: Radius.circular(18),
          bottomLeft: Radius.circular(18),
          bottomRight: Radius.circular(18),
        ),
        border: Border.all(
          color: msg.isError
              ? const Color(0xFFEF4444).withValues(alpha: 0.5)
              : subtleBorder,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // Top label + copy icon
          Row(
            children: [
              Container(
                width: 22,
                height: 22,
                decoration: const BoxDecoration(
                  shape: BoxShape.circle,
                  color: AppTokens.brandPrimary,
                ),
                child: const Icon(
                  Icons.smart_toy_rounded,
                  size: 13,
                  color: Colors.white,
                ),
              ),
              const SizedBox(width: 7),
              Expanded(
                child: Text(
                  msg.modelBadge != null ? 'BUSINZ AI' : 'BUSINZ Chat Bot',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w700,
                    color: accentColor,
                  ),
                ),
              ),
              InkWell(
                borderRadius: BorderRadius.circular(8),
                onTap: onCopy,
                child: Padding(
                  padding: const EdgeInsets.all(4),
                  child: Icon(
                    isCopied ? Icons.check_rounded : Icons.copy_rounded,
                    size: 15,
                    color: isCopied ? const Color(0xFF22C55E) : secondaryText,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),

          // Summary text
          Text(
            msg.text,
            style: TextStyle(
              fontSize: 13.5,
              color: primaryText,
              height: 1.45,
            ),
          ),

          // Equal-width KPI strip
          if (payload != null && payload.metrics.isNotEmpty) ...[
            const SizedBox(height: 12),
            Row(
              children: [
                for (var i = 0; i < payload.metrics.length; i++) ...[
                  if (i > 0) const SizedBox(width: 8),
                  Expanded(
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 9,
                      ),
                      decoration: BoxDecoration(
                        color: subSurface,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: subtleBorder),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          FittedBox(
                            fit: BoxFit.scaleDown,
                            alignment: Alignment.centerLeft,
                            child: Text(
                              payload.metrics[i].value,
                              style: TextStyle(
                                fontSize: 16.5,
                                fontWeight: FontWeight.w800,
                                color: _toneColor(payload.metrics[i].tone),
                              ),
                            ),
                          ),
                          const SizedBox(height: 3),
                          FittedBox(
                            fit: BoxFit.scaleDown,
                            alignment: Alignment.centerLeft,
                            child: Text(
                              payload.metrics[i].label,
                              maxLines: 1,
                              style: TextStyle(
                                fontSize: 10.5,
                                fontWeight: FontWeight.w600,
                                color: secondaryText,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ],

          // Mobile-native list card (zero cramped horizontal tables!)
          if (payload != null && payload.items.isNotEmpty) ...[
            const SizedBox(height: 12),
            _MobileRecordsListCard(
              title: payload.title ?? 'Records',
              items: payload.items,
              isDark: isDark,
              subSurface: subSurface,
              subtleBorder: subtleBorder,
              primaryText: primaryText,
              secondaryText: secondaryText,
              accentColor: accentColor,
              filterText: filterText,
              onFilterChanged: onFilterChanged,
            ),
          ],

          // Clean module deep-link
          if (payload != null &&
              payload.navigationTarget != null &&
              onNavigateModule != null) ...[
            const SizedBox(height: 10),
            InkWell(
              borderRadius: BorderRadius.circular(10),
              onTap: () => onNavigateModule!(payload.navigationTarget!),
              child: Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 7,
                ),
                decoration: BoxDecoration(
                  color: accentColor.withValues(alpha: isDark ? 0.14 : 0.10),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(
                    color: accentColor.withValues(alpha: 0.35),
                  ),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      payload.navigationLabel ?? 'Open Module',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w700,
                        color: accentColor,
                      ),
                    ),
                    const SizedBox(width: 5),
                    Icon(
                      Icons.arrow_forward_rounded,
                      size: 14,
                      color: accentColor,
                    ),
                  ],
                ),
              ),
            ),
          ],

          // Follow-up chips
          if (msg.suggestions.isNotEmpty && onTapSuggestion != null) ...[
            const SizedBox(height: 10),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: msg.suggestions
                  .map(
                    (s) => InkWell(
                      borderRadius: BorderRadius.circular(999),
                      onTap: () => onTapSuggestion!(s),
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 5,
                        ),
                        decoration: BoxDecoration(
                          color: subSurface,
                          borderRadius: BorderRadius.circular(999),
                          border: Border.all(color: subtleBorder),
                        ),
                        child: Text(
                          s,
                          style: TextStyle(
                            fontSize: 11.5,
                            fontWeight: FontWeight.w600,
                            color: primaryText,
                          ),
                        ),
                      ),
                    ),
                  )
                  .toList(growable: false),
            ),
          ],

          const SizedBox(height: 6),
          Align(
            alignment: Alignment.centerRight,
            child: Text(
              msg.timestamp,
              style: TextStyle(fontSize: 10, color: secondaryText),
            ),
          ),
        ],
      ),
    );
  }
}

class _MobileRecordsListCard extends StatelessWidget {
  const _MobileRecordsListCard({
    required this.title,
    required this.items,
    required this.isDark,
    required this.subSurface,
    required this.subtleBorder,
    required this.primaryText,
    required this.secondaryText,
    required this.accentColor,
    required this.filterText,
    required this.onFilterChanged,
  });

  final String title;
  final List<ChatListItem> items;
  final bool isDark;
  final Color subSurface;
  final Color subtleBorder;
  final Color primaryText;
  final Color secondaryText;
  final Color accentColor;
  final String filterText;
  final ValueChanged<String> onFilterChanged;

  @override
  Widget build(BuildContext context) {
    final q = filterText.trim().toLowerCase();
    final visible = q.isEmpty
        ? items
        : items
            .where((it) =>
                it.title.toLowerCase().contains(q) ||
                it.subtitle.toLowerCase().contains(q) ||
                it.status.toLowerCase().contains(q))
            .toList(growable: false);

    return Container(
      decoration: BoxDecoration(
        color: subSurface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: subtleBorder),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    '$title (${visible.length})',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w700,
                      color: primaryText,
                    ),
                  ),
                ),
              ],
            ),
          ),
          if (items.length > 5)
            Padding(
              padding: const EdgeInsets.fromLTRB(10, 0, 10, 8),
              child: TextField(
                onChanged: onFilterChanged,
                style: TextStyle(fontSize: 12.5, color: primaryText),
                decoration: InputDecoration(
                  hintText: 'Filter list...',
                  hintStyle: TextStyle(fontSize: 12, color: secondaryText),
                  prefixIcon: Icon(
                    Icons.search_rounded,
                    size: 16,
                    color: secondaryText,
                  ),
                  prefixIconConstraints: const BoxConstraints(
                    minWidth: 34,
                    minHeight: 34,
                  ),
                  isDense: true,
                  filled: true,
                  fillColor:
                      isDark ? const Color(0xFF0C1822) : Colors.white,
                  contentPadding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 8,
                  ),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                    borderSide: BorderSide(color: subtleBorder),
                  ),
                  enabledBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                    borderSide: BorderSide(color: subtleBorder),
                  ),
                ),
              ),
            ),
          Divider(height: 1, color: subtleBorder),
          for (var i = 0; i < visible.take(15).length; i++) ...[
            if (i > 0) Divider(height: 1, indent: 52, color: subtleBorder),
            _MobileRecordTile(
              item: visible[i],
              isDark: isDark,
              primaryText: primaryText,
              secondaryText: secondaryText,
              accentColor: accentColor,
            ),
          ],
          if (visible.isEmpty)
            Padding(
              padding: const EdgeInsets.all(14),
              child: Text(
                'No matching records.',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 12, color: secondaryText),
              ),
            ),
        ],
      ),
    );
  }
}

class _MobileRecordTile extends StatelessWidget {
  const _MobileRecordTile({
    required this.item,
    required this.isDark,
    required this.primaryText,
    required this.secondaryText,
    required this.accentColor,
  });

  final ChatListItem item;
  final bool isDark;
  final Color primaryText;
  final Color secondaryText;
  final Color accentColor;

  @override
  Widget build(BuildContext context) {
    final lower = item.status.toLowerCase();
    final (bg, fg) = (lower == 'present' ||
            lower == 'approved' ||
            lower == 'active' ||
            lower == 'completed' ||
            lower == 'processed')
        ? (
            isDark ? const Color(0xFF14532D).withValues(alpha: 0.45) : const Color(0xFFDCFCE7),
            isDark ? const Color(0xFF4ADE80) : const Color(0xFF15803D),
          )
        : (lower == 'late' ||
                lower == 'pending' ||
                lower == 'leave' ||
                lower == 'on leave' ||
                lower.contains('progress'))
            ? (
                isDark ? const Color(0xFF78350F).withValues(alpha: 0.45) : const Color(0xFFFEF3C7),
                isDark ? const Color(0xFFFBBF24) : const Color(0xFFB45309),
              )
            : (
                isDark ? const Color(0xFF7F1D1D).withValues(alpha: 0.48) : const Color(0xFFFEE2E2),
                isDark ? const Color(0xFFF87171) : const Color(0xFFB91C1C),
              );

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
      child: Row(
        children: [
          Container(
            width: 32,
            height: 32,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: accentColor.withValues(alpha: isDark ? 0.16 : 0.11),
            ),
            alignment: Alignment.center,
            child: Text(
              initialsOf(item.title),
              style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w800,
                color: accentColor,
              ),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  item.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w700,
                    color: primaryText,
                  ),
                ),
                const SizedBox(height: 1.5),
                Text(
                  item.subtitle,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 11.5,
                    color: secondaryText,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3.5),
            decoration: BoxDecoration(
              color: bg,
              borderRadius: BorderRadius.circular(999),
            ),
            child: Text(
              item.status,
              style: TextStyle(
                fontSize: 10.5,
                fontWeight: FontWeight.w700,
                color: fg,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _TypingIndicatorCard extends StatelessWidget {
  const _TypingIndicatorCard({
    required this.glassFill,
    required this.subtleBorder,
    required this.accentColor,
    required this.secondaryText,
  });

  final Color glassFill;
  final Color subtleBorder;
  final Color accentColor;
  final Color secondaryText;

  @override
  Widget build(BuildContext context) {
    return Align(
      alignment: Alignment.centerLeft,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
        decoration: BoxDecoration(
          color: glassFill,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: subtleBorder),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            SizedBox(
              width: 14,
              height: 14,
              child: CircularProgressIndicator(
                strokeWidth: 2,
                color: accentColor,
              ),
            ),
            const SizedBox(width: 9),
            Text(
              'Fetching live HRMS data...',
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w500,
                color: secondaryText,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
