import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:pulangaman/features/child/child_location.dart';
import 'package:pulangaman/features/child/panic_status.dart';

final _now = DateTime(2026, 12, 31, 12);

Position _position({Duration age = Duration.zero}) => Position(
      latitude: -6.176,
      longitude: 106.829,
      timestamp: _now.subtract(age),
      accuracy: 5,
      altitude: 0,
      altitudeAccuracy: 0,
      heading: 0,
      headingAccuracy: 0,
      speed: 0,
      speedAccuracy: 0,
    );

void main() {
  group('panicAlertBody', () {
    test('uses the current position', () async {
      final body = await panicAlertBody(
        current: () async => _position(),
        lastKnown: () async => null,
        now: () => _now,
      );
      expect(body, {'lat': -6.176, 'lng': 106.829});
    });

    test('falls back to a recent last known position', () async {
      final body = await panicAlertBody(
        current: () async => throw const PermissionDeniedException(null),
        lastKnown: () async => _position(age: const Duration(minutes: 2)),
        now: () => _now,
      );
      expect(body, {'lat': -6.176, 'lng': 106.829});
    });

    test('sends no position rather than an old one', () async {
      final body = await panicAlertBody(
        current: () async => throw const LocationServiceDisabledException(),
        lastKnown: () async => _position(age: const Duration(hours: 1)),
        now: () => _now,
      );
      expect(body, isEmpty);
    });

    test('sends no position when none is available', () async {
      final body = await panicAlertBody(
        current: () async => throw const PermissionDeniedException(null),
        lastKnown: () async => throw const PermissionDeniedException(null),
        now: () => _now,
      );
      expect(body, isEmpty);
    });

    testWidgets('does not hold the alert back when the phone never answers',
        (tester) async {
      Map<String, dynamic>? body;
      unawaited(panicAlertBody(
        current: () => Completer<Position>().future,
        lastKnown: () => Completer<Position?>().future,
        now: () => _now,
      ).then((value) => body = value));
      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(seconds: 1));
      expect(body, isEmpty);
    });
  });

  test('Android positions do not open the Google accuracy dialog', () {
    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    addTearDown(() => debugDefaultTargetPlatformOverride = null);
    final settings = childLocationSettings(const Duration(seconds: 5));
    expect(settings, isA<AndroidSettings>());
    expect((settings as AndroidSettings).forceLocationManager, isTrue);
    expect(settings.timeLimit, const Duration(seconds: 5));
  });

  group('panicUpdateFrom', () {
    test('ignores the server until the alert has reached it', () {
      expect(
        panicUpdateFrom({'resolved': true, 'status': null}, delivered: false),
        PanicUpdate.none,
      );
    });

    test('keeps an active alert', () {
      expect(
        panicUpdateFrom({'active': true, 'status': 'active'}, delivered: true),
        PanicUpdate.none,
      );
    });

    test('reports the answer and the end of a delivered alert', () {
      expect(
        panicUpdateFrom(
          {'active': false, 'waitingParent': true, 'status': 'parent_responded'},
          delivered: true,
        ),
        PanicUpdate.answered,
      );
      expect(
        panicUpdateFrom({'resolved': true, 'status': null}, delivered: true),
        PanicUpdate.resolved,
      );
    });

    test('does not call an unexpected reply safe', () {
      expect(panicUpdateFrom({}, delivered: true), PanicUpdate.none);
    });
  });
}
