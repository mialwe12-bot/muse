import {ChannelType, type Client, type Guild} from 'discord.js';
import {VoiceConnectionStatus} from '@discordjs/voice';
import type PlayerManager from '../managers/player.js';
import {getOwnerId} from '../utils/access.js';
import {getSizeWithoutBots} from '../utils/channels.js';
import {getGuildExtras} from '../utils/guild-extras.js';
import {getGuildState} from '../utils/licenses.js';
import {getRadioSeed, hasOwnerSong, isRadioOnly} from '../utils/radio-mode.js';
import {startRadioPlayback, switchToRadio} from './autoplay.js';
import {STATUS} from './player-types.js';
import {isRestarting} from '../utils/restart-state.js';

/*
 * Hält auf Servern mit Nur-Radio-Modus das Radio am Laufen:
 * beitreten, nach Abbrüchen neu starten, nach Songs des Besitzers zurückkehren.
 */

const CHECK_INTERVAL_MS = 30_000;
const RETRY_AFTER_FAILURE_MS = 2 * 60_000;

const busy = new Set<string>();
const retryAt = new Map<string, number>();

const ensureRadio = async (guild: Guild, playerManager: PlayerManager): Promise<void> => {
  if (!await isRadioOnly(guild.id)) {
    return;
  }

  const state = await getGuildState(guild);
  const {radioChannelId} = await getGuildExtras(guild.id);
  const seed = await getRadioSeed(guild.id);
  if (state.kind !== 'owner' && state.kind !== 'licensed') {
    return;
  }

  const player = playerManager.get(guild.id);

  const channelId = player.getVoiceChannelId();
  if (channelId && player.voiceConnection?.state.status !== VoiceConnectionStatus.Ready) {
    // Verbindung wird gerade auf- oder neu aufgebaut.
    return;
  }

  const ownerSession = hasOwnerSong([player.getCurrent(), ...player.getQueue()]);
  const channel = channelId ? guild.channels.cache.get(channelId) : undefined;
  const voiceChannel = channel?.type === ChannelType.GuildVoice ? channel : undefined;
  if (ownerSession && voiceChannel && getSizeWithoutBots(voiceChannel) > 0) {
    return;
  }

  if (!ownerSession && player.queueSize() > 0) {
    player.clear();
  }

  if (channelId !== radioChannelId || !voiceChannel) {
    await switchToRadio(player, guild);
    return;
  }

  // Hat der Besitzer im Radio-Kanal pausiert oder eine Schleife an, bleibt das so.
  if (voiceChannel.members.has(getOwnerId() ?? '')) {
    if (player.status === STATUS.PAUSED) {
      return;
    }
  } else {
    player.loopCurrentSong = false;
    player.loopCurrentQueue = false;
  }

  if (player.status !== STATUS.PLAYING) {
    await startRadioPlayback(player, voiceChannel, seed);
  }
};

/** Einen Server prüfen. `force` ignoriert die Wartezeit nach Fehlern (beim Einschalten). */
export const checkRadio = async (guild: Guild, playerManager: PlayerManager, force = false): Promise<void> => {
  if (force) {
    retryAt.delete(guild.id);
  }

  if (isRestarting() || busy.has(guild.id) || (retryAt.get(guild.id) ?? 0) > Date.now()) {
    return;
  }

  busy.add(guild.id);
  try {
    await ensureRadio(guild, playerManager);
    retryAt.delete(guild.id);
  } catch (error: unknown) {
    retryAt.set(guild.id, Date.now() + RETRY_AFTER_FAILURE_MS);
    console.warn(`Radio für ${guild.id} nicht gestartet: ${String((error as Error).message ?? error)}`);
    // Beim nächsten Versuch nicht wieder am selben kaputten Song hängen bleiben.
    const player = playerManager.getExisting(guild.id);
    if (player?.voiceConnection && player.getCurrent() && player.status !== STATUS.PLAYING) {
      player.manualForward(1);
    }
  } finally {
    busy.delete(guild.id);
  }
};

export const startRadioSupervisor = (client: Client, playerManager: PlayerManager): void => {
  const run = () => {
    Promise.all(client.guilds.cache.map(async guild => checkRadio(guild, playerManager))).catch((error: unknown) => {
      console.error(`Radio-Prüfung fehlgeschlagen: ${String((error as Error).message ?? error)}`);
    });
  };

  run();
  setInterval(run, CHECK_INTERVAL_MS).unref();
};
