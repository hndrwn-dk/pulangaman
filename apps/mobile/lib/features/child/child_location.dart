import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';

const _panicPositionWait = Duration(seconds: 5);
const _lastKnownWait = Duration(seconds: 1);
const _lastKnownMaxAge = Duration(minutes: 5);

/// On Android this reads positions straight from the system. Google's location
/// client opens an accuracy dialog on every request while accuracy is off.
LocationSettings childLocationSettings(Duration timeLimit) {
  if (defaultTargetPlatform == TargetPlatform.android) {
    return AndroidSettings(
      accuracy: LocationAccuracy.high,
      forceLocationManager: true,
      timeLimit: timeLimit,
    );
  }
  return LocationSettings(
    accuracy: LocationAccuracy.high,
    timeLimit: timeLimit,
  );
}

/// Request body for a panic alert. It has no position when the phone cannot
/// give a current one in time, so the alert is never held back or misplaced.
Future<Map<String, dynamic>> panicAlertBody({
  Future<Position> Function()? current,
  Future<Position?> Function()? lastKnown,
  DateTime Function() now = DateTime.now,
}) async {
  Position? position;
  try {
    position = await (current ?? _currentPosition)().timeout(_panicPositionWait);
  } catch (_) {
    try {
      final last =
          await (lastKnown ?? _lastKnownPosition)().timeout(_lastKnownWait);
      if (last != null &&
          now().difference(last.timestamp) <= _lastKnownMaxAge) {
        position = last;
      }
    } catch (_) {}
  }
  if (position == null) return {};
  return {'lat': position.latitude, 'lng': position.longitude};
}

Future<Position> _currentPosition() => Geolocator.getCurrentPosition(
      locationSettings: childLocationSettings(_panicPositionWait),
    );

Future<Position?> _lastKnownPosition() => Geolocator.getLastKnownPosition(
      forceAndroidLocationManager: true,
    );
