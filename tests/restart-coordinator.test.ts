import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import RestartCoordinator from '../src/services/restart-coordinator.js';
import {STATUS} from '../src/services/player-types.js';
import {isRestarting, setRestarting} from '../src/utils/restart-state.js';

let directory: string;
let coordinator: RestartCoordinator;
const saveNow = vi.fn();
const exit = vi.fn();

const makePlayer = ({status = STATUS.PLAYING, listeners = true, isLive = false} = {}) => {
  const player = {
    guildId: 'guild', status, isHeldForRestart: false,
    hasListeners: () => listeners, getCurrent: () => ({isLive}),
    requestRestartHold: vi.fn(),
    holdForRestart: vi.fn(async () => {
      player.isHeldForRestart = true;
    }),
    playAnnouncement: vi.fn(async () => undefined),
  };
  return player;
};

const start = (...players: Array<ReturnType<typeof makePlayer>>) => {
  coordinator = new RestartCoordinator({all: () => players} as never, {saveNow}, exit, directory);
  coordinator.start();
};

const request = (mode: string, maxWaitSeconds: number) => {
  fs.writeFileSync(path.join(directory, 'restart-request.json'), JSON.stringify({mode, maxWaitSeconds}));
};

const status = () => fs.readFileSync(path.join(directory, 'restart-status'), 'utf8').trim();

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'restart-'));
});
afterEach(() => {
  coordinator.stop();
  setRestarting(false);
  vi.useRealTimers();
  vi.restoreAllMocks();
  fs.rmSync(directory, {recursive: true, force: true});
});

describe('geplanter Neustart', () => {
  it('wartet auf allen Servern auf Songende und Ansage, bevor er sich beendet', async () => {
    const first = makePlayer();
    const second = makePlayer();
    start(first, second);
    request('exit', 540);
    await vi.advanceTimersByTimeAsync(2000);
    expect(isRestarting()).toBe(true);
    expect(status()).toBe('waiting 2');
    expect(first.playAnnouncement).not.toHaveBeenCalled();

    first.isHeldForRestart = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(first.playAnnouncement).toHaveBeenCalledOnce();
    expect(status()).toBe('waiting 1');
    expect(exit).not.toHaveBeenCalled();

    let announced!: () => void;
    second.playAnnouncement.mockReturnValue(new Promise(resolve => {
      announced = () => {
        resolve(undefined);
      };
    }));
    second.isHeldForRestart = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(exit).not.toHaveBeenCalled();
    announced();
    await vi.advanceTimersByTimeAsync(0);
    expect(status()).toBe('ready');
    expect(saveNow).toHaveBeenCalledBefore(exit);
    expect(exit).toHaveBeenCalledOnce();
  });

  it('hält zu lange Songs nach der Frist an und sagt den Neustart trotzdem an', async () => {
    const player = makePlayer();
    start(player);
    request('exit', 60);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(player.holdForRestart).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(player.holdForRestart).toHaveBeenCalledOnce();
    expect(player.playAnnouncement).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledOnce();
  });

  it('wartet nicht auf leere Kanäle, Pausen und Livestreams', async () => {
    const empty = makePlayer({listeners: false});
    const paused = makePlayer({status: STATUS.PAUSED});
    const live = makePlayer({isLive: true});
    start(empty, paused, live);
    request('exit', 540);
    await vi.advanceTimersByTimeAsync(1000);
    expect(exit).toHaveBeenCalledOnce();
    expect(empty.playAnnouncement).not.toHaveBeenCalled();
    expect(paused.playAnnouncement).not.toHaveBeenCalled();
    expect(live.playAnnouncement).toHaveBeenCalledOnce();
  });

  it('wartet beim Deploy auf den Neustart von außen, bleibt aber nicht für immer stumm', async () => {
    start(makePlayer({status: STATUS.PAUSED}));
    request('hold', 1800);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(status()).toBe('ready');
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(exit).toHaveBeenCalledOnce();
  });

  it('ignoriert eine alte Anforderung vom letzten Neustart', async () => {
    request('exit', 1);
    start(makePlayer());
    await vi.advanceTimersByTimeAsync(5000);
    expect(isRestarting()).toBe(false);
    expect(exit).not.toHaveBeenCalled();
  });
});
