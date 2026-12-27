import fs from 'node:fs/promises';
import path from 'node:path';
import {DATA_DIR} from '../services/config.js';
import {getOwnerId, isOwner} from './access.js';
import {getGuildExtras} from './guild-extras.js';

/*
 * Nur-Radio-Modus (gilt für alle Server, Schalter: /radio-mode, nur Bot-Besitzer):
 * Der Bot spielt in jedem eingerichteten Radio-Kanal (/config set-radio) durch.
 * Songs wünschen und die Wiedergabe steuern kann dann nur noch der Bot-Besitzer;
 * nach seinen Songs geht es zurück ins Radio (siehe services/radio-supervisor.ts).
 */

export type RadioMode = {
  enabled: boolean;
  /** Startpunkt für Server ohne eigenen Radio-Startpunkt. */
  seed?: string;
};

/** Wird benutzt, wenn weder der Server noch der Modus einen Startpunkt hat. */
export const DEFAULT_RADIO_SEED = 'aktuelle Charts Hits';

const FILE = path.join(DATA_DIR, 'radio-mode.json');
let cache: RadioMode | undefined;

export const getRadioMode = async (): Promise<RadioMode> => {
  if (cache) {
    return cache;
  }

  try {
    cache = JSON.parse(await fs.readFile(FILE, 'utf8')) as RadioMode;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }

    cache = {enabled: false};
  }

  return cache;
};

export const setRadioMode = async (mode: RadioMode): Promise<void> => {
  await fs.mkdir(DATA_DIR, {recursive: true});
  const temporary = `${FILE}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(mode, null, 2));
  await fs.rename(temporary, FILE);
  cache = mode;
};

/** Startpunkt des Radios; ohne Nur-Radio-Modus nur der des Servers. */
export const getRadioSeed = async (guildId: string): Promise<string | undefined> => {
  const [mode, {radioSeed}] = await Promise.all([getRadioMode(), getGuildExtras(guildId)]);
  return radioSeed ?? (mode.enabled ? mode.seed ?? DEFAULT_RADIO_SEED : undefined);
};

/** Fehlermeldung, wenn der Nutzer wegen des Nur-Radio-Modus nichts abspielen/steuern darf. */
export const radioModeDenial = async (userId: string, guildId: string): Promise<string | undefined> => {
  if (!(await getRadioMode()).enabled || isOwner(userId)) {
    return undefined;
  }

  const {radioChannelId} = await getGuildExtras(guildId);
  return `gerade läuft nur Radio, Songs wünschen und steuern ist abgeschaltet.${radioChannelId ? ` Das Radio hörst du in <#${radioChannelId}>.` : ''}`;
};

/** Hat der Bot-Besitzer einen dieser Songs angefordert? */
export const hasOwnerSong = (songs: Array<{requestedBy: string} | null>): boolean => {
  const ownerId = getOwnerId();
  return ownerId !== undefined && songs.some(song => song?.requestedBy === ownerId);
};
