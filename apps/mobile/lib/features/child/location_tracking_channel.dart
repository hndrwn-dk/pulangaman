import 'package:flutter/services.dart';

class LocationTrackingChannel {
  static const _channel =
      MethodChannel('com.tursinalabs.pulangaman/location_tracking');

  /// False when the app has no location permission; nothing is started then.
  Future<bool> start({
    required String token,
    required String apiBaseUrl,
    bool panic = false,
  }) async {
    final started =
        await _channel.invokeMethod<bool>('startLocationTracking', {
      'token': token,
      'apiBaseUrl': apiBaseUrl,
      'panic': panic,
    });
    return started == true;
  }

  /// False when the app has no location permission.
  Future<bool> update({
    String? token,
    String? apiBaseUrl,
    bool panic = false,
  }) async {
    final updated =
        await _channel.invokeMethod<bool>('updateLocationTracking', {
      if (token != null) 'token': token,
      if (apiBaseUrl != null) 'apiBaseUrl': apiBaseUrl,
      'panic': panic,
    });
    return updated == true;
  }

  Future<void> stop() async {
    await _channel.invokeMethod<bool>('stopLocationTracking');
  }

  Future<bool> isRunning() async {
    final running =
        await _channel.invokeMethod<bool>('isLocationTrackingRunning');
    return running == true;
  }

  /// Registers circular safe-zones with Android GeofencingClient.
  /// Each map: `{id, lat, lng, radiusM}`.
  Future<int> syncZoneGeofences(List<Map<String, dynamic>> zones) async {
    final count = await _channel.invokeMethod<int>('syncZoneGeofences', zones);
    return count ?? 0;
  }

  Future<void> clearZoneGeofences() async {
    await _channel.invokeMethod<bool>('clearZoneGeofences');
  }
}
