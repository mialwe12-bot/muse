import {getOwnerId, isOwner} from './access.js';
import {getGuildExtras} from './guild-extras.js';

/*
 * Nur-Radio-Modus (pro Server, Schalter: /radio-mode, nur Administratoren):
 * Der Bot spielt im Radio-Kanal des Servers durch. Songs wünschen und die
 * Wiedergabe steuern kann dann nur noch der Bot-Besitzer; nach seinen Songs
 * geht es zurück ins Radio (siehe services/radio-supervisor.ts).
 */

/** Wird benutzt, wenn der Server keinen Startpunkt hat. */
export const DEFAULT_RADIO_SEED = 'aktuelle Charts Hits';

/** Gilt nur mit Radio-Kanal, sonst könnte niemand mehr etwas hören. */
export const isRadioOnly = async (guildId: string): Promise<boolean> => {
  const {radioOnly, radioChannelId} = await getGuildExtras(guildId);
  return Boolean(radioOnly && radioChannelId);
};

/** Startpunkt des Radios; ohne Nur-Radio-Modus nur der vom Server gesetzte. */
export const getRadioSeed = async (guildId: string): Promise<string | undefined> => {
  const {radioSeed} = await getGuildExtras(guildId);
  return radioSeed ?? (await isRadioOnly(guildId) ? DEFAULT_RADIO_SEED : undefined);
};

/** Fehlermeldung, wenn der Nutzer wegen des Nur-Radio-Modus nichts abspielen/steuern darf. */
export const radioModeDenial = async (userId: string, guildId: string): Promise<string | undefined> => {
  if (isOwner(userId) || !await isRadioOnly(guildId)) {
    return undefined;
  }

  const {radioChannelId} = await getGuildExtras(guildId);
  return `auf diesem Server läuft nur Radio, Songs wünschen und steuern ist abgeschaltet. Das Radio hörst du in <#${radioChannelId!}>.`;
};

/** Hat der Bot-Besitzer einen dieser Songs angefordert? */
export const hasOwnerSong = (songs: Array<{requestedBy: string} | null>): boolean => {
  const ownerId = getOwnerId();
  return ownerId !== undefined && songs.some(song => song?.requestedBy === ownerId);
};
