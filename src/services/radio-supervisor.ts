import {ChannelType, type Client, type Guild} from 'discord.js';
import {VoiceConnectionStatus} from '@discordjs/voice';
import type PlayerManager from '../managers/player.js';
import {getOwnerId} from '../utils/access.js';
import {getSizeWithoutBots} from '../utils/channels.js';
import {getGuildExtras} from '../utils/guild-extras.js';
import {getGuildState} from '../utils/licenses.js';
import {getRadioMode, getRadioSeed, hasOwnerSong} from '../utils/radio-mode.js';
import {startRadioPlayback, switchToRadio} from './autoplay.js';
import {STATUS} from './player-types.js';

/*
 * Hält im Nur-Radio-Modus auf jedem Server mit Radio-Kanal das Radio am Laufen:
 * beitreten, nach Abbrüchen neu starten, nach Songs des Besitzers zurückkehren.
 */

const CHECK_INTERVAL_MS = 30_000;
const RETRY_AFTER_FAILURE_MS = 2 * 60_000;

const busy = new Set<string>();
const retryAt = new Map<string, number>();

const ensureRadio = async (guild: Guild, playerManager: PlayerManager): Promise<void> => {
  const state = await getGuildState(guild);
  const {radioChannelId} = await getGuildExtras(guild.id);
  const seed = await getRadioSeed(guild.id);
  if ((state.kind !== 'owner' && state.kind !== 'licensed') || !(await getRadioMode()).enabled) {
    return;
  }

  const player = radioChannelId ? playerManager.get(guild.id) : playerManager.getExisting(guild.id);
  if (!player) {
    return;
  }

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

  if (!radioChannelId) {
    // Ohne Radio-Kanal endet hier nur die normale Wiedergabe.
    if (channelId && player.getCurrent() && !ownerSession) {
      player.stop();
    }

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

const check = async (guild: Guild, playerManager: PlayerManager): Promise<void> => {
  if (busy.has(guild.id) || (retryAt.get(guild.id) ?? 0) > Date.now()) {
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

/** Alle Server prüfen. `force` ignoriert die Wartezeit nach Fehlern (beim Einschalten). */
export const checkRadios = async (client: Client, playerManager: PlayerManager, force = false): Promise<void> => {
  if (!(await getRadioMode()).enabled) {
    return;
  }

  if (force) {
    retryAt.clear();
  }

  await Promise.all(client.guilds.cache.map(async guild => check(guild, playerManager)));
};

export const startRadioSupervisor = (client: Client, playerManager: PlayerManager): void => {
  const run = () => {
    checkRadios(client, playerManager).catch((error: unknown) => {
      console.error(`Radio-Prüfung fehlgeschlagen: ${String((error as Error).message ?? error)}`);
    });
  };

  run();
  setInterval(run, CHECK_INTERVAL_MS).unref();
};
