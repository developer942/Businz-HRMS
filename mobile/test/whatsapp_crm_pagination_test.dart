import 'dart:convert';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/whatsapp/presentation/whatsapp_crm_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _MemStore implements SecureSessionStore {
  @override
  Future<String?> readAccessToken() async => 'test-jwt';
  @override
  Future<String?> readRefreshToken() async => null;
  @override
  Future<String?> readProtectedValue(String key) async => null;
  @override
  Future<void> writeProtectedValue(String key, String value) async {}
  @override
  Future<void> deleteProtectedValue(String key) async {}
  @override
  Future<Map<String, dynamic>?> readUser() async => null;
  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {}
  @override
  Future<void> clear() async {}
}

class _StubAuth extends AuthController {
  _StubAuth(this._user);
  final AppUser _user;
  @override
  Future<AppUser?> build() async => _user;
}

const _ceo = AppUser(
  id: 'u-ceo',
  employeeId: 'VRM-001',
  name: 'Velmurugan M',
  email: 'ceo@businz.com',
  role: 'CEO',
  department: 'Management',
  designation: 'CEO',
);

List<Map<String, dynamic>> _buildConversations(int count) {
  final base = DateTime.utc(2027, 1, 2, 10, 0);
  return List.generate(count, (i) {
    final idx = i + 1;
    final ts = base.subtract(Duration(hours: i)).toIso8601String();
    final isClosed = idx == 260 || idx == 275;
    final isUnread = idx == 255;
    return {
      'id': 'conv-$idx',
      'contactId': 'c-$idx',
      'contactName': 'Lead Contact #$idx',
      'contactPhone': '+9198000${idx.toString().padLeft(5, '0')}',
      'status': isClosed ? 'closed' : 'open',
      'lastMessageText': 'Inquiry message #$idx',
      'lastMessageAt': ts,
      'unreadCount': isUnread ? 1 : 0,
    };
  });
}

List<Map<String, dynamic>> _buildContacts(int count) {
  return List.generate(count, (i) {
    final idx = i + 1;
    return {
      'id': 'contact-$idx',
      'name': 'CRM Customer #$idx',
      'phone': '+9197000${idx.toString().padLeft(5, '0')}',
      'category': 'Customers',
      'consentStatus': 'Opted In',
    };
  });
}

void main() {
  testWidgets(
    'WhatsApp Inbox loads all 275 conversations via server pagination and server-side status filters (no 50-chat cap)',
    (tester) async {
      final allConvs = _buildConversations(275);
      final requestedUrls = <Uri>[];

      final mockClient = MockClient((req) async {
        requestedUrls.add(req.url);
        if (req.url.path.endsWith('/crm/conversations')) {
          final status = (req.url.queryParameters['status'] ?? '').toLowerCase();
          final limit = int.tryParse(req.url.queryParameters['limit'] ?? '') ?? 200;
          final offset = int.tryParse(req.url.queryParameters['offset'] ?? '') ?? 0;

          final filtered = allConvs.where((c) {
            if (status.isEmpty || status == 'all') return true;
            if (status == 'unread') return (c['unreadCount'] as int) > 0;
            return c['status'] == status;
          }).toList();

          final page = offset >= filtered.length
              ? const <Map<String, dynamic>>[]
              : filtered.sublist(offset, (offset + limit).clamp(0, filtered.length));

          return http.Response(
            jsonEncode({
              'success': true,
              'data': page,
              'total': filtered.length,
              'counts': {
                'all': allConvs.length,
                'unread': allConvs.where((c) => (c['unreadCount'] as int) > 0).length,
                'open': allConvs.where((c) => c['status'] == 'open').length,
                'closed': allConvs.where((c) => c['status'] == 'closed').length,
              },
            }),
            200,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': []}), 200);
      });

      final api = ApiClient(
        baseUrl: 'https://test.businz.local/api/v1',
        sessionStore: _MemStore(),
        httpClient: mockClient,
      );
      final repo = HrmsRepository(api);

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StubAuth(_ceo)),
            hrmsRepositoryProvider.overrideWithValue(repo),
          ],
          child: const MaterialApp(home: WhatsAppCrmScreen()),
        ),
      );
      await tester.pumpAndSettle();

      // Verify first request uses limit=200 (not 50) & offset=0
      final firstConvReq = requestedUrls.firstWhere(
        (u) => u.path.endsWith('/crm/conversations'),
      );
      expect(firstConvReq.queryParameters['limit'], '200');
      expect(firstConvReq.queryParameters['offset'], '0');

      // Filter chips show live backend counts cleanly alongside labels
      expect(find.text('All'), findsOneWidget);
      expect(find.text('275'), findsOneWidget);
      expect(find.text('Unread'), findsOneWidget);
      expect(find.text('Open'), findsOneWidget);
      expect(find.text('273'), findsOneWidget);
      expect(find.text('Closed'), findsOneWidget);
      expect(find.text('2'), findsOneWidget);

      // Tapping Closed queries server with status=closed and surfaces older chat #260 & #275!
      await tester.tap(find.text('Closed'));
      await tester.pumpAndSettle();

      expect(
        requestedUrls.any(
          (u) =>
              u.path.endsWith('/crm/conversations') &&
              u.queryParameters['status'] == 'closed',
        ),
        isTrue,
      );
      expect(find.text('Lead Contact #260'), findsOneWidget);
      expect(find.text('Lead Contact #275'), findsOneWidget);

      // Tapping Unread queries server with status=unread and surfaces older chat #255!
      await tester.tap(find.text('Unread'));
      await tester.pumpAndSettle();
      expect(find.text('Lead Contact #255'), findsOneWidget);

      // Verify repository pagination fetches page 2 (offset=200) cleanly for all 275 chats
      final p1 = await repo.crmConversationsPage(limit: 200, offset: 0);
      final p2 = await repo.crmConversationsPage(limit: 200, offset: 200);
      expect(p1.items.length, 200);
      expect(p2.items.length, 75);
      expect(p1.items.length + p2.items.length, 275);
      expect(p2.items.last['contactName'], 'Lead Contact #275');
    },
  );

  test(
    'HrmsRepository crmAllContacts fetches every contact across pages past 300',
    () async {
      final allContacts = _buildContacts(620);
      final mockClient = MockClient((req) async {
        if (req.url.path.endsWith('/crm/contacts')) {
          final limit = int.tryParse(req.url.queryParameters['limit'] ?? '') ?? 200;
          final offset = int.tryParse(req.url.queryParameters['offset'] ?? '') ?? 0;
          final slice = offset >= allContacts.length
              ? const <Map<String, dynamic>>[]
              : allContacts.sublist(
                  offset,
                  (offset + limit).clamp(0, allContacts.length),
                );
          return http.Response(
            jsonEncode({
              'success': true,
              'data': slice,
              'total': allContacts.length,
            }),
            200,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': []}), 200);
      });

      final repo = HrmsRepository(
        ApiClient(
          baseUrl: 'https://test.businz.local/api/v1',
          sessionStore: _MemStore(),
          httpClient: mockClient,
        ),
      );

      final fetched = await repo.crmAllContacts(pageSize: 250);
      expect(fetched.length, 620);
      expect(fetched.first['name'], 'CRM Customer #1');
      expect(fetched.last['name'], 'CRM Customer #620');
    },
  );

  testWidgets(
    'WhatsAppChatScreen supports Load older messages when conversation exceeds 100 messages',
    (tester) async {
      // 130 messages in chronological order (1 = oldest, 130 = newest)
      final base = DateTime.utc(2027, 1, 1, 9, 0);
      final allMsgs = List.generate(130, (i) {
        final idx = i + 1;
        return {
          'id': 'msg-$idx',
          'senderType': idx.isEven ? 'agent' : 'customer',
          'contentType': 'text',
          'contentText': 'Chat message #$idx',
          'status': 'read',
          'createdAt': base.add(Duration(minutes: idx)).toIso8601String(),
        };
      });

      final mockClient = MockClient((req) async {
        if (req.url.path.endsWith('/crm/conversations/conv-long/messages')) {
          final limit = int.tryParse(req.url.queryParameters['limit'] ?? '') ?? 100;
          final offset = int.tryParse(req.url.queryParameters['offset'] ?? '') ?? 0;
          // Mirror backend SQL: ORDER BY created_at DESC LIMIT $limit OFFSET $offset, then reverse()
          final desc = allMsgs.reversed.toList();
          final slice = offset >= desc.length
              ? const <Map<String, dynamic>>[]
              : desc
                  .sublist(offset, (offset + limit).clamp(0, desc.length))
                  .reversed
                  .toList();
          return http.Response(
            jsonEncode({'success': true, 'data': slice}),
            200,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': []}), 200);
      });

      final repo = HrmsRepository(
        ApiClient(
          baseUrl: 'https://test.businz.local/api/v1',
          sessionStore: _MemStore(),
          httpClient: mockClient,
        ),
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StubAuth(_ceo)),
            hrmsRepositoryProvider.overrideWithValue(repo),
          ],
          child: const MaterialApp(
            home: WhatsAppChatScreen(
              conversation: {
                'id': 'conv-long',
                'contactId': 'c-1',
                'contactName': 'Long Thread Customer',
                'contactPhone': '+919999999999',
                'status': 'open',
              },
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Latest message #130 is shown immediately
      expect(find.text('Chat message #130'), findsOneWidget);

      // Scroll to the top of the reverse ListView to reveal "Load older messages"
      await tester.scrollUntilVisible(
        find.text('Load older messages'),
        500,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('Load older messages'), findsOneWidget);

      // Tap Load older messages -> loads messages #1..#30 cleanly
      await tester.tap(find.text('Load older messages'));
      await tester.pumpAndSettle();

      // Button disappears once all older messages are loaded
      expect(find.text('Load older messages'), findsNothing);

      // Scroll further up to verify oldest message #1 is now rendered
      await tester.scrollUntilVisible(
        find.text('Chat message #1'),
        500,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('Chat message #1'), findsOneWidget);
    },
  );
}
