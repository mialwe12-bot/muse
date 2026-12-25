import 'reflect-metadata';
import {readFileSync} from 'node:fs';
import {DiscordAPIError} from 'discord.js';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import ProfilePicture from '../src/commands/profile-picture.js';

const PNG = readFileSync('src/assets/emojis/play.png');
const GIF = readFileSync('src/assets/emojis/equalizer.gif');

const setup = (subcommand = 'set', size = 1000) => {
  const editMe = vi.fn(async (_options: {avatar: string | null}) => ({displayAvatarURL: () => 'https://cdn.example/avatar.png'}));
  const interaction = {
    guild: {id: 'guild-id', members: {editMe}},
    user: {id: 'user-id', tag: 'user'},
    options: {getSubcommand: () => subcommand, getAttachment: () => ({size, url: 'https://cdn.example/upload'})},
    deferReply: vi.fn(async () => undefined),
    editReply: vi.fn(async () => undefined),
  };
  return {editMe, interaction, run: async () => new ProfilePicture().execute(interaction as never)};
};

const respondWith = (data: Uint8Array | string, status = 200) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(data, {status})));
};

const apiError = (message: string) => new DiscordAPIError({code: 50035, message, errors: {}} as never, 50035, 400, 'PATCH', 'https://discord.example', {});

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('/profile-picture', () => {
  it('is limited to members who can manage the server', () => {
    expect(new ProfilePicture().slashCommand.toJSON()).toMatchObject({default_member_permissions: '32', dm_permission: false});
  });

  it.each([['png', PNG], ['gif', GIF]])('sets a %s for this server only', async (type, data) => {
    respondWith(data);
    const {editMe, interaction, run} = setup();
    await run();
    expect(editMe.mock.calls[0][0].avatar).toBe(`data:image/${type};base64,${data.toString('base64')}`);
    expect(interaction.editReply).toHaveBeenCalledOnce();
  });

  it('resets without downloading anything', async () => {
    respondWith('');
    const {editMe, run} = setup('reset');
    await run();
    expect(fetch).not.toHaveBeenCalled();
    expect(editMe.mock.calls[0][0].avatar).toBeNull();
  });

  it('rejects oversized files before downloading', async () => {
    respondWith(PNG);
    const {editMe, run} = setup('set', 9 * 1024 * 1024);
    await expect(run()).rejects.toThrow('8 MB');
    expect(fetch).not.toHaveBeenCalled();
    expect(editMe).not.toHaveBeenCalled();
  });

  it('rejects files that only pretend to be images and failed downloads', async () => {
    const {editMe, run} = setup();
    respondWith('<svg></svg>');
    await expect(run()).rejects.toThrow('kein PNG');
    respondWith('', 404);
    await expect(run()).rejects.toThrow('herunterladen');
    expect(editMe).not.toHaveBeenCalled();
  });

  it.each([
    ['AVATAR_RATE_LIMIT: You are changing your avatar too fast.', 'zu oft'],
    ['Invalid Form Body', 'abgelehnt'],
  ])('explains the Discord error %s', async (message, expected) => {
    respondWith(PNG);
    const {editMe, run} = setup();
    editMe.mockRejectedValue(apiError(message));
    await expect(run()).rejects.toThrow(expected);
  });
});
