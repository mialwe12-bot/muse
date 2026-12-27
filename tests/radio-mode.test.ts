import {ChannelType} from 'discord.js';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  extras: {} as Record<string, unknown>,
  execa: vi.fn(),
  update: vi.fn(),
  guildState: {kind: 'owner'},
}));

vi.mock('execa', () => ({execa: mocks.execa}));
vi.mock('../src/utils/access.js', () => ({getOwnerId: () => 'owner', isOwner: (id: string) => id === 'owner'}));
vi.mock('../src/utils/guild-extras.js', () => ({getGuildExtras: async () => mocks.extras, updateGuildExtras: mocks.update}));
vi.mock('../src/managers/player.js', () => ({default: class {}}));
vi.mock('../src/utils/licenses.js', () => ({getGuildState: async () => mocks.guildState}));
vi.mock('../src/utils/yt-dlp.js', () => ({
  DEFERRED_SEARCH_PREFIX: 'ytsearch1:',
  getExecutable: () => 'yt-dlp',
  isDeferredSearch: () => false,
  resolveDeferredSearch: async () => 'seedseed123',
}));

import 'reflect-metadata';
import RadioModeCommand from '../src/commands/radio-mode.js';
import {queueEndHandler, setAutoplayClient} from '../src/services/autoplay.js';
import {checkRadio} from '../src/services/radio-supervisor.js';
import {STATUS} from '../src/services/player-types.js';
import {radioModeDenial} from '../src/utils/radio-mode.js';

const song = (requestedBy: string) => ({title: 't', artist: 'a', url: 'abcdefghijk', source: 0, requestedBy, addedInChannelId: 'text'});
const makeChannel = (id: string, members: string[]) => {
  const list = new Map(members.map(member => [member, {user: {bot: false}}]));
  return {id, type: ChannelType.GuildVoice, joinable: true, guild: {id: 'guild'}, members: {
    has: (key: string) => list.has(key),
    reduce: (fn: (sum: number, member: unknown) => number, start: number) => [...list.values()].reduce(fn, start),
  }};
};

const setup = ({at, current, queue = [], status = STATUS.PLAYING, listeners = {}}: {
  at?: string; current?: string; queue?: string[]; status?: STATUS; listeners?: Record<string, string[]>;
}) => {
  const channels = new Map(['radio', 'other'].map(id => [id, makeChannel(id, listeners[id] ?? [])]));
  const guild = {id: 'guild', channels: {cache: channels}};
  const guilds = {cache: {get: () => guild, map: (fn: (g: unknown) => unknown) => [fn(guild)]}};
  const client = {user: {id: 'bot'}, guilds} as any;
  setAutoplayClient(client);
  let channelId = at;
  let playing = current ? song(current) : null;
  let rest = queue.map(song);
  const player = {
    guildId: 'guild', status, loopCurrentSong: true, loopCurrentQueue: false,
    voiceConnection: at ? {state: {status: 'ready'}} : null,
    getVoiceChannelId: () => channelId,
    getCurrent: () => playing,
    getQueue: () => rest,
    queueSize: () => rest.length,
    getHistory: () => [],
    add: vi.fn((added: any) => {
      playing = added;
    }),
    clear: vi.fn(() => {
      rest = [];
    }),
    stop: vi.fn(),
    play: vi.fn(async () => undefined),
    manualForward: vi.fn(),
    connect: vi.fn(async (channel: any) => {
      channelId = channel.id;
    }),
    moveTo: vi.fn(async (channel: any) => {
      channelId = channel.id;
    }),
  };
  const manager = {get: () => player, getExisting: () => player} as any;
  return {player, run: async () => checkRadio(guild as any, manager, true)};
};

describe('Nur-Radio-Modus', () => {
  beforeEach(async () => {
    mocks.extras = {autoplay: false, radioOnly: true, radioChannelId: 'radio'};
    mocks.guildState = {kind: 'owner'};
    mocks.execa.mockResolvedValue({stdout: JSON.stringify({id: 'seedseed123', title: 'Hit', duration: 200,
      entries: [{id: 'nextnext123', title: 'Mix', duration: 200}]})});
  });

  it('sperrt alle außer dem Besitzer, und nur wenn er an ist', async () => {
    expect(await radioModeDenial('someone', 'guild')).toContain('<#radio>');
    expect(await radioModeDenial('owner', 'guild')).toBeUndefined();
    mocks.extras.radioOnly = undefined;
    expect(await radioModeDenial('someone', 'guild')).toBeUndefined();
  });

  it('tritt dem Radio-Kanal bei und startet ohne Startpunkt einen Song', async () => {
    const {player, run} = setup({});
    await run();
    expect(player.connect).toHaveBeenCalledWith(expect.objectContaining({id: 'radio'}));
    expect(player.add).toHaveBeenCalledWith(expect.objectContaining({requestedBy: 'bot'}));
    expect(player.play).toHaveBeenCalled();
  });

  it('macht nichts, wenn der Modus aus ist oder der Server keine Lizenz hat', async () => {
    const {player, run} = setup({});
    mocks.guildState = {kind: 'grace'};
    await run();
    mocks.guildState = {kind: 'owner'};
    mocks.extras.radioOnly = undefined;
    await run();
    expect(player.connect).not.toHaveBeenCalled();
  });

  it('lässt Songs des Besitzers in Ruhe, solange jemand zuhört', async () => {
    const {player, run} = setup({at: 'other', current: 'bot', queue: ['owner'], listeners: {other: ['owner']}});
    await run();
    expect(player.moveTo).not.toHaveBeenCalled();
    expect(player.clear).not.toHaveBeenCalled();
  });

  it('beendet fremde Wiedergaben: Warteschlange leeren, ins Radio wechseln, Schleife aus', async () => {
    const {player, run} = setup({at: 'other', current: 'someone', queue: ['someone'], listeners: {other: ['someone']}});
    await run();
    expect(player.clear).toHaveBeenCalled();
    expect(player.moveTo).toHaveBeenCalledWith(expect.objectContaining({id: 'radio'}));
    expect(player.loopCurrentSong).toBe(false);
  });

  it('gilt nicht ohne Radio-Kanal', async () => {
    mocks.extras = {autoplay: true, radioOnly: true};
    expect(await radioModeDenial('someone', 'guild')).toBeUndefined();
  });

  it('setzt ein pausiertes Radio fort, außer der Besitzer ist da', async () => {
    const paused = setup({at: 'radio', current: 'bot', status: STATUS.PAUSED, listeners: {radio: ['someone']}});
    await paused.run();
    expect(paused.player.play).toHaveBeenCalled();
    const byOwner = setup({at: 'radio', current: 'bot', status: STATUS.PAUSED, listeners: {radio: ['owner']}});
    await byOwner.run();
    expect(byOwner.player.play).not.toHaveBeenCalled();
  });

  it('wechselt erst am Ende der Warteschlange zurück, nicht schon beim Vorbereiten', async () => {
    const preparing = setup({at: 'other', current: 'owner', status: STATUS.PLAYING});
    expect(await queueEndHandler(preparing.player as any)).not.toBeNull();
    expect(preparing.player.moveTo).not.toHaveBeenCalled();
    const ended = setup({at: 'other', status: STATUS.IDLE});
    expect(await queueEndHandler(ended.player as any, song('bot') as any)).not.toBeNull();
    expect(ended.player.moveTo).toHaveBeenCalledWith(expect.objectContaining({id: 'radio'}));
  });

  it('ändert ohne den Modus nichts am Ende der Warteschlange', async () => {
    mocks.extras.radioOnly = undefined;
    const {player} = setup({at: 'other', status: STATUS.IDLE});
    expect(await queueEndHandler(player as any)).toBeNull();
    expect(player.moveTo).not.toHaveBeenCalled();
  });

  it('/radio-mode: nur Administratoren und der Besitzer', async () => {
    const {player} = setup({});
    const command = new RadioModeCommand({get: () => player} as any);
    const run = async (id: string, admin: boolean) => {
      const reply = vi.fn();
      await command.execute({user: {id}, guild: {id: 'guild'}, memberPermissions: {has: () => admin}, options: {getSubcommand: () => 'off'}, reply} as any);
      return reply;
    };

    await expect(run('someone', false)).rejects.toThrow('nur Administratoren');
    expect(mocks.update).not.toHaveBeenCalled();
    expect(await run('someone', true)).toHaveBeenCalled();
    expect(await run('owner', false)).toHaveBeenCalled();
    expect(mocks.update).toHaveBeenCalledWith('guild', {radioOnly: undefined});
  });
});
