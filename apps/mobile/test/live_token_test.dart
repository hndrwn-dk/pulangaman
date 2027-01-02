import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pulangaman/core/network/api_client.dart';
import 'package:pulangaman/core/storage/session_store.dart';
import 'package:pulangaman/features/auth/auth_controller.dart';

class _MemorySessionStore extends SessionStore {
  bool cleared = false;

  @override
  Future<String?> token() async => cleared ? null : 'token';
  @override
  Future<String?> userId() async => cleared ? null : 'user-1';
  @override
  Future<String?> role() async => cleared ? null : AppRole.parent.name;
  @override
  Future<String?> name() async => 'Ibu';
  @override
  Future<void> clear() async => cleared = true;
}

/// Lets a test decide when, and how, the token refresh finishes.
class _PendingRefreshController extends AuthController {
  _PendingRefreshController()
      : super(api: ApiClient(), store: _MemorySessionStore());

  final refresh = Completer<String?>();

  @override
  Future<String?> ensureFreshToken({bool forceRefresh = true}) =>
      refresh.future;
}

void main() {
  test('gives the live socket a token while signed in', () async {
    final auth = AuthController(api: ApiClient(), store: _MemorySessionStore());
    await pumpEventQueue();

    expect(await auth.liveToken(forceRefresh: false), 'token');
  });

  test('gives no token after sign-out', () async {
    final auth = AuthController(api: ApiClient(), store: _MemorySessionStore());
    await pumpEventQueue();
    await auth.logout();

    expect(await auth.liveToken(forceRefresh: true), isNull);
  });

  test('stops tracking and zone alerts on sign-out', () async {
    TestWidgetsFlutterBinding.ensureInitialized();
    const channel =
        MethodChannel('com.tursinalabs.pulangaman/location_tracking');
    final calls = <String>[];
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      return true;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final auth = AuthController(api: ApiClient(), store: _MemorySessionStore());
    await pumpEventQueue();

    await auth.logout();

    expect(calls, ['stopLocationTracking', 'clearZoneGeofences']);
  });

  test('gives no token when sign-out happens during the refresh', () async {
    final auth = _PendingRefreshController();
    await pumpEventQueue();

    final token = auth.liveToken(forceRefresh: true);
    await auth.logout();
    auth.refresh.complete('late-token');

    expect(await token, isNull);
  });

  test('reports a failed refresh as an error so the caller retries', () async {
    final auth = _PendingRefreshController();
    await pumpEventQueue();
    auth.refresh.complete(null);

    expect(auth.liveToken(forceRefresh: true), throwsStateError);
  });
}
