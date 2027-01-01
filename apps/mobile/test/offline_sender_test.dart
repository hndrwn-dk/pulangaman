import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:pulangaman/core/network/api_client.dart';
import 'package:pulangaman/core/storage/offline_queue.dart';
import 'package:pulangaman/features/child/offline_sender.dart';

final _savedAt = DateTime.utc(2026, 12, 31, 5);

class _MemoryQueue implements OfflineQueue {
  final items = <OfflineIntent>[];

  void add(String kind, [Map<String, dynamic> payload = const {}]) =>
      items.add(OfflineIntent(
        id: items.length + 1,
        kind: kind,
        payload: payload,
        createdAt: _savedAt,
      ));

  List<String> get kinds => items.map((i) => i.kind).toList();

  @override
  Future<void> enqueue(String kind, Map<String, dynamic> payload) async =>
      add(kind, payload);
  @override
  Future<List<OfflineIntent>> peekAll() async => [...items];
  @override
  Future<void> remove(int id) async => items.removeWhere((i) => i.id == id);
  @override
  Future<void> clear() async => items.clear();
}

void main() {
  late _MemoryQueue queue;
  late List<(String, Map<String, dynamic>)> sent;
  late Future<void> Function(String path) onPost;
  late OfflineSender sender;

  setUp(() {
    queue = _MemoryQueue();
    sent = [];
    onPost = (_) async {};
    sender = OfflineSender(
      queue: queue,
      post: (path, body) async {
        sent.add((path, body));
        await onPost(path);
      },
    );
  });

  List<String> paths() => sent.map((s) => s.$1).toList();

  test('sends a panic before older saved positions', () async {
    queue
      ..add('location')
      ..add('panic');

    expect(await sender.flush(), isTrue);

    expect(paths(), ['/api/v1/panic/trigger', '/api/v1/location']);
    expect(queue.items, isEmpty);
  });

  test('says when a saved position was recorded', () async {
    queue.add('location', {'lat': 1.0});

    expect(await sender.flush(), isFalse);

    expect(sent.single.$2,
        {'lat': 1.0, 'recordedAt': '2026-12-31T05:00:00.000Z'});
  });

  test('sends each item once when two flushes overlap', () async {
    final answer = Completer<void>();
    onPost = (_) => answer.future;
    queue.add('panic');

    final both = Future.wait([sender.flush(), sender.flush()]);
    await pumpEventQueue();
    answer.complete();

    expect(await both, [true, true]);
    expect(sent, hasLength(1));
  });

  test('keeps items the server could not take yet', () async {
    onPost = (_) async => throw ApiException(503, '');
    queue
      ..add('panic')
      ..add('location');

    expect(await sender.flush(), isFalse);

    expect(paths(), ['/api/v1/panic/trigger']);
    expect(queue.kinds, ['panic', 'location']);
  });

  test('drops a refused position and sends the rest', () async {
    onPost = (_) async {
      if (sent.length == 1) throw ApiException(400, '');
    };
    queue
      ..add('location')
      ..add('location');

    await sender.flush();

    expect(sent, hasLength(2));
    expect(queue.items, isEmpty);
  });

  test('never drops a panic', () async {
    onPost = (_) async => throw ApiException(400, '');
    queue.add('panic');

    expect(await sender.flush(), isFalse);

    expect(queue.kinds, ['panic']);
  });
}
