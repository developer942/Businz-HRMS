import 'dart:convert';
import 'dart:typed_data';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/permission_matrix.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/whatsapp/presentation/whatsapp_crm_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _MemStore implements SecureSessionStore {
  @override
  Future<String?> readAccessToken() async => 'test-token';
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

class _FakeWhatsAppRepo extends HrmsRepository {
  _FakeWhatsAppRepo({
    this.broadcastCreateThrows = false,
    this.softFailSend = false,
  }) : super(ApiClient(sessionStore: _MemStore()));

  final bool broadcastCreateThrows;
  final bool softFailSend;
  final List<Map<String, dynamic>> sentPayloads = [];
  final List<String> sentChatTexts = [];
  Map<String, dynamic>? savedDraftPayload;
  Map<String, dynamic>? updatedContactPayload;
  String? submittedTemplateId;
  String? lastConsentStatus;
  String? lastConversationStatus;

  @override
  Future<CrmConversationsPage> crmConversationsPage({
    String? search,
    String? status,
    int limit = 200,
    int offset = 0,
  }) async {
    final all = await crmConversations(search: search);
    final st = (status ?? '').trim().toLowerCase();
    final filtered = all.where((r) {
      if (st.isEmpty || st == 'all') return true;
      if (st == 'unread') {
        return (int.tryParse('${r['unreadCount'] ?? 0}') ?? 0) > 0;
      }
      return '${r['status'] ?? 'open'}'.toLowerCase() == st;
    }).toList();
    final slice = offset >= filtered.length
        ? const <Map<String, dynamic>>[]
        : filtered.sublist(
            offset,
            (offset + limit).clamp(0, filtered.length),
          );
    return CrmConversationsPage(
      items: slice,
      total: filtered.length,
      allCount: all.length,
      unreadCount: all
          .where((r) => (int.tryParse('${r['unreadCount'] ?? 0}') ?? 0) > 0)
          .length,
      openCount: all
          .where((r) => '${r['status'] ?? 'open'}'.toLowerCase() == 'open')
          .length,
      closedCount: all
          .where((r) => '${r['status'] ?? 'open'}'.toLowerCase() == 'closed')
          .length,
    );
  }

  @override
  Future<List<Map<String, dynamic>>> crmMessagesPage(
    String conversationId, {
    int limit = 100,
    int offset = 0,
  }) async {
    if (offset > 0) return const [];
    return crmMessages(conversationId);
  }

  @override
  Future<CrmContactsPage> crmContactsPage({
    String? search,
    String? category,
    int limit = 200,
    int offset = 0,
  }) async {
    final all = await crmContacts(
      search: search,
      category: category,
      limit: limit,
    );
    final slice = offset >= all.length
        ? const <Map<String, dynamic>>[]
        : all.sublist(offset, (offset + limit).clamp(0, all.length));
    return CrmContactsPage(items: slice, total: all.length);
  }

  @override
  Future<List<Map<String, dynamic>>> crmConversations({String? search}) async {
    final nowIso = DateTime.now().toUtc().toIso8601String();
    final rows = <Map<String, dynamic>>[
      {
        'id': 'conv-1',
        'contactId': 'c-1',
        'contactName': 'MRS. SUJTHA',
        'contactPhone': '+916304554163',
        'contactCategory': 'Customers',
        'contactConsent': 'Opted In',
        'status': 'open',
        'lastMessageText': 'HDG mounting structure 2x5',
        'lastMessageAt': nowIso,
        'unreadCount': 2,
      },
      {
        'id': 'conv-2',
        'contactId': 'c-2',
        'contactName': 'Borem Srinivas',
        'contactPhone': '+919902228907',
        'status': 'closed',
        'lastMessageText': 'Dear Sir/Madam',
        'lastMessageAt': nowIso,
        'unreadCount': 0,
      },
    ];
    if (search == null || search.trim().isEmpty) return rows;
    final q = search.trim().toLowerCase();
    return rows
        .where((r) =>
            r['contactName'].toString().toLowerCase().contains(q) ||
            r['contactPhone'].toString().toLowerCase().contains(q))
        .toList();
  }

  @override
  Future<List<Map<String, dynamic>>> crmMessages(String conversationId) async {
    final nowIso = DateTime.now().toUtc().toIso8601String();
    return [
      {
        'id': 'msg-out-1',
        'senderType': 'agent',
        'contentType': 'text',
        'contentText': 'Hello! Welcome to VRM Structures.',
        'status': 'read',
        'createdAt': nowIso,
      },
      {
        'id': 'msg-in-1',
        'senderType': 'customer',
        'contentType': 'text',
        'contentText': 'HDG mounting structure 2x5 cost plz',
        'status': 'delivered',
        'createdAt': nowIso,
      },
    ];
  }

  @override
  Future<Map<String, dynamic>> markCrmConversationRead(String id) async =>
      {'success': true};

  @override
  Future<Map<String, dynamic>> sendCrmMessage(
      String conversationId, String text) async {
    sentChatTexts.add(text);
    return {'success': true};
  }

  @override
  Future<Map<String, dynamic>> crmContactDetail(String idOrPhone) async => {
        'id': 'c-1',
        'name': 'MRS. SUJTHA',
        'phone': '+916304554163',
        'email': 'sujtha@ammamarketing.in',
        'companyName': 'AMMA MARKETING',
        'designation': 'Procurement Lead',
        'category': 'Customers',
        'sourceType': 'INBOUND_CHAT',
        'consentStatus': lastConsentStatus ?? 'Opted In',
        'notes': 'Requested HDG solar mounting quotation',
        'tags': [
          {'id': 't1', 'name': 'Solar Lead', 'color': '#0E7490'},
        ],
      };

  @override
  Future<Map<String, dynamic>> recordCrmConsent(
    String contactId, {
    String consentStatus = 'Opted In',
    String source = 'Mobile CRM Broadcast',
  }) async {
    lastConsentStatus = consentStatus;
    return {'success': true};
  }

  @override
  Future<Map<String, dynamic>> updateCrmConversationStatus(
      String id, String status) async {
    lastConversationStatus = status;
    return {'success': true};
  }

  @override
  Future<Map<String, dynamic>> upsertCrmContact(
      Map<String, dynamic> payload) async {
    updatedContactPayload = payload;
    return {'success': true, ...payload};
  }

  @override
  Future<List<Map<String, dynamic>>> crmTemplates() async => const [
        {
          'id': 'tmpl-1',
          'name': 'vrm_promo_doc',
          'category': 'MARKETING',
          'language': 'en',
          'status': 'APPROVED',
          'headerType': 'DOCUMENT',
          'headerContent': 'VRM_Product_Catalogue.pdf',
          'headerExample': ['https://hrms.businz.com/VRM_Product_Catalogue.pdf'],
          'bodyText': 'Hello {{1}}, please review our brochure.',
          'bodyExampleValues': ['Velmurugan'],
        },
        {
          'id': 'tmpl-2',
          'name': 'expo_vrmstructures1',
          'category': 'MARKETING',
          'language': 'en',
          'status': 'DRAFT',
          'headerType': 'IMAGE',
          'headerContent':
              'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          'bodyText': 'Hi {{1}}, visit our solar mounting stall!',
          'bodyExampleValues': ['Karthik'],
          'footerText': 'VRM Structures India',
          'buttons': [
            {'type': 'URL', 'text': 'Visit Website'},
          ],
        },
      ];

  @override
  Future<List<Map<String, dynamic>>> crmContacts({
    String? search,
    String? category,
    int limit = 300,
  }) async =>
      const [
        {
          'id': 'c-1',
          'name': 'Velmurugan M',
          'companyName': 'Internal Staff',
          'phone': '9884330789',
          'consentStatus': 'Opted In',
          'category': 'Internal Staff',
        },
        {
          'id': 'c-2',
          'name': 'Opted Out User',
          'companyName': 'External',
          'phone': '9999999999',
          'consentStatus': 'Opted Out',
        },
      ];

  @override
  Future<Map<String, dynamic>> createCrmBroadcast(
      Map<String, dynamic> payload) async {
    if (broadcastCreateThrows) {
      throw Exception('Forbidden');
    }
    return {
      'success': true,
      'data': {'id': 'bc-123'}
    };
  }

  @override
  Future<Map<String, dynamic>> updateCrmBroadcastStatus(
          String id, String status) async =>
      {'success': true};

  @override
  Future<Map<String, dynamic>> sendCrmTemplate(
      Map<String, dynamic> payload) async {
    sentPayloads.add(payload);
    if (softFailSend) {
      return {
        'success': true,
        'data': {
          'id': 'm-1',
          'status': 'failed',
          'failureReason':
              '{"code":131053,"message":"Downloading media from weblink failed with http code 403"}',
        },
      };
    }
    return {
      'success': true,
      'data': {'id': 'm-1', 'status': 'sent'},
    };
  }

  @override
  Future<Map<String, dynamic>> saveCrmTemplateDraft(
      Map<String, dynamic> payload) async {
    savedDraftPayload = payload;
    return {
      'success': true,
      'data': {'id': 'tmpl-new-99', ...payload},
    };
  }

  @override
  Future<Map<String, dynamic>> submitCrmTemplate(String id) async {
    submittedTemplateId = id;
    return {'success': true};
  }
}

void main() {
  group('WhatsApp template header media helpers', () {
    test('detects accurate MIME types and builds base64 Data URLs', () {
      expect(
        detectTemplateHeaderMimeType('banner.png', 'IMAGE'),
        'image/png',
      );
      expect(
        detectTemplateHeaderMimeType('promo.mp4', 'VIDEO'),
        'video/mp4',
      );
      expect(
        detectTemplateHeaderMimeType('catalogue.pdf', 'DOCUMENT'),
        'application/pdf',
      );
      expect(
        detectTemplateHeaderMimeType('proposal.docx', 'DOCUMENT'),
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );

      final bytes = Uint8List.fromList(utf8.encode('%PDF-1.7 sample'));
      final dataUrl = buildTemplateHeaderDataUrl(
        bytes: bytes,
        fileName: 'catalogue.pdf',
        headerType: 'DOCUMENT',
      );
      expect(
        dataUrl,
        startsWith('data:application/pdf;base64,'),
      );
      expect(maxTemplateHeaderBytes('IMAGE'), 5 * 1024 * 1024);
      expect(maxTemplateHeaderBytes('VIDEO'), 16 * 1024 * 1024);
      expect(maxTemplateHeaderBytes('DOCUMENT'), 25 * 1024 * 1024);
    });
  });

  group('WhatsAppCampaignBuilderScreen', () {
    testWidgets(
      'removes Save draft, auto-selects template & sends bulk even if createBroadcast returns 403',
      (tester) async {
        final repo = _FakeWhatsAppRepo(broadcastCreateThrows: true);
        await tester.pumpWidget(
          ProviderScope(
            overrides: [hrmsRepositoryProvider.overrideWithValue(repo)],
            child: const MaterialApp(home: WhatsAppCampaignBuilderScreen()),
          ),
        );
        await tester.pumpAndSettle();

        // Save draft button must be removed
        expect(find.text('Save draft'), findsNothing);
        expect(find.text('Send Bulk (0)'), findsOneWidget);

        // Select opted-in contact without manually touching campaign name or template dropdown
        final mainScroll = find.byType(Scrollable).first;
        final checkbox = find.text('Velmurugan M');
        await tester.scrollUntilVisible(checkbox, 300, scrollable: mainScroll);
        await tester.tap(checkbox);
        await tester.pumpAndSettle();

        expect(find.text('Send Bulk (1)'), findsOneWidget);
        await tester.tap(find.text('Send Bulk (1)'));
        await tester.pumpAndSettle();

        // Confirm send dialog appears immediately (no silent form failure!)
        expect(find.text('Send broadcast campaign?'), findsOneWidget);
        await tester.tap(find.text('Confirm send'));
        await tester.pumpAndSettle();

        expect(repo.sentPayloads, hasLength(1));
        expect(repo.sentPayloads.first['templateName'], 'vrm_promo_doc');
        expect(repo.sentPayloads.first['contactId'], 'c-1');
        expect(repo.sentPayloads.first['bodyParameters'], ['Velmurugan M']);
        // Document header includes filename for Meta Cloud API
        final headerParams =
            repo.sentPayloads.first['headerParameters'] as List;
        expect(
          (headerParams.first as Map)['document']['filename'],
          'VRM_Product_Catalogue.pdf',
        );
        expect(find.text('Bulk campaign completed'), findsOneWidget);
        expect(find.textContaining('1 sent to Meta. 0 failures.'), findsOneWidget);
      },
    );

    testWidgets(
      'reports Meta soft-failed HTTP 201 responses accurately instead of counting them sent',
      (tester) async {
        final repo = _FakeWhatsAppRepo(softFailSend: true);
        await tester.pumpWidget(
          ProviderScope(
            overrides: [hrmsRepositoryProvider.overrideWithValue(repo)],
            child: const MaterialApp(home: WhatsAppCampaignBuilderScreen()),
          ),
        );
        await tester.pumpAndSettle();

        final mainScroll = find.byType(Scrollable).first;
        final checkbox = find.text('Velmurugan M');
        await tester.scrollUntilVisible(checkbox, 300, scrollable: mainScroll);
        await tester.tap(checkbox);
        await tester.pumpAndSettle();

        await tester.tap(find.text('Send Bulk (1)'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Confirm send'));
        await tester.pumpAndSettle();

        expect(find.text('Bulk campaign failed'), findsOneWidget);
        expect(find.textContaining('0 sent to Meta. 1 failure.'), findsOneWidget);
        expect(find.textContaining('HTTP 403'), findsOneWidget);
      },
    );
  });

  group('WhatsAppTemplateBuilderScreen media upload', () {
    testWidgets(
      'uploads DOCUMENT, VIDEO, and IMAGE files and submits base64 Data URL to backend',
      (tester) async {
        final repo = _FakeWhatsAppRepo();
        final pdfBytes = Uint8List.fromList(utf8.encode('%PDF-1.7 brochure'));
        await tester.pumpWidget(
          ProviderScope(
            overrides: [hrmsRepositoryProvider.overrideWithValue(repo)],
            child: MaterialApp(
              home: WhatsAppTemplateBuilderScreen(
                mediaPicker: (headerType, source) async {
                  if (headerType == 'DOCUMENT') {
                    return PickedTemplateMedia(
                      fileName: 'VRM_Brochure.pdf',
                      bytes: pdfBytes,
                      headerType: headerType,
                    );
                  }
                  return null;
                },
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        // Fill template name
        await tester.enterText(
          find.widgetWithText(TextFormField, 'Template name'),
          'brochure_update_v1',
        );

        // Switch Header type -> IMAGE and verify upload buttons appear
        await tester.tap(find.text('NONE'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('IMAGE').last);
        await tester.pumpAndSettle();
        expect(find.text('Gallery'), findsOneWidget);
        expect(find.text('Camera'), findsOneWidget);
        expect(find.text('Files'), findsOneWidget);

        // Switch Header type -> VIDEO and verify video upload buttons appear
        await tester.tap(find.text('IMAGE'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('VIDEO').last);
        await tester.pumpAndSettle();
        expect(find.text('Gallery Video'), findsOneWidget);
        expect(find.text('Browse Video'), findsOneWidget);

        // Switch Header type -> DOCUMENT and upload PDF
        await tester.tap(find.text('VIDEO'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('DOCUMENT').last);
        await tester.pumpAndSettle();
        expect(find.text('Upload PDF / Document'), findsOneWidget);

        await tester.tap(find.text('Upload PDF / Document'));
        await tester.pumpAndSettle();
        expect(find.text('VRM_Brochure.pdf'), findsAtLeastNWidgets(1));

        // Fill body text
        final mainScroll = find.byType(Scrollable).first;
        final bodyField = find.widgetWithText(TextFormField, 'Message body');
        await tester.scrollUntilVisible(bodyField, 300, scrollable: mainScroll);
        await tester.enterText(bodyField, 'Check out our updated brochure!');

        // Tap Submit to Meta and confirm
        final submitBtn = find.text('Submit to Meta');
        await tester.scrollUntilVisible(submitBtn, 300, scrollable: mainScroll);
        await tester.tap(submitBtn);
        await tester.pumpAndSettle();
        expect(find.text('Submit to Meta?'), findsOneWidget);
        await tester.tap(find.text('Submit'));
        await tester.pumpAndSettle();

        expect(repo.savedDraftPayload, isNotNull);
        expect(repo.savedDraftPayload!['headerType'], 'DOCUMENT');
        expect(repo.savedDraftPayload!['headerContent'], 'VRM_Brochure.pdf');
        final examples = repo.savedDraftPayload!['headerExample'] as List;
        expect(examples, hasLength(1));
        expect(
          examples.first,
          startsWith('data:application/pdf;base64,'),
        );
        expect(repo.submittedTemplateId, 'tmpl-new-99');
      },
    );
  });

  group('WhatsApp-style Inbox, Full-screen Chat & Contact Profile', () {
    testWidgets(
      'Inbox filters unread/closed, opens full-screen WhatsApp chat without "| delivered" on customer bubbles, and opens Contact Info profile from header',
      (tester) async {
        tester.view.physicalSize = const Size(390, 844);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        final repo = _FakeWhatsAppRepo();
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              hrmsRepositoryProvider.overrideWithValue(repo),
              permissionProvider.overrideWith(
                (_) async => const PermissionMatrix(
                  moduleActions: {'whatsapp_crm': {'*'}},
                  specialPermissions: {},
                  dataAccess: 'all',
                ),
              ),
            ],
            child: const MaterialApp(home: WhatsAppCrmScreen()),
          ),
        );
        await tester.pumpAndSettle();

        // Both conversations visible with unread badge "2"
        expect(find.text('MRS. SUJTHA'), findsOneWidget);
        expect(find.text('Borem Srinivas'), findsOneWidget);
        expect(find.text('2'), findsAtLeastNWidgets(1));

        // Quick Unread filter hides read/closed conversation
        await tester.tap(find.text('Unread'));
        await tester.pumpAndSettle();
        expect(find.text('MRS. SUJTHA'), findsOneWidget);
        expect(find.text('Borem Srinivas'), findsNothing);

        // Tap conversation -> pushes full-screen WhatsAppChatScreen
        await tester.tap(find.text('MRS. SUJTHA'));
        await tester.pumpAndSettle();

        expect(find.byType(WhatsAppChatScreen), findsOneWidget);
        expect(find.text('Today'), findsOneWidget); // Date separator pill
        expect(find.text('Hello! Welcome to VRM Structures.'), findsOneWidget);
        expect(find.text('HDG mounting structure 2x5 cost plz'), findsOneWidget);
        // Never show raw "| delivered" or "| read" text!
        expect(find.textContaining('| delivered'), findsNothing);
        expect(find.textContaining('| read'), findsNothing);
        // Real WhatsApp double-tick icon shown for outgoing read message
        expect(find.byIcon(Icons.done_all_rounded), findsOneWidget);

        // Send a reply message from the WhatsApp composer
        await tester.enterText(
          find.widgetWithText(TextField, 'Message'),
          'Sending quotation shortly!',
        );
        await tester.tap(find.byIcon(Icons.send_rounded));
        await tester.pumpAndSettle();
        expect(repo.sentChatTexts, ['Sending quotation shortly!']);

        // Tap chat header -> opens full Contact Info profile screen!
        await tester.tap(find.byKey(const Key('wa_chat_profile_header')));
        await tester.pumpAndSettle();

        expect(find.byType(WhatsAppContactProfileScreen), findsOneWidget);
        expect(find.text('Contact Info'), findsOneWidget);
        expect(find.text('AMMA MARKETING'), findsAtLeastNWidgets(1));
        expect(find.text('sujtha@ammamarketing.in'), findsOneWidget);

        // Quick action tiles visible
        expect(find.text('Message'), findsOneWidget);
        expect(find.text('Call'), findsOneWidget);
        expect(find.text('Template'), findsOneWidget);
        expect(find.text('Copy'), findsOneWidget);

        // Scroll to verify Tags, Notes & Toggle Opt-In consent directly from profile
        final profileScroll = find.byType(Scrollable).last;
        await tester.drag(profileScroll, const Offset(0, -320));
        await tester.pumpAndSettle();
        expect(find.text('Solar Lead'), findsOneWidget);
        expect(
          find.text('Requested HDG solar mounting quotation'),
          findsOneWidget,
        );

        final optOutBtn = find.widgetWithText(TextButton, 'Opt Out');
        await tester.tap(optOutBtn);
        await tester.pumpAndSettle();
        expect(repo.lastConsentStatus, 'Not Opted In');
      },
    );

    test(
      'normalizeCrmMediaUrl and resolveMessageHeaderImageUrl handle http://, relative /api/v1/crm/public-media, data URIs, and template lookup fallback',
      () {
        const tinyPng =
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

        // Upgrades legacy http://hrms.businz.com/... URLs to https:// (Android blocks cleartext HTTP)
        expect(
          normalizeCrmMediaUrl(
            'http://hrms.businz.com/api/v1/crm/public-media/83ba362f-2d29-4ef6-ae75-ba337be774bc',
          ),
          'https://hrms.businz.com/api/v1/crm/public-media/83ba362f-2d29-4ef6-ae75-ba337be774bc',
        );

        // Resolves relative public-media paths against API origin
        expect(
          normalizeCrmMediaUrl(
            '/api/v1/crm/public-media/abc-123',
            apiOrigin: 'https://hrms.businz.com',
          ),
          'https://hrms.businz.com/api/v1/crm/public-media/abc-123',
        );

        // Keeps valid data:image base64 URIs
        expect(normalizeCrmMediaUrl(tinyPng), tinyPng);

        // Rejects Meta CDN 403 URLs
        expect(
          normalizeCrmMediaUrl(
            'https://scontent.whatsapp.net/v/t61.29466-34/sample.jpg',
          ),
          '',
        );

        // Resolves http:// template message header image to https://
        expect(
          resolveMessageHeaderImageUrl({
            'contentType': 'template',
            'templateName': 'expo_vrmstructures1',
            'mediaUrl':
                'http://hrms.businz.com/api/v1/crm/public-media/83ba362f-2d29-4ef6-ae75-ba337be774bc',
          }),
          'https://hrms.businz.com/api/v1/crm/public-media/83ba362f-2d29-4ef6-ae75-ba337be774bc',
        );

        // Falls back to matched template header image when historical message has no mediaUrl
        expect(
          resolveMessageHeaderImageUrl(
            {
              'contentType': 'template',
              'templateName': 'expo_vrmstructures1',
              'mediaUrl': '',
            },
            templatesByName: {
              'expo_vrmstructures1': {
                'name': 'expo_vrmstructures1',
                'headerType': 'IMAGE',
                'headerContent': '/api/v1/crm/public-media/from-template',
              },
            },
            apiOrigin: 'https://hrms.businz.com',
          ),
          'https://hrms.businz.com/api/v1/crm/public-media/from-template',
        );
      },
    );

    testWidgets(
      'WhatsAppChatScreen renders template header image in chat bubble',
      (tester) async {
        tester.view.physicalSize = const Size(412, 915);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        const tinyPng =
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

        final chatRepo = _TemplateImageChatRepo(tinyPng);
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              hrmsRepositoryProvider.overrideWithValue(chatRepo),
            ],
            child: const MaterialApp(
              home: WhatsAppChatScreen(
                conversation: {
                  'id': 'conv-tmpl',
                  'contactId': 'c-1',
                  'contactName': 'MRS. SUJTHA',
                  'contactPhone': '+916304554163',
                  'status': 'open',
                },
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.byKey(const Key('wa_message_header_image')), findsOneWidget);
        expect(find.text('expo vrmstructures1'), findsOneWidget);
      },
    );

    testWidgets(
      'Templates tab shows status filters, summary KPIs, header image preview, and actions',
      (tester) async {
        tester.view.physicalSize = const Size(412, 915);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        final repo = _FakeWhatsAppRepo();
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              hrmsRepositoryProvider.overrideWithValue(repo),
              permissionProvider.overrideWith(
                (_) async => const PermissionMatrix(
                  moduleActions: {'whatsapp_crm': {'*'}},
                  specialPermissions: {},
                  dataAccess: 'all',
                ),
              ),
            ],
            child: const MaterialApp(home: WhatsAppCrmScreen()),
          ),
        );
        await tester.pumpAndSettle();

        final templatesTab = find.text('Templates');
        await tester.ensureVisible(templatesTab);
        await tester.pumpAndSettle();
        await tester.tap(templatesTab);
        await tester.pumpAndSettle();

        expect(find.text('Total'), findsOneWidget);
        expect(find.text('Approved'), findsWidgets);
        expect(find.text('Draft'), findsOneWidget);
        expect(find.text('expo_vrmstructures1'), findsOneWidget);
        expect(find.text('Header Image'), findsOneWidget);
        expect(find.text('Preview'), findsWidgets);

        // Filter by Draft shows only expo_vrmstructures1
        final draftFilter = find.text('Draft');
        await tester.ensureVisible(draftFilter);
        await tester.pumpAndSettle();
        await tester.tap(draftFilter);
        await tester.pumpAndSettle();
        expect(find.text('expo_vrmstructures1'), findsOneWidget);
        expect(find.text('vrm_promo_doc'), findsNothing);
      },
    );
  });
}

class _TemplateImageChatRepo extends _FakeWhatsAppRepo {
  _TemplateImageChatRepo(this.dataUri);
  final String dataUri;

  @override
  Future<List<Map<String, dynamic>>> crmMessages(String conversationId) async =>
      [
        {
          'id': 'msg-tmpl-1',
          'senderType': 'agent',
          'contentType': 'template',
          'templateName': 'expo_vrmstructures1',
          'mediaUrl': dataUri,
          'contentText': 'Hi MRS. SUJTHA, visit our solar mounting stall!',
          'status': 'read',
          'createdAt': DateTime.now().toUtc().toIso8601String(),
        },
      ];
}
