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
import {YtDlpMediaUnavailableError} from '../src/utils/yt-dlp.js';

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

describe('stalled voice connections', () => {
  it('replaces a connection stuck in signalling and keeps the song playing', async () => {
    const {player, internals} = await setup();
    player.add(song('aaaaaaaaaaa'));
    await player.play();
    const {audioPlayer} = internals;

    connections[0].become('signalling');
    await vi.advanceTimersByTimeAsync(20_000);

    expect(connections).toHaveLength(2);
    expect(connections[0].destroy).toHaveBeenCalledOnce();
    expect(player.voiceConnection).toBe(connections[1]);
    expect(connections[1].subscribe).toHaveBeenCalledWith(audioPlayer);
    expect(player.status).toBe(STATUS.PLAYING);
    player.disconnect();
  });

  it('leaves a short reconnect alone', async () => {
    const {player} = await setup();
    connections[0].become('signalling');
    await vi.advanceTimersByTimeAsync(10_000);
    connections[0].become('ready');
    await vi.advanceTimersByTimeAsync(60_000);

    expect(connections).toHaveLength(1);
    expect(player.voiceConnection).toBe(connections[0]);
    player.disconnect();
  });

  it('leaves instead of reconnecting when everyone is gone', async () => {
    const {player} = await setup(0);
    connections[0].become('signalling');
    await vi.advanceTimersByTimeAsync(20_000);

    expect(connections).toHaveLength(1);
    expect(player.voiceConnection).toBeNull();
  });

  it('stays in the radio channel without listeners', async () => {
    mocks.getGuildExtras.mockResolvedValue({radioChannelId: 'voice-id'});
    const {player} = await setup(0);
    connections[0].become('signalling');
    await vi.advanceTimersByTimeAsync(20_000);

    expect(player.voiceConnection).toBe(connections[1]);
    player.disconnect();
  });

  it('resumes a paused song through a fresh connection instead of failing with AbortError', async () => {
    const {player} = await setup();
    player.add(song('aaaaaaaaaaa'));
    await player.play();
    player.pause();
    connections[0].become('signalling');
    mocks.entersState.mockRejectedValueOnce(new Error('The operation was aborted'));

    await player.play();

    expect(player.voiceConnection).toBe(connections[1]);
    expect(player.status).toBe(STATUS.PLAYING);
    player.disconnect();
  });

  it('cleans up and keeps the queue when reconnecting fails', async () => {
    const {player, internals} = await setup();
    player.add(song('aaaaaaaaaaa'));
    await player.play();
    connections[0].become('signalling');
    mocks.entersState.mockRejectedValue(new Error('The operation was aborted'));
    await vi.advanceTimersByTimeAsync(20_000);

    expect(player.voiceConnection).toBeNull();
    expect(internals.audioPlayer).toBeNull();
    expect(player.status).toBe(STATUS.PAUSED);
    expect(player.getCurrent()?.url).toBe('aaaaaaaaaaa');
  });
});

describe('failed tracks while advancing automatically', () => {
  const failFor = (...urls: string[]) => {
    mocks.getYouTubeMediaSource.mockImplementation(async (url: string) => {
      if (urls.includes(url)) {
        throw new Error('blocked');
      }

      return {url: 'https://media.example', headers: {}, isLive: false};
    });
  };

  const urls = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd', 'eeeeeeeeeee'];

  it('retries a failed lookup once', async () => {
    const {player} = await setup();
    mocks.getYouTubeMediaSource.mockRejectedValueOnce(new Error('blocked'));
    player.add(song(urls[0]));
    await player.play();
    expect(mocks.getYouTubeMediaSource).toHaveBeenCalledTimes(2);
    expect(player.status).toBe(STATUS.PLAYING);
    player.disconnect();
  });

  it('does not retry permanently unavailable media', async () => {
    const {player} = await setup();
    mocks.getYouTubeMediaSource.mockRejectedValueOnce(new YtDlpMediaUnavailableError('gone'));
    player.add(song(urls[0]));
    player.add(song(urls[1]));
    await player.play();
    expect(mocks.getYouTubeMediaSource.mock.calls.map(([url]) => url as string)).toEqual([urls[0], urls[1]]);
    player.disconnect();
  });

  it('skips a failing song and plays the next one', async () => {
    const {channel, player, internals} = await setup();
    failFor(urls[1]);
    urls.slice(0, 3).forEach(url => player.add(song(url)));
    await player.play();
    endCurrentSong(internals);

    await vi.waitFor(() => expect(player.getCurrent()?.url).toBe(urls[2]));
    await vi.waitFor(() => expect(player.status).toBe(STATUS.PLAYING));
    expect(channel.send).not.toHaveBeenCalled();
    player.disconnect();
  });

  it('gives up after three songs, says so and leaves later', async () => {
    const {channel, player, internals} = await setup();
    failFor(...urls.slice(1));
    urls.forEach(url => player.add(song(url)));
    await player.play();
    endCurrentSong(internals);

    await vi.waitFor(() => expect(channel.send).toHaveBeenCalledOnce());
    expect(player.getCurrent()?.url).toBe(urls[3]);
    expect(player.status).toBe(STATUS.PAUSED);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(player.voiceConnection).toBeNull();
  });

  it('asks autoplay for another song when its suggestion fails', async () => {
    const {player, internals} = await setup();
    failFor(urls[1]);
    const suggestions = [song(urls[1]), song(urls[2])];
    player.queueEndHandler = async () => suggestions.shift() ?? null;
    player.add(song(urls[0]));
    await player.play();
    endCurrentSong(internals);

    await vi.waitFor(() => expect(player.getCurrent()?.url).toBe(urls[2]));
    await vi.waitFor(() => expect(player.status).toBe(STATUS.PLAYING));
    player.disconnect();
  });

  it('still reports the error when a user starts the song', async () => {
    const {player} = await setup();
    failFor(urls[0]);
    player.add(song(urls[0]));
    player.add(song(urls[1]));
    await expect(player.play()).rejects.toThrow('blocked');
    expect(player.getCurrent()?.url).toBe(urls[0]);
    player.disconnect();
  });
});
