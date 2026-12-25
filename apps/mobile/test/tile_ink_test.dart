import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:pulangaman/core/network/api_client.dart';
import 'package:pulangaman/core/theme.dart';
import 'package:pulangaman/features/auth/auth_controller.dart';
import 'package:pulangaman/features/parent/children_controller.dart';
import 'package:pulangaman/features/parent/zones_screen.dart';
import 'package:pulangaman/features/screentime/screen_time_screen.dart';
import 'package:pulangaman/l10n/app_localizations.dart';

/// The framework reports an error when a coloured box sits between a tappable
/// tile and its nearest Material, so building these screens is the check.
void main() {
  Widget buildApp({
    required Map<String, dynamic> response,
    required Widget home,
    List<ThemeExtension<dynamic>> extensions = const [],
  }) {
    final api = ApiClient(
      client: MockClient(
        (_) async => http.Response(jsonEncode(response), 200),
      ),
      baseUrl: 'http://test.local',
    );
    return ProviderScope(
      overrides: [apiClientProvider.overrideWithValue(api)],
      child: MaterialApp(
        theme: ThemeData(extensions: extensions),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        locale: const Locale('id'),
        home: home,
      ),
    );
  }

  testWidgets('screen time limit switch shows its ink and toggles',
      (tester) async {
    await tester.pumpWidget(
      buildApp(
        response: const {},
        home: ScreenTimeRulesScreen(
          child: ChildSummary(id: 'child-1', name: 'Andi'),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final tile = find.byType(SwitchListTile);
    expect(tester.widget<SwitchListTile>(tile).value, isTrue);
    await tester.tap(tile);
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(tile).value, isFalse);
  });

  testWidgets('place search results show their ink', (tester) async {
    await tester.pumpWidget(
      buildApp(
        extensions: const [VisualRefreshTheme()],
        response: const {
          'places': [
            {
              'placeId': 'p1',
              'name': 'SD Contoh',
              'address': 'Jalan Contoh 1',
              'lat': -6.2,
              'lng': 106.8,
            },
          ],
        },
        home: const Scaffold(
          body: PlaceSearchSheet(title: 'Cari', hint: 'Nama tempat'),
        ),
      ),
    );
    await tester.enterText(find.byType(TextField), 'SD');
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pump();

    expect(find.widgetWithText(ListTile, 'SD Contoh'), findsOneWidget);
  });
}
