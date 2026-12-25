import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:web_socket_channel/io.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import '../config.dart';

typedef WsHandler = void Function(String event, Map<String, dynamic> payload);

/// Returns the token for the next connection attempt, or null when signed out.
/// Throws when a token cannot be fetched right now, so the attempt is retried.
typedef WsTokenProvider = Future<String?> Function({
  required bool forceRefresh,
});

/// Live-update socket that keeps itself connected.
///
/// After [connect] it reconnects with backoff whenever the socket closes and
/// joins the same rooms again. It stops when the user has signed out, and for
/// good on [dispose]. Callers must not run a reconnect loop of their own.
class WsClient {
  WsClient({
    required WsTokenProvider tokenProvider,
    this.baseUrl = AppConfig.wsBaseUrl,
    Duration Function(int attempt) retryDelay = defaultRetryDelay,
    this.stableAfter = const Duration(seconds: 30),
  })  : _tokenProvider = tokenProvider,
        _retryDelay = retryDelay;

  /// Close code the API uses when the token is expired or not accepted.
  static const _authCloseCode = 4401;
  static const _handshakeTimeout = Duration(seconds: 20);

  /// Finds connections that died without a close, e.g. after a network switch.
  static const _pingInterval = Duration(seconds: 30);

  final WsTokenProvider _tokenProvider;
  final Duration Function(int attempt) _retryDelay;
  final String baseUrl;

  /// How long a connection must last before the backoff starts over.
  final Duration stableAfter;

  final _handlers = <WsHandler>[];
  final _rooms = <String>{};
  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _sub;
  Timer? _handshakeTimer;
  Timer? _retryTimer;
  final _connectedFor = Stopwatch();
  int _attempt = 0;
  bool _handshakeOk = false;
  bool _disposed = false;

  /// Identifies the current attempt; late results of older ones are ignored.
  int _generation = 0;

  bool get isConnected => _handshakeOk;

  /// 1, 2, 4 ... 30 seconds, of which up to half is random so that clients do
  /// not all come back at the same moment.
  static Duration defaultRetryDelay(int attempt) {
    final ceilingMs = min(30, 1 << min(attempt, 5)) * 1000;
    return Duration(
      milliseconds: ceilingMs ~/ 2 + Random().nextInt(ceilingMs ~/ 2 + 1),
    );
  }

  void addHandler(WsHandler handler) {
    if (!_handlers.contains(handler)) {
      _handlers.add(handler);
    }
  }

  void removeHandler(WsHandler handler) => _handlers.remove(handler);

  /// Connects now, replacing the current socket or pending retry if any.
  void connect() {
    if (_disposed) return;
    _attempt = 0;
    unawaited(_open(forceRefresh: false));
  }

  /// Joins [room] now, or once connected, and again after every reconnect.
  void subscribe(String room) {
    if (_disposed) return;
    _rooms.add(room);
    if (_handshakeOk) _sendSubscribe(room);
  }

  void dispose() {
    _disposed = true;
    _reset();
    _rooms.clear();
    _handlers.clear();
  }

  Future<void> _open({required bool forceRefresh}) async {
    final generation = _reset();

    final String? token;
    try {
      token = await _tokenProvider(forceRefresh: forceRefresh);
    } catch (_) {
      if (generation == _generation) _scheduleRetry(forceRefresh: forceRefresh);
      return;
    }
    if (generation != _generation || token == null) return;

    final channel = IOWebSocketChannel.connect(
      Uri.parse('$baseUrl/ws?token=${Uri.encodeComponent(token)}'),
      pingInterval: _pingInterval,
      connectTimeout: _handshakeTimeout,
    );
    _channel = channel;
    // Connection failures also end the stream, which is handled below.
    channel.ready.ignore();
    _handshakeTimer = Timer(
      _handshakeTimeout,
      () => _scheduleRetry(forceRefresh: false),
    );
    _sub = channel.stream.listen(
      _onFrame,
      onError: (_) {},
      onDone: () => _scheduleRetry(
        forceRefresh: channel.closeCode == _authCloseCode,
      ),
    );
  }

  void _onFrame(dynamic raw) {
    try {
      final message = jsonDecode(raw as String) as Map<String, dynamic>;
      final event = message['event'] as String? ?? '';
      final payload = (message['payload'] as Map<String, dynamic>?) ?? {};
      if (event == 'connected') _onConnected();
      for (final handler in List<WsHandler>.from(_handlers)) {
        handler(event, payload);
      }
    } catch (_) {
      // Ignore malformed frames.
    }
  }

  void _onConnected() {
    _handshakeTimer?.cancel();
    _handshakeOk = true;
    _connectedFor
      ..reset()
      ..start();
    _rooms.forEach(_sendSubscribe);
  }

  void _sendSubscribe(String room) =>
      _channel?.sink.add(jsonEncode({'action': 'subscribe', 'room': room}));

  void _scheduleRetry({required bool forceRefresh}) {
    if (_handshakeOk && _connectedFor.elapsed >= stableAfter) _attempt = 0;
    _reset();
    _retryTimer = Timer(
      _retryDelay(_attempt++),
      () => unawaited(_open(forceRefresh: forceRefresh)),
    );
  }

  /// Drops the current socket and timers and starts a new generation.
  int _reset() {
    _retryTimer?.cancel();
    _handshakeTimer?.cancel();
    _handshakeOk = false;
    unawaited(_sub?.cancel());
    _sub = null;
    _channel?.sink.close().ignore();
    _channel = null;
    return ++_generation;
  }
}
