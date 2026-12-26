// An episode played to its end leaves "Continue" for good (user 2026-12-26). The player saved it as heard and right after it – at the
// start of the next one, and every 10 s when nothing followed – as not heard again.
// The platform player here behaves as on Android: the position stays at the end.

// ignore_for_file: depend_on_referenced_packages
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:audiojoe/api.dart';
import 'package:audiojoe/models.dart';
import 'package:audiojoe/player.dart';
import 'package:audiojoe/store.dart';
import 'package:audiojoe/sync.dart';
import 'package:audiojoe/ui/lists.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:just_audio_platform_interface/just_audio_platform_interface.dart';

const length = Duration(minutes: 60);

class FakePlatform extends JustAudioPlatform {
  late FakePlayer player;
  @override
  Future<AudioPlayerPlatform> init(InitRequest request) async => player = FakePlayer(request.id);
  @override
  Future<DisposePlayerResponse> disposePlayer(DisposePlayerRequest request) async => DisposePlayerResponse();
  @override
  Future<DisposeAllPlayersResponse> disposeAllPlayers(DisposeAllPlayersRequest request) async => DisposeAllPlayersResponse();
}

class FakePlayer extends AudioPlayerPlatform {
  FakePlayer(super.id);
  final events = StreamController<PlaybackEventMessage>.broadcast();
  final seeks = <Duration>[];
  void state(ProcessingStateMessage s, Duration at) => events.add(PlaybackEventMessage(processingState: s, updateTime: DateTime.now(),
      updatePosition: at, bufferedPosition: at, duration: length, icyMetadata: null, currentIndex: 0, androidAudioSessionId: null));
  @override
  Stream<PlaybackEventMessage> get playbackEventMessageStream => events.stream;
  @override
  Future<LoadResponse> load(LoadRequest request) async {
    state(ProcessingStateMessage.ready, request.initialPosition ?? Duration.zero);
    return LoadResponse(duration: length);
  }

  @override
  Future<PlayResponse> play(PlayRequest request) async => PlayResponse();
  @override
  Future<PauseResponse> pause(PauseRequest request) async => PauseResponse();
  @override
  Future<SeekResponse> seek(SeekRequest request) async {
    seeks.add(request.position ?? Duration.zero);
    state(ProcessingStateMessage.ready, request.position ?? Duration.zero);
    return SeekResponse();
  }

  @override
  Future<SetVolumeResponse> setVolume(SetVolumeRequest request) async => SetVolumeResponse();
  @override
  Future<SetSpeedResponse> setSpeed(SetSpeedRequest request) async => SetSpeedResponse();
  @override
  Future<SetPitchResponse> setPitch(SetPitchRequest request) async => SetPitchResponse();
  @override
  Future<SetSkipSilenceResponse> setSkipSilence(SetSkipSilenceRequest request) async => SetSkipSilenceResponse();
  @override
  Future<SetLoopModeResponse> setLoopMode(SetLoopModeRequest request) async => SetLoopModeResponse();
  @override
  Future<SetShuffleModeResponse> setShuffleMode(SetShuffleModeRequest request) async => SetShuffleModeResponse();
  @override
  Future<SetShuffleOrderResponse> setShuffleOrder(SetShuffleOrderRequest request) async => SetShuffleOrderResponse();
}

/// The server's rules for "Continue": the newer save wins; heard leaves the list, not heard comes in at the top.
class FakeServer extends http.BaseClient {
  final list = <String>[];
  final last = <String, Map>{};
  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final path = Uri.decodeComponent(request.url.path);
    Object? answer;
    if (path.endsWith('/lists/podcasts')) {
      answer = [for (final k in list) {'key': k, 'title': k}];
    } else if (path.endsWith('/playback') && request is http.Request && request.method == 'POST') {
      for (final u in (jsonDecode(request.body) as List).cast<Map>()) {
        final k = u['key'] as String, old = last[k];
        if (old != null && (u['updated_at'] as String).compareTo(old['updated_at'] as String) <= 0) continue;
        last[k] = u;
        if (u['finished'] == true) {
          list.remove(k);
        } else if ((u['position_ms'] as int) > 0 && !list.contains(k)) {
          list.insert(0, k);
        }
      }
      // On its way for a moment, as in real life: saves meanwhile must still arrive.
      await Future<void>.delayed(const Duration(milliseconds: 50));
      answer = [];
    } else if (path.contains('/items/')) {
      answer = {'key': path.split('/items/').last, 'kind': 'episode', 'title': path.split(':').last, 'duration_ms': length.inMilliseconds};
    } else {
      return http.StreamedResponse(Stream.value(utf8.encode('{"error":"no"}')), 404, headers: {'content-type': 'application/json'});
    }
    return http.StreamedResponse(Stream.value(utf8.encode(jsonEncode(answer))), 200, headers: {'content-type': 'application/json'});
  }
}

Item episode(String n) => Item(key: 'episode:$n', kind: 'episode', title: n, durationMs: length.inMilliseconds);
Future<void> wait(int ms) => Future<void>.delayed(Duration(milliseconds: ms));

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final platform = FakePlatform();
  final server = FakeServer();
  late Directory tmp;

  setUpAll(() async {
    JustAudioPlatform.instance = platform;
    for (final c in ['com.ryanheise.audio_session', 'com.ryanheise.just_audio.methods']) {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(MethodChannel(c), (_) async => null);
    }
    tmp = await Directory.systemTemp.createTemp('audiojoe-heard');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('plugins.flutter.io/path_provider'), (_) async => tmp.path);
    await Stores.open();
    api
      ..client = server
      ..base = 'http://test'
      ..token = 't'
      ..device = 'Fold';
    connectLists();
  });
  setUp(() {
    server.list.clear();
    server.last.clear();
  });
  tearDownAll(() async {
    await player.stop();
    await wait(500);
  });

  /// Plays from the list and lets the player run to the end.
  Future<void> playToEnd(String n) async {
    await player.play([episode(n)], 0, (list: 'podcasts', key: 'episode:$n'));
    await wait(100);
    platform.player.state(ProcessingStateMessage.ready, length - const Duration(seconds: 1));
    await wait(400);
    platform.player.state(ProcessingStateMessage.completed, length);
    await wait(600);
  }

  test('heard to the end: the next one plays, the old one is gone from the list', () async {
    server.list.addAll(['episode:A', 'episode:B']);
    await playToEnd('A');
    expect(player.item?.key, 'episode:B');
    expect(player.audio.playing, isTrue);
    // What this device keeps: the second save went to the server only later, with the next one.
    expect(Stores.positions.get('episode:A')?['finished'], isTrue);
    expect(Stores.pending.get('episode:A'), isNull);
    expect(server.last['episode:A']?['finished'], isTrue);
    expect(server.list, ['episode:B']);
  });

  test('heard to the end with nothing after it: stays heard, stops, and play starts it again', () async {
    server.list.add('episode:C');
    await playToEnd('C');
    expect(server.last['episode:C']?['finished'], isTrue);
    // The 10 s timer went on before.
    await wait(11000);
    expect(server.last['episode:C']?['finished'], isTrue);
    expect(server.list, isEmpty);
    expect(player.playing, isFalse);
    platform.player.seeks.clear();
    player.toggle();
    await wait(200);
    expect(platform.player.seeks, [Duration.zero]);
    expect(player.playing, isTrue);
    // Heard again: the position counts and it is back in the list.
    platform.player.state(ProcessingStateMessage.ready, const Duration(minutes: 5));
    await wait(100);
    player.toggle();
    await wait(300);
    expect(server.last['episode:C']?['finished'], isFalse);
    expect(server.list, ['episode:C']);
  });

  test('another episode chosen in the middle: the old one stays in the list at its position', () async {
    server.list.addAll(['episode:D', 'episode:E']);
    await player.play([episode('D')], 0, (list: 'podcasts', key: 'episode:D'));
    await wait(100);
    platform.player.state(ProcessingStateMessage.ready, const Duration(minutes: 20));
    await wait(100);
    await player.play([episode('E')], 0, (list: 'podcasts', key: 'episode:E'));
    await wait(300);
    expect(server.last['episode:D']?['finished'], isFalse);
    expect(server.last['episode:D']?['position_ms'], greaterThanOrEqualTo(20 * 60000));
    expect(server.list, contains('episode:D'));
  });

  test('a save made while another one is on its way is sent at once', () async {
    Playback p(int ms, bool done) => Playback(key: 'episode:F', positionMs: ms, finished: done, title: 'F', subtitle: '',
        device: 'Fold', updatedAt: DateTime.now().toUtc().toIso8601String());
    sync.savePosition(p(1000, false));
    await wait(10);
    sync.savePosition(p(2000, true));
    await wait(300);
    expect(server.last['episode:F']?['finished'], isTrue);
    expect(Stores.pending.data.containsKey('episode:F'), isFalse);
  });
}
