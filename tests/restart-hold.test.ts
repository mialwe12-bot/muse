import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {AudioPlayerStatus, createAudioResource, StreamType, type AudioPlayer} from '@discordjs/voice';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  entersState: vi.fn(),
  joinVoiceChannel: vi.fn(),
  getYouTubeMediaSource: vi.fn(),
  getGuildSettings: vi.fn(),
  getGuildExtras: vi.fn(),
}));

vi.mock('timers/promises', () => ({setTimeout: vi.fn(async () => undefined)}));
vi.mock('@discordjs/voice', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  entersState: mocks.entersState,
  joinVoiceChannel: mocks.joinVoiceChannel,
}));
vi.mock('../src/services/file-cache.js', () => ({default: class {}}));
vi.mock('../src/utils/get-guild-settings.js', () => ({getGuildSettings: mocks.getGuildSettings}));
vi.mock('../src/utils/guild-extras.js', () => ({getGuildExtras: mocks.getGuildExtras}));
vi.mock('../src/utils/build-embed.js', () => ({buildPlayingMessageEmbed: vi.fn()}));
vi.mock('../src/utils/yt-dlp.js', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  getYouTubeMediaSource: mocks.getYouTubeMediaSource,
}));

import Player, {MediaSource, STATUS} from '../src/services/player.js';
import QueuePersistence from '../src/services/queue-persistence.js';

class FakeConnection extends EventEmitter {
  state = {status: 'signalling'};
  joinConfig = {channelId: 'voice-id'};
  rejoinAttempts = 0;
  receiver = {speaking: new EventEmitter()};
  subscribe = vi.fn();
  rejoin = vi.fn(() => true);
  destroy = vi.fn(() => {
    this.become('destroyed');
  });

  become(status: string) {
    const oldState = this.state;
    this.state = {status};
    this.emit('stateChange', oldState, this.state);
  }
}

const song = (url: string) => ({title: url, artist: 'Artist', url, length: 100, offset: 0,
  source: MediaSource.Youtube, isLive: false, playlist: null, thumbnailUrl: null,
  addedInChannelId: 'text-id', requestedBy: 'user-id'});

const makeChannel = (listeners = 1) => ({
  id: 'voice-id',
  guild: {id: 'guild-id', voiceAdapterCreator: {}},
  members: Array.from({length: listeners}, () => ({user: {bot: false}})),
  send: vi.fn(async () => undefined),
});

let connections: FakeConnection[];

const setup = async (listeners = 1) => {
  const channel = makeChannel(listeners);
  const player = new Player({getEntryFor: vi.fn(async () => null)} as never, 'guild-id');
  await player.connect(channel as never);
  Object.assign(player, {
    createReadStream: vi.fn(async () => new PassThrough()),
    createAudioStream: () => createAudioResource(new PassThrough(), {inputType: StreamType.Opus}),
  });
  return {channel, player, internals: player as unknown as {audioPlayer: AudioPlayer}};
};

const endCurrentSong = (internals: {audioPlayer: AudioPlayer}) => {
  internals.audioPlayer.emit(AudioPlayerStatus.Idle, {} as never, {status: AudioPlayerStatus.Idle} as never);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  connections = [];
  mocks.joinVoiceChannel.mockReset().mockImplementation(() => {
    const connection = new FakeConnection();
    connections.push(connection);
    return connection;
  });
  mocks.entersState.mockReset().mockImplementation(async (connection: FakeConnection) => {
    connection.become('ready');
  });
  mocks.getYouTubeMediaSource.mockReset().mockResolvedValue({url: 'https://media.example', headers: {}, isLive: false});
  mocks.getGuildSettings.mockReset().mockResolvedValue({secondsToWaitAfterQueueEmpties: 30, leaveIfNoListeners: true});
  mocks.getGuildExtras.mockReset().mockResolvedValue({});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const playing = async (...urls: string[]) => {
  const context = await setup();
  for (const url of urls) {
    context.player.add(song(url));
  }

  await context.player.play();
  return context;
};

const saved = (player: Player) => new QueuePersistence({all: () => [player]} as never, {} as never).snapshot()['guild-id'];

describe('Anhalten vor einem Neustart', () => {
  it('spielt den Song zu Ende und merkt sich den nächsten vom Anfang', async () => {
    const {player, internals} = await playing('aaaaaaaaaaa', 'bbbbbbbbbbb');
    await vi.advanceTimersByTimeAsync(30_000);
    player.requestRestartHold();
    expect(player.status).toBe(STATUS.PLAYING);
    expect(player.isHeldForRestart).toBe(false);

    endCurrentSong(internals);
    await vi.advanceTimersByTimeAsync(0);
    expect(player.isHeldForRestart).toBe(true);
    expect(mocks.getYouTubeMediaSource).toHaveBeenCalledOnce();
    expect(saved(player)).toMatchObject({songs: [{url: 'bbbbbbbbbbb'}], lastPlayed: {url: 'aaaaaaaaaaa'}, position: 0, paused: false});

    await player.play();
    expect(player.status).not.toBe(STATUS.PLAYING);
    player.disconnect();
  });

  it('merkt sich im Radio schon den nächsten Song', async () => {
    const {player, internals} = await playing('aaaaaaaaaaa');
    player.queueEndHandler = async () => song('rrrrrrrrrrr');
    player.requestRestartHold();
    endCurrentSong(internals);
    await vi.advanceTimersByTimeAsync(0);
    await player.holdForRestart();
    expect(saved(player)).toMatchObject({songs: [{url: 'rrrrrrrrrrr'}], position: 0, paused: false});
    player.disconnect();
  });

  it('behält bei Schleifen den Song und die Warteschlange', async () => {
    const single = await playing('aaaaaaaaaaa', 'bbbbbbbbbbb');
    single.player.loopCurrentSong = true;
    single.player.requestRestartHold();
    endCurrentSong(single.internals);
    await vi.advanceTimersByTimeAsync(0);
    expect(saved(single.player)).toMatchObject({songs: [{url: 'aaaaaaaaaaa'}, {url: 'bbbbbbbbbbb'}], loopSong: true});
    single.player.disconnect();

    const queue = await playing('aaaaaaaaaaa', 'bbbbbbbbbbb');
    queue.player.loopCurrentQueue = true;
    queue.player.requestRestartHold();
    endCurrentSong(queue.internals);
    await vi.advanceTimersByTimeAsync(0);
    expect(saved(queue.player)).toMatchObject({songs: [{url: 'bbbbbbbbbbb'}, {url: 'aaaaaaaaaaa'}], loopQueue: true});
    queue.player.disconnect();
  });

  it('setzt einen abgebrochenen Song nach dem Neustart an derselben Stelle fort', async () => {
    const {player} = await playing('aaaaaaaaaaa');
    await vi.advanceTimersByTimeAsync(30_000);
    player.requestRestartHold();
    await player.holdForRestart();
    expect(saved(player)).toMatchObject({songs: [{url: 'aaaaaaaaaaa'}], position: 30, paused: false});
    player.disconnect();
  });

  it('lässt eine vom Nutzer pausierte Wiedergabe pausiert', async () => {
    const {player} = await playing('aaaaaaaaaaa');
    player.pause();
    await player.holdForRestart();
    expect(saved(player)).toMatchObject({paused: true});
    player.disconnect();
  });
});
