import '../../core/network/api_client.dart';
import '../../core/storage/offline_queue.dart';

/// Sends the panic alerts and positions saved while they could not be sent.
class OfflineSender {
  OfflineSender({required this.queue, required this.post});

  final OfflineQueue queue;
  final Future<void> Function(String path, Map<String, dynamic> body) post;

  Future<bool>? _running;

  /// Panic alerts go first. Stops at the first item that cannot be sent yet.
  /// Returns whether a panic alert was delivered.
  Future<bool> flush() =>
      _running ??= _flush().whenComplete(() => _running = null);

  Future<bool> _flush() async {
    final items = await queue.peekAll();
    var panicDelivered = false;
    for (final item in items.where((i) => i.kind == 'panic')) {
      try {
        await post('/api/v1/panic/trigger', item.payload);
      } catch (_) {
        return panicDelivered;
      }
      panicDelivered = true;
      await queue.remove(item.id);
    }
    for (final item in items.where((i) => i.kind == 'location')) {
      try {
        await post('/api/v1/location', {
          ...item.payload,
          'recordedAt': item.createdAt.toUtc().toIso8601String(),
        });
      } on ApiException catch (e) {
        // A refused position will never be accepted; do not block the rest.
        if (e.statusCode != 400) return panicDelivered;
      } catch (_) {
        return panicDelivered;
      }
      await queue.remove(item.id);
    }
    return panicDelivered;
  }
}
