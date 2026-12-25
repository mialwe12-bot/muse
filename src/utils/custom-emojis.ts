import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Client} from 'discord.js';

/*
 * Eigene Emojis von ByteMusic. Sie gehören der Discord-App, funktionieren also
 * auf jedem Server und belegen dort keine Emoji-Plätze. Die Bilder liegen in
 * src/assets/emojis (gezeichnet von assets/emojis/generate.py). Beim Start lädt
 * der Bot neue und geänderte hoch. Fehlt eines, bleibt es beim normalen Emoji.
 */

const DIRECTORY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'emojis');
/** Nur Emojis mit diesem Anfang werden verwaltet, andere der App bleiben unberührt. */
const PREFIX = 'bm_';
const STARTUP_WAIT_MS = 10_000;

type CustomEmoji = {id: string; name: string; animated: boolean};
const available = new Map<string, CustomEmoji>();

/** Normales Emoji (ohne Variation Selector) → Name der Bilddatei. */
const BY_UNICODE: Record<string, string> = {
  '✅': 'success', '👍': 'success', '🚫': 'error', '❌': 'error', '⛔': 'lock', '⚠': 'warning',
  '⏳': 'clock', '⌛': 'clock', '⏰': 'clock', '➕': 'plus', '🔑': 'key', '⚙': 'settings',
  '🗑': 'trash', '🧹': 'trash', '⭐': 'star', '🎵': 'music', '📝': 'lyrics', '📜': 'queue', '🏁': 'flag',
  '▶': 'play', '⏸': 'pause', '⏹': 'stop', '⏮': 'previous', '⏭': 'next', '⏪': 'rewind', '⏩': 'forward',
  '🔀': 'shuffle', '🔁': 'loop', '🔄': 'restart', '🔂': 'loop_one', '🔇': 'mute', '🔉': 'volume_low', '🔊': 'volume_high',
};

const LEADING_EMOJI = /^(\p{Extended_Pictographic})\uFE0F?(?=\s|$)/u;

const format = ({id, name, animated}: CustomEmoji) => `<${animated ? 'a' : ''}:${name}:${id}>`;

/** Eigenes Emoji als Text, sonst `fallback`. */
export const emoji = (name: string, fallback: string): string => {
  const custom = available.get(name);
  return custom ? format(custom) : fallback;
};

/** Ersetzt ein Emoji am Textanfang durch das eigene, sofern das Ergebnis in `limit` passt. */
export const withCustomEmoji = (text: string, limit: number): string => {
  const match = LEADING_EMOJI.exec(text);
  const custom = match && available.get(BY_UNICODE[match[1]]);
  if (!custom) {
    return text;
  }

  const result = format(custom) + text.slice(match[0].length);
  return result.length <= limit ? result : text;
};

/**
 * Trennt „⏭ Nächster“ in Beschriftung und eigenes Button-Emoji. Auf farbigen
 * Buttons (`plain`) wird das weiße Symbol ohne Hintergrund genommen.
 */
export const splitButtonLabel = (label: string, plain: boolean): {label: string; emoji?: CustomEmoji} => {
  const match = LEADING_EMOJI.exec(label);
  const name = match && BY_UNICODE[match[1]];
  const custom = name && ((plain ? available.get(`${name}_plain`) : undefined) ?? available.get(name));
  return custom ? {label: label.slice(match[0].length).trim(), emoji: custom} : {label};
};

const BAR_CELLS = 10;
const BAR_STEPS = 4;

/** Fortschrittsbalken aus eigenen Emojis oder null, wenn nicht alle Teile da sind. */
export const customProgressBar = (progress: number): string | null => {
  const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
  const filled = Math.floor(clamped * BAR_CELLS * BAR_STEPS);
  let bar = '';
  for (let cell = 0; cell < BAR_CELLS; cell++) {
    const part = cell === 0 ? 'start' : cell === BAR_CELLS - 1 ? 'end' : 'middle';
    const custom = available.get(`bar_${part}_${Math.max(0, Math.min(BAR_STEPS, filled - (cell * BAR_STEPS)))}`);
    if (!custom) {
      return null;
    }

    bar += format(custom);
  }

  return bar;
};

/** Gleicht die Bilder mit den Emojis der App ab. Der Hash im Namen erkennt geänderte Bilder. */
export const syncCustomEmojis = async (client: Client, directory = DIRECTORY): Promise<void> => {
  const manager = client.application!.emojis;
  const existing = [...(await manager.fetch()).values()].filter(item => item.name?.startsWith(PREFIX));
  const files = (await fs.readdir(directory)).filter(file => /\.(png|gif)$/.test(file)).sort();
  const wanted = new Set<string>();
  const missing: Array<{key: string; name: string; image: Buffer}> = [];

  for (const file of files) {
    // eslint-disable-next-line no-await-in-loop
    const image = await fs.readFile(path.join(directory, file));
    const key = path.parse(file).name;
    const name = `${PREFIX}${key}_${createHash('sha256').update(image).digest('hex').slice(0, 6)}`;
    wanted.add(name);
    const known = existing.find(item => item.name === name);
    if (known) {
      available.set(key, {id: known.id, name, animated: Boolean(known.animated)});
    } else {
      missing.push({key, name, image});
    }
  }

  let failed = 0;
  for (const {key, name, image} of missing) {
    try {
      // Nacheinander, damit Discords Rate-Limit nicht greift.
      // eslint-disable-next-line no-await-in-loop
      const created = await manager.create({attachment: image, name});
      available.set(key, {id: created.id, name, animated: Boolean(created.animated)});
    } catch (error: unknown) {
      failed++;
      console.warn(`Emoji ${name} konnte nicht hochgeladen werden: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Veraltete Fassungen erst entfernen, wenn alle neuen da sind.
  const outdated = failed === 0 ? existing.filter(item => !wanted.has(item.name)) : [];
  for (const item of outdated) {
    // eslint-disable-next-line no-await-in-loop
    await manager.delete(item.id).catch(() => undefined);
  }

  console.log(`Eigene Emojis: ${available.size}/${files.length} bereit, ${missing.length - failed} neu hochgeladen, ${outdated.length} alte entfernt.`);
};

/** Beim Start: kurz auf die Emojis warten, ein langsamer Upload läuft im Hintergrund weiter. */
export const prepareCustomEmojis = async (client: Client): Promise<void> => {
  const sync = syncCustomEmojis(client).catch((error: unknown) => {
    console.warn(`Eigene Emojis nicht verfügbar, nutze normale: ${error instanceof Error ? error.message : String(error)}`);
  });
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([sync, new Promise<void>(resolve => {
    timer = setTimeout(resolve, STARTUP_WAIT_MS);
  })]);
  clearTimeout(timer);
};
