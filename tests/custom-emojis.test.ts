import {readdirSync} from 'node:fs';
import {beforeEach, describe, expect, it, vi} from 'vitest';

type Item = {id: string; name: string; animated: boolean};
const COUNT = readdirSync('src/assets/emojis').length;

const makeClient = (items: Item[] = []) => {
  const store = new Map(items.map(item => [item.id, item]));
  let next = 1;
  const emojis = {
    fetch: vi.fn(async () => new Map(store)),
    create: vi.fn(async ({name}: {name: string}) => {
      const item = {id: `10000000000000000${next++}`, name, animated: name.includes('equalizer')};
      store.set(item.id, item);
      return item;
    }),
    delete: vi.fn(async (id: string) => {
      store.delete(id);
    }),
  };
  return {client: {application: {emojis}} as never, emojis, store};
};

let subject: typeof import('../src/utils/custom-emojis.js');
let embeds: typeof import('../src/utils/embeds.js');
beforeEach(async () => {
  vi.resetModules();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  subject = await import('../src/utils/custom-emojis.js');
  embeds = await import('../src/utils/embeds.js');
});

describe('custom emojis', () => {
  it('keeps the normal emojis until the images are uploaded', () => {
    expect(subject.withCustomEmoji('✅ Fertig', 256)).toBe('✅ Fertig');
    expect(subject.buttonEmoji('⏭️', false)).toEqual({name: '⏭️'});
    expect(subject.customProgressBar(0.5)).toBeNull();
  });

  it('uploads once, reuses on restart and removes only its own outdated emojis', async () => {
    const {client, emojis, store} = makeClient([
      {id: '1', name: 'bm_play_000000', animated: false},
      {id: '2', name: 'eigenes', animated: false},
    ]);
    await subject.syncCustomEmojis(client);
    expect(emojis.create).toHaveBeenCalledTimes(COUNT);
    expect(emojis.delete.mock.calls).toEqual([['1']]);
    expect(store.has('2')).toBe(true);
    for (const {name} of store.values()) {
      expect(name).toMatch(/^\w{2,32}$/);
    }

    await subject.syncCustomEmojis(client);
    expect(emojis.create).toHaveBeenCalledTimes(COUNT);
  });

  it('replaces leading emojis in embeds and buttons, but not inside text', async () => {
    await subject.syncCustomEmojis(makeClient().client);
    expect(embeds.notice('success', '⏭️ Übersprungen').data.title).toMatch(/^<:bm_next_\w{6}:\d+> Übersprungen$/);
    expect(embeds.errorEmbed('x').data.title).toMatch(/^<:bm_error_\w{6}:\d+> Fehler$/);
    expect(subject.withCustomEmoji('Song 🎵 Name', 256)).toBe('Song 🎵 Name');
    expect(subject.withCustomEmoji(`🎵 ${'a'.repeat(250)}`, 256)).toBe(`🎵 ${'a'.repeat(250)}`);
    expect(subject.buttonEmoji('⏹️', true)).toMatchObject({id: expect.any(String), name: expect.stringMatching(/^bm_stop_plain_/)});
    expect(subject.buttonEmoji('⏭️', false)).toMatchObject({name: expect.stringMatching(/^bm_next_/)});
    expect(subject.emoji('equalizer', '')).toMatch(/^<a:/);
  });

  it.each([[0, 0], [0.5, 20], [1, 40], [2, 40], [Number.NaN, 0]])('draws progress %s with %i filled steps', async (progress, steps) => {
    await subject.syncCustomEmojis(makeClient().client);
    const cells = [...subject.customProgressBar(progress)!.matchAll(/bm_bar_\w+?_(\d)_/g)].map(match => Number(match[1]));
    expect(cells).toHaveLength(10);
    expect(cells.reduce((sum, value) => sum + value, 0)).toBe(steps);
  });

  it('keeps old emojis and falls back when an upload fails', async () => {
    const {client, emojis} = makeClient([{id: '1', name: 'bm_play_000000', animated: false}]);
    emojis.create.mockRejectedValue(new Error('nope'));
    await subject.prepareCustomEmojis(client);
    expect(emojis.delete).not.toHaveBeenCalled();
    expect(subject.emoji('play', '▶️')).toBe('▶️');
  });

  it('labels only the queue button and gives every button an icon', async () => {
    const {buildSessionMessage, buildQueueMessage} = await import('../src/utils/build-session-message.js');
    const song = {title: 'Song', artist: 'Artist', url: 'abcdefghijk', length: 100, offset: 0, source: 0,
      isLive: false, playlist: null, thumbnailUrl: null, addedInChannelId: '1', requestedBy: '2'};
    const player = {getCurrent: () => song, getQueue: () => Array.from({length: 30}, () => song), queueSize: () => 30,
      isQueueEmpty: () => false, canGoBack: () => true, canGoForward: () => true, getPosition: () => 5, getVolume: () => 100,
      status: 0, loopCurrentSong: true, loopCurrentQueue: false} as never;
    const session = {id: 'session', entries: []} as never;
    const buttons = [buildSessionMessage(session, player), buildQueueMessage(session, player, 1)]
      .flatMap(({components}) => components).flatMap(({components}) => components);

    expect(buttons).toHaveLength(11);
    expect(buttons.map(({label}) => label).filter(Boolean)).toEqual(['Warteschlange']);
    expect(buttons.every(({emoji}) => Boolean(emoji.name))).toBe(true);
  });
});
