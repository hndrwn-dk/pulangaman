import 'package:flutter/services.dart';

/// Removes the push token after a sign-out. Without internet, Android finishes
/// it once the phone is back online, even if the app is closed by then.
class PushCleanup {
  static const channel = MethodChannel('com.tursinalabs.pulangaman/push');

  static Future<void> run(Future<void> Function() deleteToken) async {
    // First, in case the app is closed while the token is being removed.
    await _call('schedule');
    try {
      await deleteToken();
    } catch (_) {
      return;
    }
    await cancel();
  }

  /// Call before registering a token, so a waiting cleanup cannot remove it.
  static Future<void> cancel() => _call('cancel');

  static Future<void> _call(String method) async {
    try {
      await channel.invokeMethod<void>(method);
    } on PlatformException catch (_) {
    } on MissingPluginException catch (_) {
      // Android only.
    }
  }
}
