import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:pulangaman/core/theme.dart';
import 'package:pulangaman/features/child/child_beranda_tab.dart';
import 'package:pulangaman/l10n/app_localizations.dart';

/// The child home screen with every optional card showing.
Widget _home({
  required bool refresh,
  VoidCallback? onPanic,
  bool onCooldown = false,
  bool undelivered = false,
  bool needsNotice = true,
  VoidCallback? onRequestNotice,
}) =>
    MaterialApp(
      theme: refresh
          ? ThemeData(extensions: const [VisualRefreshTheme()])
          : ThemeData(),
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      locale: const Locale('id'),
      home: Scaffold(
        appBar: AppBar(),
        bottomNavigationBar: const SizedBox(height: 80),
        body: ChildBerandaTab(
          childName: 'Andi',
          tracking: true,
          points: 0,
          streak: 0,
          usageAccess: false,
          accessibility: false,
          todayUsageSeconds: 0,
          status: 'Pelacakan aktif',
          panicInFlight: false,
          panicOnCooldown: onCooldown,
          panicUndelivered: undelivered,
          reminderCount: 0,
          exactAlarmOk: false,
          onPanicTap: onPanic ?? () {},
          onOpenUsageSettings: () {},
          onOpenAccessibilitySettings: () {},
          onOpenReminderPermissions: () {},
          onOpenScreenTab: () {},
          onOpenRewards: () {},
          onOpenRemindersSheet: () {},
          onOpenScreenPermissionSetup: () {},
          needsNotice: needsNotice,
          onRequestNotice: onRequestNotice,
          needsAlwaysLocation: true,
          onRequestAlwaysLocation: () {},
          sharedWithLabel: 'Lokasi dibagikan ke Ibu',
          empConfigured: true,
          empActive: true,
          homeByAckVisible: true,
          onHomeByAck: () {},
          onStartTrip: () {},
        ),
      ),
    );

void main() {
  for (final phone in const [Size(360, 640), Size(411, 891)]) {
    for (final refresh in [true, false]) {
      testWidgets(
        'panic button needs no scrolling on ${phone.width}x${phone.height}, '
        'refresh $refresh',
        (tester) async {
          tester.view.physicalSize = phone;
          tester.view.devicePixelRatio = 1;
          tester.view.padding = const FakeViewPadding(top: 24);
          addTearDown(tester.view.reset);
          await tester.pumpWidget(_home(refresh: refresh));

          final button = find.text('TOMBOL PANIK');
          expect(button, findsOneWidget);
          final circle = find.ancestor(
            of: button,
            matching: find.byWidgetPredicate(
              (w) => w is Material && w.shape is CircleBorder,
            ),
          );
          final visible = tester.getRect(find.byType(ListView));
          expect(
            tester.getRect(circle).bottom,
            lessThanOrEqualTo(visible.bottom),
          );
        },
      );
    }
  }

  for (final refresh in [true, false]) {
    testWidgets('says sent only once the alert arrived, refresh $refresh',
        (tester) async {
      final l10n = lookupAppLocalizations(const Locale('id'));
      await tester.pumpWidget(
        _home(refresh: refresh, onCooldown: true, undelivered: true),
      );
      expect(find.text(l10n.panicSendFailedRetrying), findsOneWidget);
      expect(find.text(l10n.panicCooldownMessage), findsNothing);

      await tester.pumpWidget(_home(refresh: refresh, onCooldown: true));
      expect(find.text(l10n.panicCooldownMessage), findsOneWidget);
    });
  }

  for (final refresh in [true, false]) {
    testWidgets('asks for notifications while they are off, refresh $refresh',
        (tester) async {
      tester.view.physicalSize = const Size(411, 2400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final l10n = lookupAppLocalizations(const Locale('id'));
      var asked = 0;
      await tester.pumpWidget(
        _home(refresh: refresh, onRequestNotice: () => asked++),
      );
      await tester.tap(find.text(l10n.noticeNeededAction));
      expect(asked, 1);

      await tester.pumpWidget(_home(refresh: refresh, needsNotice: false));
      expect(find.text(l10n.noticeNeededTitle), findsNothing);
    });
  }

  testWidgets('holding the panic button sends one alert', (tester) async {
    var alerts = 0;
    await tester.pumpWidget(_home(refresh: true, onPanic: () => alerts++));

    final hold =
        await tester.startGesture(tester.getCenter(find.text('TOMBOL PANIK')));
    await tester.pump();
    await tester.pump(const Duration(seconds: 2));
    expect(alerts, 0);
    await tester.pump(const Duration(milliseconds: 1100));
    await hold.up();
    await tester.pump();
    expect(alerts, 1);
  });
}
