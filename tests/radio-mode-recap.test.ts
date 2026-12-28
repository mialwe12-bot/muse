import 'reflect-metadata';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({radioOnly: true}));
vi.mock('../src/utils/radio-mode.js', () => ({isRadioOnly: async () => mocks.radioOnly, radioModeDenial: async () => undefined}));
vi.mock('../src/utils/can-use-playback-command.js', () => ({default: vi.fn()}));
vi.mock('../src/utils/dj.js', () => ({decideControl: vi.fn()}));
vi.mock('../src/utils/get-guild-settings.js', () => ({getGuildSettings: async () => ({defaultQueuePageSize: 10})}));
vi.mock('../src/services/session-history-store.js', () => ({default: class {}}));

import SessionPlayer from '../src/services/session-player.js';
import {MediaSource, STATUS} from '../src/services/player-types.js';
import type {ListeningSessionRecord} from '../src/services/listening-session.js';

const track = {title: 'Song', url: 'abcdefghijk', artist: 'A', source: MediaSource.Youtube, offset: 0, length: 180, isLive: false, thumbnailUrl: null, requestedBy: 'bot', addedInChannelId: 'channel', playlist: null};
const setup = ({messageId = '100' as string | null, content = '', ended = true} = {}) => {
  const session: ListeningSessionRecord = {
    id: 'session', guildId: 'guild', voiceChannelId: 'voice', channelId: 'channel', messageId,
    startedAt: new Date(), endedAt: ended ? new Date() : null, endReason: ended ? 'interrupted' : null,
    entries: [{...track, id: 'entry', source: 'Youtube', startedAt: new Date(), endedAt: null, status: 'playing'}],
  };
  const card = {id: '100', channelId: 'channel', content, edit: vi.fn(async () => undefined), delete: vi.fn(async () => undefined)};
  const page = {id: '101', delete: vi.fn(async () => undefined)};
  const channel = {
    id: 'channel', guild: {id: 'guild'}, isTextBased: () => true, send: vi.fn(async () => card),
    messages: {fetch: vi.fn(async ({message}: {message: string}) => message === '101' ? page : card)},
    client: {channels: {fetch: vi.fn()}},
  };
  channel.client.channels.fetch.mockResolvedValue(channel);
  const store = {
    interruptOpenSessions: vi.fn(async () => [session]), save: vi.fn(async () => undefined), load: vi.fn(async () => session),
    markRecovered: vi.fn(async () => undefined), loadHistoryMessages: vi.fn(async () => [] as unknown[]), deleteHistoryMessage: vi.fn(async () => undefined),
  };
  let updater: (() => Promise<void>) | undefined;
  const player = {
    guildId: 'guild', status: STATUS.PLAYING, getCurrent: vi.fn(() => track as typeof track | null), getQueue: () => [], getPosition: () => 0,
    queueSize: () => 0, getVolume: () => 100, canGoBack: () => false, canGoForward: () => false, isQueueEmpty: () => true, refreshPlayingMessage: vi.fn(),
    listeningSession: {snapshot: () => structuredClone(session), flush: async () => undefined, setChannel: vi.fn(), setMessage: vi.fn()},
    setPlayingMessageUpdater: (next: () => Promise<void>) => {
      updater = next;
    },
  };
  const service = new SessionPlayer({getExisting: () => player} as never, store as never);
  const recover = async () => {
    await service.prepareRecovery();
    await service.recover(channel.client as never);
  };

  return {session, card, page, channel, store, player, service, recover, update: async () => updater!()};
};

beforeEach(() => {
  mocks.radioOnly = true;
});

describe('Session-Rückblick im Nur-Radio-Modus', () => {
  it('postet nach einem Neustart keinen Rückblick', async () => {
    const f = setup({messageId: null});
    await f.recover();
    expect(f.channel.send).not.toHaveBeenCalled();
    expect(f.store.markRecovered).toHaveBeenCalledWith('session');
  });

  it('postet ihn im normalen Modus weiterhin', async () => {
    mocks.radioOnly = false;
    const f = setup({messageId: null});
    await f.recover();
    expect(f.channel.send).toHaveBeenCalledOnce();
  });

  it('löscht nach einem Neustart die alte Player-Karte samt Fortsetzungen', async () => {
    const f = setup();
    f.store.loadHistoryMessages.mockResolvedValue([{position: 1, messageId: '101', afterMessageId: null, nonce: null}]);
    await f.recover();
    expect(f.card.edit).not.toHaveBeenCalled();
    expect(f.card.delete).toHaveBeenCalledOnce();
    expect(f.page.delete).toHaveBeenCalledOnce();
    expect(f.store.markRecovered).toHaveBeenCalledWith('session');
  });

  it('lässt die Antwort auf /play stehen und entfernt nur den Player', async () => {
    const f = setup({content: 'hinzugefügt'});
    await f.recover();
    expect(f.card.delete).not.toHaveBeenCalled();
    expect(f.card.edit).toHaveBeenCalledExactlyOnceWith({embeds: [], components: []});
  });

  it('zeigt den Player ohne Buttons und bringt sie nach dem Ausschalten zurück', async () => {
    const f = setup({ended: false, messageId: null});
    const components = (mock: {mock: {calls: unknown[][]}}) => (mock.mock.calls.at(-1)![0] as {components: unknown[]}).components;
    await f.service.ensureMessage(f.player as never, f.channel as never);
    expect(components(f.channel.send)).toEqual([]);

    f.session.messageId = '100';
    await f.update();
    expect(components(f.card.edit)).toEqual([]);

    mocks.radioOnly = false;
    await f.update();
    expect(components(f.card.edit)).toHaveLength(2);
  });

  it('zeigt den laufenden Player, aber weder in Song-Lücken noch am Ende einen Rückblick', async () => {
    const f = setup({ended: false});
    await f.service.ensureMessage(f.player as never, f.channel as never);
    await f.update();
    expect(f.card.edit).toHaveBeenCalledOnce();

    f.player.getCurrent.mockReturnValue(null);
    await f.update();
    expect(f.card.edit).toHaveBeenCalledOnce();
    expect(f.card.delete).not.toHaveBeenCalled();

    f.session.endedAt = new Date();
    await f.update();
    expect(f.card.edit).toHaveBeenCalledOnce();
    expect(f.card.delete).toHaveBeenCalledOnce();
  });
});
