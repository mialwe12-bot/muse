import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type PlayerManager from '../managers/player.js';
import {setRestarting} from '../utils/restart-state.js';
import {DATA_DIR} from './config.js';
import type Player from './player.js';
import {STATUS} from './player-types.js';
import type QueuePersistence from './queue-persistence.js';

/*
 * Geplanter Neustart: Vor dem Beenden läuft auf jedem Server der aktuelle Song
 * zu Ende, dann kommt eine kurze Ansage. Erst wenn alle Server so weit sind,
 * wird neu gestartet; die Warteschlangen gehen danach weiter.
 *
 * Angefordert wird das über data/restart-request.json, geschrieben vom
 * Deploy-Skript (mode "hold": Bot wartet danach auf den Neustart von außen)
 * oder von src/scripts/start.sh beim Stoppen im Panel (mode "exit": Bot
 * beendet sich selbst). Den Stand liefert data/restart-status:
 * "waiting <Anzahl Server>" oder "ready".
 */

const POLL_MS = 1000;
const DEFAULT_MAX_WAIT_SECONDS = 540;
const NEXT_SONG_TIMEOUT_MS = 30_000;
/** Bleibt der Neustart von außen aus (Deploy abgebrochen), beendet sich der Bot selbst; Pelican startet ihn dann neu. */
const HOLD_TIMEOUT_MS = 3 * 60_000;
const ANNOUNCEMENT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'audio', 'neustart.ogg');

type RestartRequest = {mode: 'hold' | 'exit'; maxWaitSeconds: number};

const wait = async (ms: number) => new Promise<void>(resolve => {
  setTimeout(resolve, ms);
});

export default class RestartCoordinator {
  private readonly requestFile: string;
  private readonly statusFile: string;
  private request?: RestartRequest;
  private deadline = Infinity;
  private ready = false;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly playerManager: PlayerManager,
    private readonly persistence: Pick<QueuePersistence, 'saveNow'>,
    private readonly exit: () => void = () => process.exit(0),
    directory = DATA_DIR,
  ) {
    this.requestFile = path.join(directory, 'restart-request.json');
    this.statusFile = path.join(directory, 'restart-status');
  }

  start(): void {
    // Reste vom letzten Neustart dürfen keinen neuen auslösen.
    fs.rmSync(this.requestFile, {force: true});
    fs.rmSync(this.statusFile, {force: true});
    this.timer = setInterval(() => {
      this.checkRequest();
    }, POLL_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private checkRequest(): void {
    const request = this.takeRequest();
    if (!request) {
      return;
    }

    // Kommt während des Wartens noch eine Anforderung, gilt die frühere Frist.
    this.deadline = Math.min(this.deadline, Date.now() + (request.maxWaitSeconds * 1000));
    if (this.request) {
      if (request.mode === 'exit') {
        this.request.mode = 'exit';
      }

      if (this.ready) {
        this.finish();
      }

      return;
    }

    this.request = request;
    void this.run();
  }

  private takeRequest(): RestartRequest | undefined {
    let raw: string;
    try {
      raw = fs.readFileSync(this.requestFile, 'utf8');
      fs.rmSync(this.requestFile, {force: true});
    } catch {
      return undefined;
    }

    let data: Partial<RestartRequest> = {};
    try {
      data = JSON.parse(raw) as Partial<RestartRequest>;
    } catch {
      console.warn('Neustart-Anforderung nicht lesbar, nehme die Standardwerte.');
    }

    const seconds = Number(data?.maxWaitSeconds);
    return {
      mode: data?.mode === 'hold' ? 'hold' : 'exit',
      maxWaitSeconds: Number.isFinite(seconds) && seconds >= 0 ? seconds : DEFAULT_MAX_WAIT_SECONDS,
    };
  }

  private async run(): Promise<void> {
    setRestarting(true);
    const waiting = new Set(this.playerManager.all());
    console.log('Neustart angefordert: warte auf das Ende der laufenden Songs.');
    this.writeStatus(`waiting ${waiting.size}`);
    await Promise.all([...waiting].map(async player => {
      try {
        await this.finishPlayer(player);
      } catch (error: unknown) {
        console.warn(`Neustart-Ansage für ${player.guildId} fehlgeschlagen: ${String((error as Error).message ?? error)}`);
      } finally {
        waiting.delete(player);
        this.writeStatus(`waiting ${waiting.size}`);
      }
    }));

    this.ready = true;
    this.finish();
  }

  private async finishPlayer(player: Player): Promise<void> {
    if (player.status !== STATUS.PLAYING) {
      // Pausiert oder still: nichts abzuwarten, aber auch nichts Neues starten.
      void player.holdForRestart();
      return;
    }

    player.requestRestartHold();
    while (!player.isHeldForRestart && player.status === STATUS.PLAYING
      && Date.now() < this.deadline && player.hasListeners() && !player.getCurrent()?.isLive) {
      // eslint-disable-next-line no-await-in-loop
      await wait(500);
    }

    // Livestream, Frist abgelaufen oder niemand hört zu: Position merken und anhalten.
    const next = player.holdForRestart();
    if (player.hasListeners()) {
      await player.playAnnouncement(ANNOUNCEMENT);
    }

    await Promise.race([next, wait(NEXT_SONG_TIMEOUT_MS)]);
  }

  private finish(): void {
    this.persistence.saveNow();
    this.writeStatus('ready');
    console.log('Alle Server sind bereit für den Neustart.');
    if (this.request?.mode === 'exit') {
      this.exit();
      return;
    }

    setTimeout(() => {
      console.warn('Der angekündigte Neustart kam nicht, beende mich selbst.');
      this.exit();
    }, HOLD_TIMEOUT_MS);
  }

  private writeStatus(status: string): void {
    try {
      fs.writeFileSync(`${this.statusFile}.tmp`, `${status}\n`);
      fs.renameSync(`${this.statusFile}.tmp`, this.statusFile);
    } catch (error: unknown) {
      console.warn(`Neustart-Status nicht gespeichert: ${String((error as Error).message ?? error)}`);
    }
  }
}
