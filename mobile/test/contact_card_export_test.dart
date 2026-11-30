import 'dart:convert';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/utils/file_share_helper.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/contacts/presentation/contacts_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _InMemorySessionStore implements SecureSessionStore {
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

class _StubAuthController extends AuthController {
  _StubAuthController(this._user);
  final AppUser _user;

  @override
  Future<AppUser?> build() async => _user;
}

const _ceoUser = AppUser(
  id: 'u-ceo',
  employeeId: 'VRM-001',
  name: 'Velmurugan M',
  email: 'ceo@businz.com',
  role: 'CEO',
  department: 'Management',
  designation: 'CEO',
);

final _sampleContacts = <Map<String, dynamic>>[
  {
    'id': 'c-1',
    'customerId': 'CUST-2026-0007',
    'customerName': 'N. Dharmarajan',
    'companyName': 'SVSAP Green Energy (OPC) Pvt. Ltd',
    'designation': 'Founder & Director',
    'contactNumber': '+919385810372',
    'email': 'svsap-green-energy@outlook.com',
    'address': '14, Anna Salai, Chennai',
    'website': 'https://svsapgreen.in',
    'collectedByName': 'Velmurugan M',
    'collectedDate': '2026-11-30',
    'consentStatus': 'Opted In',
    'lastMessageStatus': 'delivered',
  },
  {
    'id': 'c-2',
    'customerId': 'CUST-2026-0008',
    'customerName': 'I. JAYAKUMAR',
    'companyName': 'VOLBOOZTER ENGINEERING LLP',
    'designation': 'Project Engineer',
    'contactNumber': '+919597983414',
    'email': 'gogreen@volboozter.com',
    'address': 'Plot 42, "Industrial" Estate, Coimbatore',
    'collectedByName': 'Velmurugan M',
    'collectedDate': '2026-11-30',
    'consentStatus': 'Unknown',
  },
  {
    'id': 'c-3',
    'customerId': 'CUST-2026-0009',
    'customerName': 'S. REKSHAN RAJA',
    'companyName': 'TRIPLES ENERGY',
    'designation': 'BUSINESS DEVELOPMENT MANAGER',
    'contactNumber': '+917338750574',
    'email': 'solarcbe@triplesev.com',
    'collectedByName': 'Ahilesh K',
    'collectedDate': '2026-11-25',
    'consentStatus': 'Not Opted In',
  },
];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('Contact export payload builders (CSV & Excel)', () {
    test('FileShareHelper.buildCsvBytes handles commas, quotes, newlines and UTF-8 BOM', () {
      final bytes = FileShareHelper.buildCsvBytes(
        headers: const ['Name', 'Notes'],
        rows: const [
          ['Ahilesh, K', 'Quoted "VIP"\nLine 2'],
        ],
      );
      expect(bytes.sublist(0, 3), equals([0xEF, 0xBB, 0xBF]));
      final decoded = utf8.decode(bytes.sublist(3));
      expect(decoded, equals('"Name","Notes"\r\n"Ahilesh, K","Quoted ""VIP""\nLine 2"'));
    });

    test('buildCsvBytes generates UTF-8 BOM RFC-4180 CSV with escaped commas & quotes', () {
      final bytes = buildContactsExportBytes(
        _sampleContacts,
        ContactExportFormat.csv,
      );
      // UTF-8 BOM prefix
      expect(bytes.sublist(0, 3), equals([0xEF, 0xBB, 0xBF]));

      final decoded = utf8.decode(bytes.sublist(3));
      final lines = decoded.split('\r\n');
      expect(lines.length, equals(4)); // header + 3 contacts
      expect(lines.first, contains('"Customer ID"'));
      expect(lines.first, contains('"Customer Name"'));
      expect(lines.first, contains('"WhatsApp Consent Status"'));
      expect(lines[1], contains('"CUST-2026-0007"'));
      expect(lines[1], contains('"N. Dharmarajan"'));
      expect(lines[1], contains('"30/11/2026"'));
      // Embedded double-quotes must be doubled per RFC-4180
      expect(lines[2], contains('""Industrial""'));
      expect(lines[3], contains('"S. REKSHAN RAJA"'));
    });

    test('buildExcelSpreadsheetXml generates valid XML with escaped ampersands and all rows', () {
      final bytes = buildContactsExportBytes(
        _sampleContacts,
        ContactExportFormat.excel,
      );
      final xml = utf8.decode(bytes);
      expect(xml, startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
      expect(xml, contains('<?mso-application progid="Excel.Sheet"?>'));
      expect(xml, contains('<Worksheet ss:Name="Contacts">'));
      expect(xml, contains('Founder &amp; Director'));
      expect(xml, contains('CUST-2026-0007'));
      expect(xml, contains('VOLBOOZTER ENGINEERING LLP'));
      expect(xml, contains('S. REKSHAN RAJA'));
    });
  });

  group('ContactsScreen Mobile CSV & Excel Download UI', () {
    const channel = MethodChannel('com.businz.hrms/document_picker');
    final channelCalls = <MethodCall>[];

    setUp(() {
      channelCalls.clear();
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
        channelCalls.add(call);
        if (call.method == 'saveToDownloads') {
          return 'Downloads/${(call.arguments as Map)['fileName']}';
        }
        return '/cache/${(call.arguments as Map)['fileName']}';
      });
    });

    tearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null);
    });

    Future<void> pumpContactsScreen(WidgetTester tester) async {
      final mockHttp = MockClient((req) async {
        if (req.url.path.endsWith('/customers')) {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'customers': _sampleContacts,
                'total': _sampleContacts.length,
                'page': 1,
                'pageSize': 500,
              },
            }),
            200,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': []}), 200);
      });

      final api = ApiClient(
        sessionStore: _InMemorySessionStore(),
        httpClient: mockHttp,
      );
      final repo = HrmsRepository(api);

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider
                .overrideWith(() => _StubAuthController(_ceoUser)),
            apiClientProvider.overrideWithValue(api),
            hrmsRepositoryProvider.overrideWithValue(repo),
          ],
          child: const MaterialApp(
            home: ContactsScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();
    }

    testWidgets('downloads all contacts as CSV and Excel from toolbar sheet', (tester) async {
      await pumpContactsScreen(tester);

      expect(find.text('3 Contacts'), findsOneWidget);
      expect(find.byKey(const Key('contacts_download_button')), findsOneWidget);

      // 1. Download CSV
      await tester.tap(find.byKey(const Key('contacts_download_button')));
      await tester.pumpAndSettle();

      expect(find.text('Download Contact Data'), findsOneWidget);
      expect(find.byKey(const Key('export_contacts_csv_option')), findsOneWidget);
      expect(find.byKey(const Key('export_contacts_excel_option')), findsOneWidget);

      await tester.tap(find.byKey(const Key('export_contacts_csv_option')));
      await tester.pumpAndSettle();

      expect(channelCalls.length, equals(1));
      expect(channelCalls.first.method, equals('saveToDownloads'));
      final csvArgs = Map<String, dynamic>.from(channelCalls.first.arguments as Map);
      expect(csvArgs['fileName'], endsWith('.csv'));
      expect(csvArgs['mimeType'], equals('text/csv'));
      final csvText = utf8.decode((csvArgs['bytes'] as Uint8List).sublist(3));
      expect(csvText, contains('N. Dharmarajan'));
      expect(csvText, contains('I. JAYAKUMAR'));
      expect(csvText, contains('S. REKSHAN RAJA'));

      // 2. Download Excel
      await tester.tap(find.byKey(const Key('contacts_download_button')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('export_contacts_excel_option')));
      await tester.pumpAndSettle();

      expect(channelCalls.length, equals(2));
      final xlsArgs = Map<String, dynamic>.from(channelCalls[1].arguments as Map);
      expect(xlsArgs['fileName'], endsWith('.xls'));
      expect(xlsArgs['mimeType'], equals('application/vnd.ms-excel'));
      final xlsText = utf8.decode(xlsArgs['bytes'] as Uint8List);
      expect(xlsText, contains('<Workbook'));
      expect(xlsText, contains('SVSAP Green Energy (OPC) Pvt. Ltd'));
    });

    testWidgets('downloads individual contact CSV from detail bottom sheet', (tester) async {
      await pumpContactsScreen(tester);

      await tester.tap(find.text('N. Dharmarajan'));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('contact_detail_download_csv')), findsOneWidget);
      expect(find.byKey(const Key('contact_detail_download_excel')), findsOneWidget);

      await tester.tap(find.byKey(const Key('contact_detail_download_csv')));
      await tester.pumpAndSettle();

      expect(channelCalls.length, equals(1));
      final args = Map<String, dynamic>.from(channelCalls.first.arguments as Map);
      expect(args['fileName'], contains('CUST-2026-0007'));
      expect(args['fileName'], endsWith('.csv'));
      final csvText = utf8.decode((args['bytes'] as Uint8List).sublist(3));
      expect(csvText, contains('N. Dharmarajan'));
      expect(csvText, isNot(contains('I. JAYAKUMAR')));
    });

    testWidgets('filters by selected date from sheet or card tap and downloads only that date CSV & Excel', (tester) async {
      await pumpContactsScreen(tester);

      // 1. Open Date Filter sheet and pick 30/11/2026 (2 contacts)
      await tester.tap(find.byKey(const Key('contacts_date_filter_button')));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('available_date_chip_2026-11-30')), findsOneWidget);
      expect(find.byKey(const Key('available_date_chip_2026-11-25')), findsOneWidget);

      await tester.tap(find.byKey(const Key('available_date_chip_2026-11-30')));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('contacts_selected_date_bar')), findsOneWidget);
      expect(find.text('2 of 3 Contacts'), findsOneWidget);
      expect(find.text('N. Dharmarajan'), findsOneWidget);
      expect(find.text('I. JAYAKUMAR'), findsOneWidget);
      expect(find.text('S. REKSHAN RAJA'), findsNothing);

      // Download CSV for 2026-11-30
      await tester.tap(find.byKey(const Key('contacts_date_csv_button')));
      await tester.pumpAndSettle();

      expect(channelCalls.length, equals(1));
      final csvArgs = Map<String, dynamic>.from(channelCalls.first.arguments as Map);
      expect(csvArgs['fileName'], equals('BUSINZ_Contact_Data_2026-11-30.csv'));
      final csvText = utf8.decode((csvArgs['bytes'] as Uint8List).sublist(3));
      expect(csvText, contains('N. Dharmarajan'));
      expect(csvText, contains('I. JAYAKUMAR'));
      expect(csvText, isNot(contains('S. REKSHAN RAJA')));

      // Download Excel for 2026-11-30
      await tester.tap(find.byKey(const Key('contacts_date_excel_button')));
      await tester.pumpAndSettle();

      expect(channelCalls.length, equals(2));
      final xlsArgs = Map<String, dynamic>.from(channelCalls[1].arguments as Map);
      expect(xlsArgs['fileName'], equals('BUSINZ_Contact_Data_2026-11-30.xls'));
      final xlsText = utf8.decode(xlsArgs['bytes'] as Uint8List);
      expect(xlsText, contains('Date: 30/11/2026'));
      expect(xlsText, contains('N. Dharmarajan'));
      expect(xlsText, isNot(contains('S. REKSHAN RAJA')));

      // 2. Clear date filter, then tap date badge directly on S. REKSHAN RAJA card (25/11/2026)
      await tester.tap(find.byKey(const Key('contacts_date_clear_button')));
      await tester.pumpAndSettle();
      expect(find.text('3 Contacts'), findsOneWidget);

      await tester.ensureVisible(find.byKey(const Key('contact_card_date_CUST-2026-0009')));
      await tester.tap(find.byKey(const Key('contact_card_date_CUST-2026-0009')));
      await tester.pumpAndSettle();

      expect(find.text('1 of 3 Contacts'), findsOneWidget);
      expect(find.text('S. REKSHAN RAJA'), findsOneWidget);
      expect(find.text('N. Dharmarajan'), findsNothing);
    });
  });
}
