import 'package:flutter_test/flutter_test.dart';
import 'package:pulangaman/core/notifications/push_cleanup.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  late List<String> steps;

  setUp(() {
    steps = [];
    messenger.setMockMethodCallHandler(PushCleanup.channel, (call) async {
      steps.add(call.method);
      return null;
    });
  });
  tearDown(
    () => messenger.setMockMethodCallHandler(PushCleanup.channel, null),
  );

  test('a sign-out with internet leaves nothing for later', () async {
    await PushCleanup.run(() async => steps.add('delete'));
    expect(steps, ['schedule', 'delete', 'cancel']);
  });

  test('a sign-out without internet is finished by the phone later', () async {
    await PushCleanup.run(() async {
      steps.add('delete');
      throw Exception('offline');
    });
    expect(steps, ['schedule', 'delete']);
  });

  test('the token is still removed where no job can be scheduled', () async {
    messenger.setMockMethodCallHandler(PushCleanup.channel, null);
    await PushCleanup.run(() async => steps.add('delete'));
    expect(steps, ['delete']);
  });

  test('signing in again drops the waiting cleanup', () async {
    await PushCleanup.cancel();
    expect(steps, ['cancel']);
  });
}
