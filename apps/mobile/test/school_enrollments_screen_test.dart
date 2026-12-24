import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:pulangaman/core/network/api_client.dart';
import 'package:pulangaman/features/auth/auth_controller.dart';
import 'package:pulangaman/features/parent/school_enrollments_screen.dart';
import 'package:pulangaman/l10n/app_localizations.dart';

/// In-memory API: records the decisions and applies them to the list.
class _FakeApi {
  _FakeApi(this.entries);

  List<Map<String, dynamic>> entries;
  final List<String> posts = [];
  int failWith = 0;

  http.Client get client => MockClient((request) async {
        if (request.method == 'POST') {
          posts.add(request.url.path);
          if (failWith != 0) return http.Response('{"error":"x"}', failWith);
          final parts = request.url.pathSegments;
          final id = parts[parts.length - 2];
          if (parts.last == 'approve') {
            entries.firstWhere((e) => e['id'] == id)['status'] = 'approved';
          } else {
            entries.removeWhere((e) => e['id'] == id);
          }
          return http.Response('{"ok":true}', 200);
        }
        if (failWith != 0) return http.Response('{"error":"x"}', failWith);
        return http.Response(jsonEncode({'enrollments': entries}), 200);
      });
}

Map<String, dynamic> _entry(String status) => {
      'id': 'e1',
      'childId': 'c1',
      'childName': 'Andi',
      'schoolId': 's1',
      'schoolName': 'SD Uji',
      'schoolAddress': 'Jl. Melati 1',
      'grade': 4,
      'status': status,
    };

Future<void> _pump(WidgetTester tester, _FakeApi fake) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(
          ApiClient(client: fake.client, baseUrl: 'http://test.local'),
        ),
      ],
      child: const MaterialApp(
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        locale: Locale('id'),
        home: SchoolEnrollmentsScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('approving a request makes it the current school', (tester) async {
    final fake = _FakeApi([_entry('pending')]);
    await _pump(tester, fake);
    expect(find.text('SD Uji'), findsOneWidget);
    expect(find.text('Jl. Melati 1'), findsOneWidget);
    expect(find.textContaining('Andi'), findsOneWidget);

    await tester.tap(find.byKey(const Key('school_approve_e1')));
    await tester.pumpAndSettle();
    expect(fake.posts, isEmpty, reason: 'sharing needs a confirmation');
    await tester.tap(find.byKey(const Key('school_confirm')));
    await tester.pumpAndSettle();

    expect(fake.posts, ['/api/v1/school-enrollments/e1/approve']);
    expect(find.byKey(const Key('school_approve_e1')), findsNothing);
    expect(find.byKey(const Key('school_leave_e1')), findsOneWidget);
  });

  testWidgets('declining removes the request', (tester) async {
    final fake = _FakeApi([_entry('pending')]);
    await _pump(tester, fake);
    await tester.tap(find.byKey(const Key('school_decline_e1')));
    await tester.pumpAndSettle();
    expect(fake.posts, ['/api/v1/school-enrollments/e1/decline']);
    expect(find.text('SD Uji'), findsNothing);
  });

  testWidgets('leaving asks first, and cancel keeps the school', (tester) async {
    final fake = _FakeApi([_entry('approved')]);
    await _pump(tester, fake);
    await tester.tap(find.byKey(const Key('school_leave_e1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Batal'));
    await tester.pumpAndSettle();
    expect(fake.posts, isEmpty);

    await tester.tap(find.byKey(const Key('school_leave_e1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('school_confirm')));
    await tester.pumpAndSettle();
    expect(fake.posts, ['/api/v1/school-enrollments/e1/leave']);
    expect(find.text('SD Uji'), findsNothing);
  });

  testWidgets('a failed load offers a retry instead of an empty list',
      (tester) async {
    final fake = _FakeApi([_entry('pending')])..failWith = 500;
    await _pump(tester, fake);
    expect(find.byKey(const Key('school_retry')), findsOneWidget);
    fake.failWith = 0;
    await tester.tap(find.byKey(const Key('school_retry')));
    await tester.pumpAndSettle();
    expect(find.text('SD Uji'), findsOneWidget);
  });

  testWidgets('a failed decision keeps the request and says so',
      (tester) async {
    final fake = _FakeApi([_entry('pending')]);
    await _pump(tester, fake);
    fake.failWith = 500;
    await tester.tap(find.byKey(const Key('school_decline_e1')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('SD Uji'), findsOneWidget);
    expect(find.byType(SnackBar), findsOneWidget);
  });
}
