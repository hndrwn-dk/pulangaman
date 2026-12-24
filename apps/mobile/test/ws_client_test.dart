import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pulangaman/core/network/ws_client.dart';

/// Local stand-in for the API socket: greets with `connected`, records tokens
/// and room subscriptions.
class _LiveServer {
  _LiveServer._(this._http);

  final HttpServer _http;
  final tokens = <String?>[];
  final sockets = <WebSocket>[];
  final roomsBySocket = <List<String>>[];

  /// Close code sent right after the greeting, for sockets that never settle.
  int? closeAfterGreeting;

  static Future<_LiveServer> start({int port = 0}) async {
    final server = _LiveServer._(
      await HttpServer.bind(InternetAddress.loopbackIPv4, port),
    );
    server._http.listen(server._accept);
    return server;
  }

  int get port => _http.port;
  String get baseUrl => 'ws://127.0.0.1:$port';

  Future<void> _accept(HttpRequest request) async {
    tokens.add(request.uri.queryParameters['token']);
    final socket = await WebSocketTransformer.upgrade(request);
    final rooms = <String>[];
    sockets.add(socket);
    roomsBySocket.add(rooms);
    socket.listen((raw) {
      final message = jsonDecode(raw as String) as Map<String, dynamic>;
      if (message['action'] == 'subscribe') {
        rooms.add(message['room'] as String);
      }
    });
    emit(socket, 'connected');
    final code = closeAfterGreeting;
    if (code != null) unawaited(socket.close(code));
  }

  void emit(WebSocket socket, String event) =>
      socket.add(jsonEncode({'event': event, 'payload': <String, dynamic>{}}));

  Future<void> stop() async {
    for (final socket in sockets) {
      unawaited(socket.close());
    }
    await _http.close(force: true);
  }
}

Future<void> _until(bool Function() done) async {
  final deadline = DateTime.now().add(const Duration(seconds: 5));
  while (!done()) {
    if (DateTime.now().isAfter(deadline)) fail('condition not met in time');
    await Future<void>.delayed(const Duration(milliseconds: 5));
  }
}

/// Long enough for several retries at the 10 ms test delay.
Future<void> _quietPeriod() =>
    Future<void>.delayed(const Duration(milliseconds: 250));

void main() {
  late _LiveServer server;
  late String baseUrl;
  late List<bool> refreshes;
  late List<int> attempts;
  late Future<String?> Function() nextToken;
  final clients = <WsClient>[];

  WsClient build({Duration stableAfter = const Duration(seconds: 30)}) {
    final client = WsClient(
      tokenProvider: ({required bool forceRefresh}) {
        refreshes.add(forceRefresh);
        return nextToken();
      },
      baseUrl: baseUrl,
      retryDelay: (attempt) {
        attempts.add(attempt);
        return const Duration(milliseconds: 10);
      },
      stableAfter: stableAfter,
    );
    clients.add(client);
    return client;
  }

  setUp(() async {
    server = await _LiveServer.start();
    baseUrl = server.baseUrl;
    refreshes = [];
    attempts = [];
    var n = 0;
    nextToken = () async => 'token-${++n}';
  });

  tearDown(() async {
    for (final client in clients) {
      client.dispose();
    }
    clients.clear();
    await server.stop();
  });

  test('joins rooms requested before the socket is up', () async {
    final client = build()
      ..connect()
      ..subscribe('child:a');
    await _until(() => client.isConnected);
    await _until(() => server.roomsBySocket.single.isNotEmpty);

    expect(server.roomsBySocket.single, ['child:a']);
    expect(refreshes, [false]);
  });

  test('joins rooms requested while connected', () async {
    final client = build()..connect();
    await _until(() => client.isConnected);

    client.subscribe('child:a');
    await _until(() => server.roomsBySocket.single.isNotEmpty);

    expect(server.roomsBySocket.single, ['child:a']);
  });

  test('reconnects with a refreshed token after close code 4401', () async {
    final client = build()..connect();
    await _until(() => client.isConnected);

    await server.sockets.first.close(4401, 'token_expired');
    await _until(() => server.sockets.length == 2 && client.isConnected);

    expect(server.tokens, ['token-1', 'token-2']);
    expect(refreshes, [false, true]);
  });

  test('joins the same rooms again and keeps delivering events', () async {
    final events = <String>[];
    final client = build()
      ..addHandler((event, _) => events.add(event))
      ..connect()
      ..subscribe('child:a')
      ..subscribe('guardian:g');
    await _until(() => client.isConnected);

    await server.sockets.first.close(4401, 'token_expired');
    await _until(() =>
        server.roomsBySocket.length == 2 &&
        server.roomsBySocket[1].length == 2);
    server.emit(server.sockets[1], 'child:location_update');
    await _until(() => events.contains('child:location_update'));

    expect(server.roomsBySocket[1], ['child:a', 'guardian:g']);
  });

  test('reconnects after a drop without forcing a token refresh', () async {
    final client = build()..connect();
    await _until(() => client.isConnected);

    await server.sockets.first.close();
    await _until(() => server.sockets.length == 2 && client.isConnected);

    expect(refreshes, [false, false]);
  });

  test('keeps retrying while the server is unreachable', () async {
    final port = server.port;
    await server.stop();
    final client = build()
      ..connect()
      ..subscribe('child:a');
    // A refused loopback connection takes about two seconds on Windows.
    await _until(() => attempts.isNotEmpty);

    server = await _LiveServer.start(port: port);
    await _until(() => client.isConnected);
    await _until(() => server.roomsBySocket.last.isNotEmpty);

    expect(server.roomsBySocket.last, ['child:a']);
  });

  test('retries when the token cannot be fetched', () async {
    var calls = 0;
    nextToken = () async {
      if (++calls == 1) throw StateError('offline');
      return 'token';
    };
    final client = build()..connect();
    await _until(() => client.isConnected);

    expect(server.tokens, ['token']);
  });

  test('backs off further when connections do not last', () async {
    server.closeAfterGreeting = 4401;
    build().connect();
    await _until(() => attempts.length >= 3);

    expect(attempts.take(3), [0, 1, 2]);
  });

  test('starts the backoff over after a stable connection', () async {
    final client = build(stableAfter: Duration.zero)..connect();
    await _until(() => client.isConnected);
    await server.sockets[0].close();
    await _until(() => server.sockets.length == 2 && client.isConnected);
    await server.sockets[1].close();
    await _until(() => server.sockets.length == 3 && client.isConnected);

    expect(attempts, [0, 0]);
  });

  test('connecting again replaces the socket instead of adding one', () async {
    final client = build()
      ..connect()
      ..subscribe('child:a');
    await _until(() => client.isConnected);

    client.connect();
    await _until(() => server.sockets.length == 2 && client.isConnected);
    await _until(() => server.sockets[0].closeCode != null);
    await _quietPeriod();

    expect(server.sockets, hasLength(2));
    expect(server.roomsBySocket[1], ['child:a']);
  });

  test('overlapping connects open one socket', () async {
    final client = build()
      ..connect()
      ..connect();
    await _until(() => client.isConnected);
    await _quietPeriod();

    expect(server.sockets, hasLength(1));
  });

  test('stops when signed out', () async {
    final client = build()..connect();
    await _until(() => client.isConnected);

    nextToken = () async => null;
    await server.sockets.first.close(4401, 'token_expired');
    await _until(() => refreshes.length == 2);
    await _quietPeriod();

    expect(server.sockets, hasLength(1));
    expect(refreshes, hasLength(2));
    expect(client.isConnected, isFalse);
  });

  test('dispose closes the socket and does not reconnect', () async {
    final client = build()..connect();
    await _until(() => client.isConnected);

    client.dispose();
    await _until(() => server.sockets.first.closeCode != null);
    await _quietPeriod();

    expect(server.sockets, hasLength(1));
    expect(client.isConnected, isFalse);
  });

  test('dispose cancels a pending retry', () async {
    final client = build()..connect();
    await _until(() => client.isConnected);
    await server.sockets.first.close(4401, 'token_expired');
    await _until(() {
      if (attempts.isEmpty) return false;
      client.dispose();
      return true;
    });
    final fetched = refreshes.length;
    await _quietPeriod();

    expect(server.sockets.length, lessThanOrEqualTo(fetched));
    expect(refreshes, hasLength(fetched));
  });

  test('dispose during the token fetch opens no socket', () async {
    final token = Completer<String?>();
    nextToken = () => token.future;
    final client = build()..connect();

    client.dispose();
    token.complete('token');
    await _quietPeriod();

    expect(server.sockets, isEmpty);
  });

  test('connect after dispose does nothing', () async {
    build()
      ..dispose()
      ..connect();
    await _quietPeriod();

    expect(refreshes, isEmpty);
    expect(server.sockets, isEmpty);
  });

  test('default backoff grows and stays within 30 seconds', () {
    for (final (attempt, ceiling) in [(0, 1), (1, 2), (3, 8), (5, 30), (99, 30)]) {
      final delay = WsClient.defaultRetryDelay(attempt);
      expect(delay.inMilliseconds, greaterThanOrEqualTo(ceiling * 500));
      expect(delay.inMilliseconds, lessThanOrEqualTo(ceiling * 1000));
    }
  });
}
