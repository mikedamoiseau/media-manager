import { EventEmitter } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { type DB, type KodiTv, type Settings, getSettings, saveSettings } from './db.ts';
import { scanMediaRoot, pool } from './scanner.ts';
import { cachedImage, isAllowedImage } from './images.ts';
import { reconcile, applySheetHints, syncSheetOnlyItems, importSheetRows } from './library.ts';
import { fetchSheet } from './sheet.ts';
import { type KodiConfig, KodiError, kodiCall, discoverKodi, detectPathPrefix, libraryPathPrefix, remote } from './kodi.ts';
import { listProfiles, type Profile } from './profiles.ts';
import { hasParentsCode, kidsProfile, kidsProfiles, bedtimeStop, isBedtime, allowedItems, parentsCodeForTvs, setParentsCode as storeParentsCode, type KidsProfile } from './kids.ts';
import { holdsNext, entryName, nextLabel, tellSkin, type KidOnTv } from './holdNext.ts';
import { FAVOURITES_REQUEST, RADIO_FAVOURITES, favouritesFile, shareMounted } from './radioFavourites.ts';
import { syncKidsTag, kidsViewProfile, syncSkinString, kidsFile, kidsFilesText, KIDS_FILES, LUMEN_PIN } from './kidsTag.ts';
import { syncAgeRatings } from './kodiRatings.ts';
import { syncFromKodi, matchPending, enrichTitles } from './metadata.ts';
import { Tmdb } from './tmdb.ts';
import { lanTransport } from './net.ts';
import { KodiEvents, type KodiInput, type PlayerEvent } from './kodiEvents.ts';
import { TvOwners, notePlay, kodiStates, attributeKodiChanges } from './owners.ts';
import { pickTv, addTv, editTv, tvNumber, firstTvChanged, firstRun } from './tvs.ts';
import { upNext, upNextEntries, takeFromUpNext, removeFromUpNext, dropStale, sleepOf, clearSleep, dueSleeps, forgetTv, type UpNextEntry, type Sleep } from './upnext.ts';
import { PlayError, playItem } from './playItem.ts';
import { libraryTitle, openPlay, closePlay, closeLeftOpen, missedEnd, fillPlays, logKodiChanges } from './plays.ts';
import { refreshCatalog, refreshGuides, checkStreams, writeChannelFile, channelFileText, guideFileText, pickedChannels, setPicks, setStream, setGuidePick, setKids, setLogo, setPlayer, type TvPlayer, appAddress, guideAddress, guideFile, kodiPath } from './livetv.ts';

/** How long after a play ends the next of Up next starts: Kodi has closed the last one. */
export const NEXT_PAUSE = 1000;
/** How often the sleep timers are looked at (the clock, not one long timer: right after the Mac slept). */
const SLEEP_CHECK = 15_000;
// In the settings table but not among the app's settings: new files on the NAS Kodi hasn't been asked to scan yet,
// counted up each time more are found (a request clears only the files it was sent for).
const KODI_SCAN_OWED = 'kodiScanOwed';

export interface TaskStatus {
  running: boolean;
  lastAt?: number;
  message?: string;
  error?: string;
  progress?: { done: number; total: number };
}

export interface Status {
  nas: { mounted: boolean; root: string };
  scan: TaskStatus;
  sheet: TaskStatus;
  /** The library sync, from the first TV */
  kodi: TaskStatus & { connected: boolean; transport: string };
  tvs: TvStatus[];
  /** Who's watching: the people who can be picked on a device */
  profiles: Profile[];
  /** A parents' code is set (needed before a kids profile; asked to leave kids mode) */
  kidsCode: boolean;
  metadata: TaskStatus;
  /** Live TV: the channel lists, the guides, and the file on the NAS as last written */
  live: TaskStatus & { file?: 'written' | 'same' | 'not_mounted' };
  tmdbConfigured: boolean;
  counts: Record<string, number>;
}

/** Runs `job` one at a time: asked again while it runs, it runs once more when done. */
export function oneAtATime(job: () => Promise<void>): () => Promise<void> {
  let running = false;
  let again = false;
  return async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        await job();
      } while (again);
    } finally {
      running = false;
    }
  };
}

export interface TvStatus {
  id: string;
  name: string;
  /** Kodi's event connection is up: phones on this TV can type when Kodi shows its keyboard */
  keyboard: boolean;
  /** Kodi's keyboard, while it waits for text */
  input: KodiInput | null;
  /** what plays next on this TV, in order */
  upNext: UpNextEntry[];
  sleep: Sleep;
}

export class Service extends EventEmitter {
  db: DB;
  dataDir: string;
  status: Status;
  private timer?: NodeJS.Timeout;
  private libraryTimer?: NodeJS.Timeout;
  private kodiResyncTimer?: NodeJS.Timeout;
  private kidsTimer?: NodeJS.Timeout;
  private liveTimer?: NodeJS.Timeout;
  private sleepTimer?: NodeJS.Timeout;
  /** Each TV's event connection, and the address it is for */
  private events = new Map<string, { host: string; ev: KodiEvents }>();
  private playerEvents = new Map<string, Promise<void>>();
  /** Who is watching on each TV, for whose progress Kodi's changes are. */
  readonly owners = new TvOwners();
  /** What each TV plays now, from its events: the episode a series' Up next goes on after. */
  private playingNow = new Map<string, { type: string; id: number }>();
  /** TVs whose "after this" timer ran out at an end: Kodi going on by itself is stopped too. */
  private stopChain = new Set<string>();
  /** What each TV's skin was last told about what plays next: not told again until it changes. */
  private toldSkin = new Map<string, string>();
  /** TVs whose skin may have lost it: told again at the next round (not the one telling it now). */
  private tellAgain = new Set<string>();
  /** The last error each TV gave, noted once. */
  private skinErrors = new Map<string, string>();
  private skinTurn: Promise<void> = Promise.resolve();
  private skinStringTurn: Promise<void> = Promise.resolve();
  private favouritesTurn: Promise<void> = Promise.resolve();
  private favouritesAsks = 0;
  private kodiScanTurn: Promise<void> = Promise.resolve();
  /** What a TV refused, by `<tv id> <skin string>`. */
  private skinStringErrors = new Map<string, string>();
  /** TVs whose events connection is up. */
  private liveTvs = new Set<string>();
  /** What each TV plays now, in the play log: when it started and how long it was paused. */
  private open = new Map<string, { id: number; at: number; pausedAt: number | null; paused: number }>();

  /** The port the app answers on, for the TVs to reach it. */
  readonly port: number;

  constructor(db: DB, dataDir: string, port = 8642) {
    super();
    this.port = port;
    this.setMaxListeners(100);
    this.db = db;
    this.dataDir = dataDir;
    // Plays still open when the app last stopped: their end was missed. The log's start: what the app knew before.
    closeLeftOpen(db);
    fillPlays(db);
    const s = this.settings();
    this.status = {
      nas: { mounted: existsSync(s.mediaRoot), root: s.mediaRoot },
      scan: { running: false },
      sheet: { running: false, lastAt: s.sheetImportedAt || undefined },
      kodi: { running: false, connected: false, transport: lanTransport() },
      tvs: [],
      profiles: listProfiles(db),
      kidsCode: hasParentsCode(db),
      metadata: { running: false },
      live: { running: false, lastAt: s.liveRefreshedAt || undefined },
      tmdbConfigured: !!s.tmdbKey,
      counts: {},
    };
    this.refreshTvs();
    this.refreshCounts();
  }

  /** Profiles added, changed or removed: every device hears it (one whose profile went asks again who's watching). */
  profilesChanged(): void {
    this.status.profiles = listProfiles(this.db);
    this.status.kidsCode = hasParentsCode(this.db);
    // A profile removed took its entries of Up next.
    this.refreshTvs();
    this.emitStatus();
  }

  settings(): Settings {
    return getSettings(this.db);
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const s = saveSettings(this.db, patch);
    this.status.tmdbConfigured = !!s.tmdbKey;
    this.status.nas.root = s.mediaRoot;
    if (patch.scanIntervalMin !== undefined) this.schedule();
    // The kids' list goes where the channel list now is, or the TVs reach it another way.
    if (patch.liveFile !== undefined || patch.mediaRoot !== undefined) {
      this.writeKidsFile();
      void this.syncSkinStrings((_, setting) => setting === RADIO_FAVOURITES);
    }
    this.emitStatus();
    return s;
  }

  tvs(): KodiTv[] {
    return this.settings().kodiTvs;
  }

  /** This TV, else the first. */
  tv(id?: string): KodiTv | undefined {
    return pickTv(this.tvs(), id);
  }

  kodiConfig(id?: string): KodiConfig | undefined {
    const tv = this.tv(id);
    return tv && { host: tv.host, port: tv.port, user: tv.user, pass: tv.pass };
  }

  /**
   * The TVs as changed in Settings. A new first TV, or a new address or media path for it, syncs the
   * library again; any other TV changed (`id`) only gets its media path worked out, if missing.
   */
  saveTvs(tvs: KodiTv[], id?: string): void {
    const before = this.tvs();
    this.storeTvs(tvs);
    if (firstTvChanged(before, tvs)) {
      void this.syncKodi();
    } else if (id) {
      void this.findPathPrefix(id).catch((e: Error) => console.warn(`Kodi media path: ${e.message}`));
    }
  }

  /** Saved, with the highest TV number given, and connected. */
  private storeTvs(tvs: KodiTv[]): void {
    for (const t of this.tvs()) if (!tvs.some((x) => x.id === t.id)) forgetTv(this.db, t.id);
    const last = Math.max(this.settings().kodiTvLast, ...tvs.map((t) => tvNumber(t.id)));
    saveSettings(this.db, { kodiTvs: tvs, kodiTvLast: last });
    this.connectTvs();
    this.rewriteLiveFile();
  }

  /** One event connection per TV, for its keyboard and what it plays: opened, moved or closed as the TVs change. */
  private connectTvs(): void {
    const tvs = this.tvs();
    for (const [id, e] of this.events) {
      if (tvs.some((t) => t.id === id)) continue;
      this.events.delete(id);
      e.ev.stop();
    }
    for (const tv of tvs) {
      let e = this.events.get(tv.id);
      if (!e) this.events.set(tv.id, (e = { host: '', ev: new KodiEvents(() => this.eventsChanged(tv.id), undefined, undefined, (p) => this.onPlayer(tv.id, p)) }));
      if (e.host === tv.host) continue;
      e.host = tv.host;
      e.ev.connect(tv.host);
    }
    this.tvsChanged();
  }

  /** A TV started or stopped playing: handled in the order the TV told it, as a play may first ask the TV. */
  onPlayer(tvId: string, e: PlayerEvent): Promise<void> {
    const now = Date.now();
    const next = (this.playerEvents.get(tvId) ?? Promise.resolve())
      .then(() => this.player(tvId, e, now))
      // Called from the TV's socket: an error here would stop the server, or the events after it.
      .catch((err: Error) => console.warn(`Kodi play not noted: ${err.message}`));
    this.playerEvents.set(tvId, next);
    return next;
  }

  /** A TV started a film or episode of Kodi's library: noted for whoever is watching there. */
  private async player(tvId: string, e: PlayerEvent, now: number): Promise<void> {
    if (e.kind === 'pause' || e.kind === 'resume') return this.paused(tvId, e.kind === 'pause', now);
    if (e.kind === 'stop') return this.stopped(tvId, !!e.ended, now);
    // Kodi went on to something else without saying the last one stopped.
    this.endPlay(tvId, now, false);
    if (e.item) this.playingNow.set(tvId, e.item);
    else this.playingNow.delete(tvId);
    // A skin reloaded since (a Lumen update) went back to what it had saved: told again, long before an end needs it.
    this.tellAgain.add(tvId);
    void this.syncHoldNext();
    void this.syncSkinStrings((id) => id === tvId);
    const tv = this.tvs().find((t) => t.id === tvId);
    // A TV in its kids view: what starts there is the kid's.
    const kid = tv && (await kidsViewProfile(this.db, tv));
    const owner = this.owners.start(tvId, now, this.seriesOf(e), kid);
    if (e.item?.type === 'movie' || e.item?.type === 'episode') {
      notePlay(this.db, e.item.type, e.item.id, owner, now);
      const title = libraryTitle(this.db, e.item.type, e.item.id);
      if (title) this.open.set(tvId, { id: openPlay(this.db, { profileId: owner, ...title, device: tvId, at: now }), at: now, pausedAt: null, paused: 0 });
    }
    // A kid's bedtime, or "stop after this" that ran out at the last one's end: Kodi doesn't go on with the next episode.
    const chained = this.owners.chained(tvId);
    const afterThis = this.stopChain.delete(tvId) && chained;
    if (tv && (afterThis || bedtimeStop(kidsProfile(this.db, owner), chained, new Date(now)))) {
      await remote(tv, 'stop').catch((err: Error) => console.warn(`${afterThis ? 'Sleep timer' : 'Bedtime'} stop on ${tv.name}: ${err.message}`));
    }
  }

  /** A TV stopped: an "after this" timer is done; at the end of what played, Up next goes on. */
  private async stopped(tvId: string, ended: boolean, now: number): Promise<void> {
    this.endPlay(tvId, now, ended);
    this.owners.stop(tvId, ended, now);
    this.playingNow.delete(tvId);
    const sleep = sleepOf(this.db, tvId, now);
    if (sleep && 'afterThis' in sleep) {
      clearSleep(this.db, tvId);
      if (ended) this.stopChain.add(tvId);
      this.tvsChanged();
      return;
    }
    if (!ended) return;
    // A timer due before its next look would let the next one start for a few seconds: the evening ends here.
    if (sleep && sleep.at <= now + NEXT_PAUSE + SLEEP_CHECK) return;
    if (dropStale(this.db, now).length) this.tvsChanged();
    const tv = this.tvs().find((t) => t.id === tvId);
    if (!tv || !upNext(this.db, tvId).length) return;
    await new Promise((r) => setTimeout(r, NEXT_PAUSE));
    try {
      // Something started meanwhile (the TV's remote, a Play): it stays, and the list waits.
      if ((await kodiCall<unknown[]>(tv, 'Player.GetActivePlayers')).length) return;
      // The kids view: only what the kid may watch follows, as theirs, and nothing at their bedtime.
      const kid = await this.kidInView(tv);
      if (kid && isBedtime(kid.bedtime, new Date())) return;
      await this.playNext(tvId, undefined, kid);
    } catch (err) {
      console.warn(`Up next on ${tv.name}: ${(err as Error).message}`);
    }
  }

  /**
   * Plays that entry of the TV's Up next, else the first, as the profile that added it; it leaves the list
   * once Kodi started it. One that can't play (gone from the NAS, a kid's bedtime, Kodi refused it) is
   * dropped, and the next tried; the one asked for says why. What is the TV's (Kodi not answering, its path
   * to the media folder unknown) leaves the list as it was. True when one played. `kid`: the kid of the TV's
   * kids view: only an entry they may watch plays, as theirs; the others stay in the list.
   */
  async playNext(tvId: string, id?: number, kid?: KidsProfile): Promise<boolean> {
    const allowed = kid && allowedItems(this.db, kid.maxAge);
    try {
      for (const e of upNext(this.db, tvId).filter((r) => (id === undefined || r.id === id) && (!allowed || allowed.has(r.itemId)))) {
        try {
          await playItem(this, tvId, kid?.id ?? e.profileId, e.itemId, e.episodeId ?? undefined);
          takeFromUpNext(this.db, tvId, Date.now(), e.id);
          return true;
        } catch (err) {
          const entryFault = err instanceof PlayError ? err.status !== 400 : err instanceof KodiError && err.code === 'rpc';
          if (!entryFault) throw err;
          removeFromUpNext(this.db, tvId, e.id);
          if (id !== undefined) throw err;
          console.warn(`Up next on ${tvId}: ${(err as Error).message}, dropped`);
        }
      }
      return false;
    } finally {
      this.tvsChanged();
    }
  }

  /** The film or episode of Kodi's library playing on the TV, as its events said. */
  playingOn(tvId: string): { type: string; id: number } | undefined {
    return this.playingNow.get(tvId);
  }

  /** Up next or a sleep timer changed: every device hears it. */
  upNextChanged(): void {
    this.tvsChanged();
  }

  /** Timers due stop their TV; Up next lists left too long are cleared. */
  async checkSleep(now = Date.now()): Promise<void> {
    const { stop, lapsed } = dueSleeps(this.db, now);
    const stale = dropStale(this.db, now);
    for (const id of stop) {
      const tv = this.tvs().find((t) => t.id === id);
      if (tv) await remote(tv, 'stop').catch((err: Error) => console.warn(`Sleep timer stop on ${tv.name}: ${err.message}`));
    }
    if (stop.length || lapsed.length || stale.length) this.tvsChanged();
    // A kid's bedtime comes with the clock.
    await this.syncHoldNext(now);
    // A skin string that didn't get through is tried again (only there: a TV may hold a PIN put there for a test).
    if (this.skinStringErrors.size) await this.syncSkinStrings((id, setting) => this.skinStringErrors.has(`${id} ${setting}`));
  }

  /** What plays on the TV was paused or goes on: the pause doesn't count in its minutes. */
  private paused(tvId: string, pausing: boolean, now: number): void {
    const o = this.open.get(tvId);
    if (!o) return;
    if (pausing) o.pausedAt ??= now;
    else if (o.pausedAt !== null) {
      o.paused += now - o.pausedAt;
      o.pausedAt = null;
    }
  }

  /** What played on the TV is over: logged with its minutes, without the pauses. */
  private endPlay(tvId: string, now: number, finished: boolean): void {
    const o = this.open.get(tvId);
    if (!o) return;
    this.open.delete(tvId);
    const paused = o.paused + (o.pausedAt === null ? 0 : now - o.pausedAt);
    closePlay(this.db, o.id, (now - o.at - paused) / 60_000, finished, now);
  }

  /** A TV's events connection came up or went: one that connects again is told again what plays next. */
  private eventsChanged(tvId: string): void {
    const live = this.events.get(tvId)?.ev.live ?? false;
    if (live && !this.liveTvs.has(tvId)) this.kodiConnected(tvId);
    else if (!live) this.kodiLost(tvId);
    this.tvsChanged();
  }

  /** The TV went away (switched off, out of reach): what played there stopped without the app hearing when. */
  kodiLost(tvId: string): void {
    this.liveTvs.delete(tvId);
    const o = this.open.get(tvId);
    if (!o) return;
    this.open.delete(tvId);
    missedEnd(this.db, o.id);
  }

  /** The TV connected (again): Kodi keeps what a skin is told in memory until it quits cleanly, so it may have lost it. */
  kodiConnected(tvId: string): void {
    this.liveTvs.add(tvId);
    this.tellAgain.add(tvId);
    // Kodi may have lost the kids PIN and the list's place since (killed before it saved), or have others.
    void this.syncSkinStrings((id) => id === tvId);
    // New files found while every TV was off.
    void this.askKodiToScan([tvId]);
  }

  /**
   * The household's code to leave kids mode, in the app and as the TVs' kids PIN (Lumen's): one code. Answers
   * the connected TVs that didn't take it (tried again at the next look).
   */
  setParentsCode(code: string): Promise<string[]> {
    storeParentsCode(this.db, code);
    return this.syncSkinStrings((_, setting) => setting === LUMEN_PIN);
  }

  /**
   * Each connected TV's Lumen strings made the app's (`only`: those, by TV and string): the kids PIN is the
   * parents' code, and where the kids' list is. One round at a time; a TV that is off gets them when it connects.
   * Answers the TVs that didn't take the code, by name.
   */
  syncSkinStrings(only?: (tvId: string, setting: string) => boolean): Promise<string[]> {
    const round = this.skinStringTurn.then(() => this.tellSkinStrings(only));
    this.skinStringTurn = round.then(
      () => undefined,
      (err: Error) => console.warn(`Kids PIN and list not told: ${err.message}`),
    );
    return round.catch(() => []);
  }

  private async tellSkinStrings(only?: (tvId: string, setting: string) => boolean): Promise<string[]> {
    // A TV gone or off is told again when it connects.
    for (const k of this.skinStringErrors.keys()) if (!this.liveTvs.has(k.split(' ')[0]!)) this.skinStringErrors.delete(k);
    const code = parentsCodeForTvs(this.db);
    const { liveFile, mediaRoot } = this.settings();
    const kids = kidsProfiles(this.db).length > 0;
    const missed: string[] = [];
    for (const tv of this.tvs().filter((t) => this.liveTvs.has(t.id))) {
      const list = kids ? kodiPath(kidsFile(liveFile), mediaRoot, tv.pathPrefix) : null;
      const strings: Array<[string, string, string]> = [];
      if (code) strings.push([LUMEN_PIN, code, 'Kids PIN']);
      if (list) strings.push([KIDS_FILES, list, "Kids' list"]);
      for (const [setting, value, what] of strings) {
        if (only && !only(tv.id, setting)) continue;
        const key = `${tv.id} ${setting}`;
        try {
          await syncSkinString(tv, setting, value);
          this.skinStringErrors.delete(key);
        } catch (err) {
          if (setting === LUMEN_PIN) missed.push(tv.name);
          // A skin without it (not Lumen, or not yet) refuses: said once, tried again at the next look.
          const message = (err as Error).message;
          if (this.skinStringErrors.get(key) !== message) console.warn(`${what} on ${tv.name} not set: ${message}`);
          this.skinStringErrors.set(key, message);
        }
      }
    }
    // Apart: a stalled share must not hold up the kids PIN.
    void this.syncFavouritesPlaces(only);
    return missed;
  }

  /**
   * Where Lumen's radio favourites are (shared by every TV), told to a TV that has no place for them: the app's file,
   * next to the kids' list. A place the TV has is Lumen's (the owner's setting) and is left alone. Not told when the
   * Live TV folder isn't on a mounted share (its path would mean nothing to the TV).
   */
  syncFavouritesPlaces(only?: (tvId: string, setting: string) => boolean): Promise<void> {
    const round = this.favouritesTurn.then(async () => {
      const { liveFile, mediaRoot } = this.settings();
      const file = favouritesFile(liveFile);
      const tvs = this.tvs().filter((t) => this.liveTvs.has(t.id) && (!only || only(t.id, RADIO_FAVOURITES)));
      if (!tvs.length || !(await shareMounted(file))) return;
      // Each TV on its own: one that doesn't answer doesn't hold up the others.
      await Promise.all(tvs.map((tv) => this.tellFavouritesPlace(tv, kodiPath(file, mediaRoot, tv.pathPrefix))));
    });
    this.favouritesTurn = round.catch(() => {});
    return this.favouritesTurn;
  }

  /**
   * A star saved from the phone: a TV that had no place for the file yet is told it, then each connected TV is asked
   * to read the favourites again. A Lumen that hasn't saved the request string yet refuses it until Kodi restarts:
   * that TV takes the change when its Radio tab opens.
   */
  favouritesSaved(): Promise<void> {
    void this.syncFavouritesPlaces();
    // A value never sent before: the same one again would sync nothing.
    const value = `${Date.now()}-${++this.favouritesAsks}`;
    const round = this.favouritesTurn.then(async () => {
      await Promise.all(
        this.tvs()
          .filter((t) => this.liveTvs.has(t.id))
          .map((tv) => kodiCall(tv, 'Settings.SetSkinSettingValue', { setting: FAVOURITES_REQUEST, value }).catch(() => {})),
      );
    });
    this.favouritesTurn = round.catch(() => {});
    return this.favouritesTurn;
  }

  private async tellFavouritesPlace(tv: KodiTv, place: string | null): Promise<void> {
    if (!place) return;
    const key = `${tv.id} ${RADIO_FAVOURITES}`;
    try {
      const label = `Skin.String(${RADIO_FAVOURITES})`;
      const has = (await kodiCall<Record<string, string>>(tv, 'XBMC.GetInfoLabels', { labels: [label] }))[label];
      if (!has) await kodiCall(tv, 'Settings.SetSkinSettingValue', { setting: RADIO_FAVOURITES, value: place });
      this.skinStringErrors.delete(key);
    } catch (err) {
      // A skin without it (not Lumen, or not yet) refuses: said once, tried again at the next look.
      const message = (err as Error).message;
      if (this.skinStringErrors.get(key) !== message) console.warn(`Radio favourites on ${tv.name} not set: ${message}`);
      this.skinStringErrors.set(key, message);
    }
  }

  /**
   * Each TV's skin is told whether the app decides what plays after this, and what that is (Lumen's "Next
   * episode" card plays nothing then). One round at a time, so older news never comes last.
   */
  syncHoldNext(now = Date.now()): Promise<void> {
    this.skinTurn = this.skinTurn.then(() => this.tellSkins(now)).catch((err: Error) => console.warn(`What plays next not told: ${err.message}`));
    return this.skinTurn;
  }

  private async tellSkins(now: number): Promise<void> {
    // A TV that isn't connected (off) is told when it connects.
    for (const tv of this.tvs().filter((t) => this.liveTvs.has(t.id))) {
      try {
        // Read before asking Kodi anything: a play meanwhile asks for one more telling, after this one.
        if (this.tellAgain.delete(tv.id)) this.toldSkin.delete(tv.id);
        const { hold, first } = holdsNext(this.db, tv.id, now, await this.kidOnTv(tv, now));
        const news = `${hold}:${first?.id ?? ''}`;
        if (this.toldSkin.get(tv.id) === news) continue;
        // Not told (a skin without the settings yet, a call that didn't get through): asked again at the next look.
        await tellSkin(tv, hold, first ? nextLabel(await entryName(this.db, tv, first)) : '');
        this.toldSkin.set(tv.id, news);
        this.skinErrors.delete(tv.id);
      } catch (err) {
        const message = (err as Error).message;
        if (this.skinErrors.get(tv.id) !== message) console.warn(`What plays next on ${tv.name} not told to Kodi: ${message}`);
        this.skinErrors.set(tv.id, message);
      }
    }
  }

  /** The kids profile of the TV's kids view; none when it isn't in it (or doesn't say). */
  private async kidInView(tv: KodiTv): Promise<KidsProfile | undefined> {
    const id = await kidsViewProfile(this.db, tv);
    return id === undefined ? undefined : (kidsProfile(this.db, id) ?? undefined);
  }

  /** The kid on the TV for what plays next: its kids view's, with what they may watch; else whose play it is. */
  private async kidOnTv(tv: KodiTv, now: number): Promise<KidOnTv | undefined> {
    const inView = await this.kidInView(tv);
    const owner = this.owners.playingFor(tv.id);
    const kid = inView ?? (owner === undefined ? null : kidsProfile(this.db, owner));
    if (!kid) return undefined;
    const bedtime = isBedtime(kid.bedtime, new Date(now));
    return inView ? { bedtime, allowed: allowedItems(this.db, kid.maxAge) } : { bedtime };
  }

  /** The series (item id) of the episode Kodi started; none for a film, or an episode the app doesn't know. */
  private seriesOf(e: PlayerEvent): number | undefined {
    if (e.item?.type !== 'episode') return undefined;
    try {
      return (this.db.prepare('SELECT item_id FROM episodes WHERE kodi_id = ?').get(e.item.id) as { item_id: number } | undefined)?.item_id;
    } catch {
      return undefined;
    }
  }

  private tvsChanged(): void {
    this.refreshTvs();
    this.emitStatus();
    void this.syncHoldNext();
  }

  private refreshTvs(): void {
    const now = Date.now();
    this.status.tvs = this.tvs().map((t) => {
      const ev = this.events.get(t.id)?.ev;
      return { id: t.id, name: t.name, keyboard: ev?.live ?? false, input: ev?.input ?? null, upNext: upNextEntries(this.db, t.id), sleep: sleepOf(this.db, t.id, now) };
    });
  }

  tmdb(): Tmdb | undefined {
    const k = this.settings().tmdbKey;
    return k ? new Tmdb(k) : undefined;
  }

  imagesDir(kind: 'img' | 'thumbs' | 'posters'): string {
    return join(this.dataDir, kind);
  }

  // ---------- events ----------

  emitStatus(): void {
    this.status.kodi.transport = lanTransport();
    this.emit('status', this.status);
  }

  /**
   * What the kids may watch may have changed (a profile, a parent's call, Kodi, ratings): the Kids tag in Kodi
   * follows, after a pause, and so do the kids' files Kodi doesn't have and the age ratings the TVs show.
   */
  kidsChanged(): void {
    clearTimeout(this.kidsTimer);
    this.kidsTimer = setTimeout(() => {
      this.kidsTimer = undefined;
      void this.syncKidsTag();
      this.writeKidsFile();
      void this.syncAgeRatings();
    }, 5000);
  }

  private readonly syncKidsTag = oneAtATime(async () => {
    const cfg = this.kodiConfig();
    if (!cfg) return;
    try {
      const n = await syncKidsTag(this.db, cfg);
      if (n) console.log(`[kids] Kids tag changed on ${n} titles in Kodi`);
    } catch (e) {
      console.warn(`[kids] Kids tag not updated: ${(e as Error).message}`);
    }
  });

  /**
   * The kids' files Kodi's library doesn't have, next to the channel list, as each TV reaches them (not mounted: not
   * written). Nothing to list without a kids profile or a TV's path to the media folder: the NAS is left alone.
   */
  private writeKidsFile(): void {
    const prefixes = this.tvs().map((t) => t.pathPrefix).filter(Boolean);
    if (!prefixes.length || !kidsProfiles(this.db).length) return;
    try {
      writeChannelFile(kidsFile(this.settings().liveFile), kidsFilesText(this.db, prefixes));
    } catch (e) {
      console.warn(`[kids] Kids' files list: ${(e as Error).message}`);
    }
    // And the TVs where it is: a TV's path, or the list's place, may have changed.
    void this.syncSkinStrings((_, setting) => setting === KIDS_FILES);
  }

  private readonly syncAgeRatings = oneAtATime(async () => {
    const cfg = this.kodiConfig();
    if (!cfg) return;
    try {
      const n = await syncAgeRatings(this.db, cfg);
      if (n) console.log(`[ratings] FSK rating written on ${n} titles in Kodi`);
    } catch (e) {
      console.warn(`[ratings] FSK ratings not written: ${(e as Error).message}`);
    }
  });

  /** Tell clients the library changed (debounced while a long job streams updates). */
  libraryChanged(immediate = false): void {
    this.refreshCounts();
    if (immediate) {
      clearTimeout(this.libraryTimer);
      this.libraryTimer = undefined;
      this.emit('library');
      return;
    }
    this.libraryTimer ??= setTimeout(() => {
      this.libraryTimer = undefined;
      this.emit('library');
    }, 2500);
  }

  private refreshCounts(): void {
    const rows = this.db.prepare("SELECT match_state s, count(*) n FROM items WHERE present = 1 GROUP BY match_state").all() as Array<{ s: string; n: number }>;
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.s] = r.n;
    counts.total = rows.reduce((a, r) => a + r.n, 0);
    this.status.counts = counts;
  }

  private async task(key: 'scan' | 'sheet' | 'kodi' | 'metadata' | 'live', fn: (st: TaskStatus) => Promise<string | void>): Promise<boolean> {
    const st = this.status[key];
    if (st.running) return false;
    st.running = true;
    st.error = undefined;
    st.progress = undefined;
    this.emitStatus();
    try {
      const msg = await fn(st);
      if (msg) st.message = msg;
      st.lastAt = Date.now();
      return true;
    } catch (e) {
      st.error = (e as Error).message;
      console.warn(`[${key}] ${st.error}`);
      return false;
    } finally {
      st.running = false;
      st.progress = undefined;
      this.refreshCounts();
      this.emitStatus();
    }
  }

  // ---------- jobs ----------

  async scan(): Promise<void> {
    let added = 0;
    const ok = await this.task('scan', async (st) => {
      const root = this.settings().mediaRoot;
      this.status.nas.mounted = existsSync(root);
      if (!this.status.nas.mounted) throw new Error(`Media folder not found: ${root} (is the NAS mounted?)`);
      const known = new Set<string>([
        ...(this.db.prepare("SELECT path FROM items WHERE source = 'disk' AND (size IS NOT NULL OR is_dir = 1)").all() as Array<{ path: string }>).map((r) => r.path),
        ...(this.db.prepare('SELECT path FROM episodes WHERE size IS NOT NULL').all() as Array<{ path: string }>).map((r) => r.path),
      ]);
      const items = await scanMediaRoot(root, {
        known,
        onProgress: (m) => {
          st.message = m;
          this.emitStatus();
        },
      });
      const r = reconcile(this.db, items);
      added = r.added.length;
      if (r.added.length || r.moved) {
        applySheetHints(this.db);
        syncSheetOnlyItems(this.db);
      }
      if (r.added.length || r.moved || r.removed) this.libraryChanged(true);
      return `${items.length} items, ${r.added.length} new, ${r.removed} gone, ${r.moved} moved`;
    });
    if (!ok) return;
    if (this.settings().sheetId && !this.settings().sheetImportedAt) await this.importSheet();
    if (added) await this.onNewFiles();
    await this.metadata();
  }

  /** New files: ask Kodi to pick them up too (it scrapes them into its own library), then re-sync from it later. */
  private async onNewFiles(): Promise<void> {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = value + 1").run(KODI_SCAN_OWED);
    await this.askKodiToScan(this.tvs().map((t) => t.id));
  }

  /**
   * Asks the first of these TVs that answers to scan Kodi's library for the new files, unless one already has:
   * the TVs share one library. Kept until one does, even when the app restarts, so a TV that was off is asked
   * when it connects. One request at a time: two TVs never scan the shared library at once.
   */
  askKodiToScan(tvIds: string[]): Promise<void> {
    const turn = this.kodiScanTurn.then(async () => {
      const owed = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(KODI_SCAN_OWED) as { value: string } | undefined;
      if (!owed) return;
      for (const tv of tvIds.map((id) => this.tvs().find((t) => t.id === id)).filter((t) => t !== undefined)) {
        try {
          await kodiCall(tv, 'VideoLibrary.Scan', { showdialogs: false });
        } catch (e) {
          console.warn(`Kodi library scan request to ${tv.name} failed: ${(e as Error).message}`);
          continue;
        }
        // More found meanwhile: asked for at their own turn.
        this.db.prepare('DELETE FROM settings WHERE key = ? AND value = ?').run(KODI_SCAN_OWED, owed.value);
        clearTimeout(this.kodiResyncTimer);
        this.kodiResyncTimer = setTimeout(() => void this.metadata(), 3 * 60_000);
        return;
      }
    });
    this.kodiScanTurn = turn.catch(() => {});
    return turn;
  }

  async importSheet(): Promise<void> {
    await this.task('sheet', async () => {
      const s = this.settings();
      if (!s.sheetId) throw new Error('No Google Sheet set: paste its link in Settings.');
      const rows = await fetchSheet(s.sheetId);
      const r = importSheetRows(this.db, rows);
      saveSettings(this.db, { sheetImportedAt: Date.now() });
      this.libraryChanged(true);
      return `${r.rows} rows, ${r.linked} matched to files, ${r.sheetOnly} not on the NAS`;
    });
  }

  /** Connect to the first TV (auto-discovering one on first run) and work out how it addresses the media folder. */
  async connectKodi(): Promise<KodiConfig | undefined> {
    if (!this.tvs().length && !firstRun(this.settings())) {
      this.status.kodi.connected = false;
      this.status.kodi.error = 'No TV set up: add one in Settings › TVs.';
      return undefined;
    }
    if (!this.tvs().length) {
      const found = await discoverKodi();
      const k = found.find((f) => !f.needsAuth) ?? found[0];
      if (!k) {
        this.status.kodi.connected = false;
        this.status.kodi.error = 'No Kodi found on the network. Enable "Allow remote control via HTTP" in Kodi.';
        return undefined;
      }
      this.storeTvs(addTv([], { name: k.name, host: k.host, port: k.port }, this.settings().kodiTvLast));
    }
    const tv = this.tv()!;
    const cfg = this.kodiConfig(tv.id)!;
    await kodiCall(cfg, 'JSONRPC.Ping');
    this.status.kodi.connected = true;
    await this.findPathPrefix(tv.id);
    return cfg;
  }

  /**
   * Work out how this TV's Kodi addresses the media folder, unless known: from its video sources, else (a
   * Kodi whose library comes from a shared database has none) from its library's files. Answers it, if found.
   */
  async findPathPrefix(id: string): Promise<string | undefined> {
    const s = this.settings();
    const tv = s.kodiTvs.find((t) => t.id === id);
    if (!tv || tv.pathPrefix || !existsSync(s.mediaRoot)) return tv?.pathPrefix || undefined;
    const tops = readdirSync(s.mediaRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    const cfg = this.kodiConfig(id)!;
    const known = () =>
      (this.db.prepare('SELECT path FROM items WHERE present = 1 AND is_dir = 0 UNION ALL SELECT path FROM episodes WHERE present = 1').all() as Array<{ path: string }>).map((r) => r.path);
    const prefix = (await detectPathPrefix(cfg, tops, basename(s.mediaRoot))) ?? (await libraryPathPrefix(cfg, known()));
    // The TVs may have changed while Kodi answered.
    if (prefix && this.tvs().some((t) => t.id === id && t.host === tv.host && !t.pathPrefix)) {
      saveSettings(this.db, { kodiTvs: editTv(this.tvs(), id, { pathPrefix: prefix }) });
      // The TVs' list names the guide as they reach the NAS.
      this.rewriteLiveFile();
    }
    return prefix;
  }

  /** Asked again while it runs (the first TV changed meanwhile): it syncs once more after. */
  readonly syncKodi = oneAtATime(() => this.syncKodiOnce());

  private async syncKodiOnce(): Promise<void> {
    await this.task('kodi', async () => {
      const cfg = await this.connectKodi();
      if (!cfg) throw new Error(this.status.kodi.error ?? 'Kodi not found');
      const tv = this.tv()!;
      if (!tv.pathPrefix) throw new Error(`Could not work out how Kodi sees the media folder: set the media path of ${tv.name} in Settings`);
      const prefix = tv.pathPrefix;
      const before = kodiStates(this.db);
      const r = await syncFromKodi(this.db, cfg, prefix);
      logKodiChanges(this.db, attributeKodiChanges(this.db, before));
      this.libraryChanged(true);
      // Kodi may have re-scraped a title and lost its tag, or got new ones.
      this.kidsChanged();
      return `${r.movies} films and ${r.shows} shows in Kodi, ${r.linked} linked to files`;
    }).catch(() => {});
    if (this.status.kodi.error) this.status.kodi.connected = false;
    this.emitStatus();
  }

  private stopRequested = false;

  async metadata(): Promise<void> {
    await this.syncKodi();
    const tmdb = this.tmdb();
    if (!tmdb) {
      void this.prefetchPosters();
      return;
    }
    this.stopRequested = false;
    await this.task('metadata', async (st) => {
      st.message = 'Matching new files on TMDB';
      const m = await matchPending(this.db, tmdb, {
        shouldStop: () => this.stopRequested,
        onProgress: (done, total) => {
          st.progress = { done, total };
          this.emitStatus();
          this.libraryChanged();
        },
      });
      st.message = 'Fetching French titles, cast and trailers';
      const n = await enrichTitles(this.db, tmdb, {
        shouldStop: () => this.stopRequested,
        onProgress: (done, total) => {
          st.progress = { done, total };
          this.emitStatus();
          this.libraryChanged();
        },
      });
      this.libraryChanged(true);
      // New ratings and genres: the kids' titles may differ.
      this.kidsChanged();
      return `${m.matched} matched, ${m.unmatched} to review, ${n} titles completed`;
    });
    void this.prefetchPosters();
  }

  private prefetching = false;

  /** Warm the poster cache in the background so scrolling the grid never waits on the internet. */
  async prefetchPosters(): Promise<void> {
    if (this.prefetching) return;
    this.prefetching = true;
    try {
      const rows = this.db.prepare(`SELECT DISTINCT t.poster AS url FROM items i
        JOIN titles t ON t.media_type = i.media_type AND t.tmdb_id = i.tmdb_id
        WHERE t.poster IS NOT NULL AND i.custom_poster IS NULL`).all() as Array<{ url: string }>;
      await pool(rows, 2, async ({ url }) => {
        if (!isAllowedImage(url) || this.stopRequested) return;
        await cachedImage(this.imagesDir('img'), url, 342).catch(() => {});
      });
    } finally {
      this.prefetching = false;
    }
  }

  // ---------- live TV ----------

  /** The owner's channels into the file both TVs read; the outcome shows in Settings. */
  writeLiveFile(): 'written' | 'same' | 'not_mounted' {
    const { liveFile, mediaRoot } = this.settings();
    const app = appAddress(this.tvs().map((t) => t.host), this.port);
    const file = writeChannelFile(liveFile, channelFileText(this.db, app, guideAddress(this.tvs(), mediaRoot, liveFile)));
    this.status.live.file = file;
    this.emitStatus();
    return file;
  }

  /** Kodi's guide of the owner's channels, next to their list (not mounted: not written); why it couldn't be written. */
  private writeGuideFile(): string | undefined {
    const { liveFile, liveGuides } = this.settings();
    try {
      writeChannelFile(guideFile(liveFile), guideFileText(this.db, liveGuides, Date.now()));
    } catch (e) {
      console.warn(`Live TV guide file: ${(e as Error).message}`);
      return (e as Error).message;
    }
  }

  /**
   * The files the TVs read again: the kids' files, and the channels when the owner has some (the app's address in the
   * list, or how a TV reaches the media folder, may have changed: a TV, or this Mac, moved).
   */
  private rewriteLiveFile(): void {
    this.writeKidsFile();
    // A TV's path to the NAS may be new: its place for the radio favourites too.
    void this.syncSkinStrings((_, setting) => setting === RADIO_FAVOURITES);
    if (!pickedChannels(this.db).length) return;
    try {
      this.writeLiveFile();
    } catch (e) {
      console.warn(`Live TV channel list: ${(e as Error).message}`);
    }
    this.writeGuideFile();
  }

  /** The owner's channels, in their order, then the files on the NAS. */
  saveLivePicks(keys: string[]): 'written' | 'same' | 'not_mounted' {
    setPicks(this.db, keys);
    const file = this.writeLiveFile();
    this.writeGuideFile();
    return file;
  }

  /** One of the owner's channels made for kids, or not: then the file on the NAS (its Kids group). */
  setLiveKids(key: string, kids: boolean): 'written' | 'same' | 'not_mounted' {
    setKids(this.db, key, kids);
    return this.writeLiveFile();
  }

  /** The owner's own logo for a channel, or back to iptv-org's (null): then the file on the NAS. */
  setLiveLogo(key: string, url: string | null): 'written' | 'same' | 'not_mounted' {
    setLogo(this.db, key, url);
    return this.writeLiveFile();
  }

  /** The player the TVs open a channel with, or back to their usual one (null): then the file on the NAS. */
  setLivePlayer(key: string, player: TvPlayer | null): 'written' | 'same' | 'not_mounted' {
    setPlayer(this.db, key, player);
    return this.writeLiveFile();
  }

  /**
   * A channel's guide picked by hand, back to the one found for it (null), or none; then Kodi's guide file. A guide
   * channel no channel used until now has no programmes kept from the last refresh: the guides are read again (and
   * the file written again) after.
   */
  setLiveGuide(key: string, guide: { source: string; id: string } | 'none' | null): void {
    setGuidePick(this.db, key, guide);
    this.writeGuideFile();
    if (guide && guide !== 'none') void this.refreshLiveGuides();
  }

  /** A channel of the owner's at their own stream address (or back to iptv-org's): the file on the NAS, then whether it answers. */
  async setLiveStream(key: string, url: string | null, fetchFn: typeof fetch = fetch): Promise<{ file: 'written' | 'same' | 'not_mounted'; ok: boolean }> {
    setStream(this.db, key, url);
    const file = this.writeLiveFile();
    await checkStreams(this.db, [key], fetchFn, Date.now());
    return { file, ok: (this.db.prepare('SELECT ok FROM live_catalog WHERE key = ?').get(key) as { ok: number | null }).ok === 1 };
  }

  /** iptv-org's lists, the file on the NAS, the guides (and Kodi's), then whether the owner's channels answer. */
  readonly refreshLive = oneAtATime(() => this.refreshLiveNow());

  async refreshLiveNow(fetchFn: typeof fetch = fetch): Promise<void> {
    await this.task('live', async (st) => {
      const now = Date.now();
      const step = (m: string) => {
        st.message = m;
        this.emitStatus();
      };
      step('Reading the channel lists');
      const lists = await refreshCatalog(this.db, fetchFn, now);
      const picked = pickedChannels(this.db).map((c) => c.entry.key);
      // No channel picked yet: the list the TVs read (perhaps made by hand) stays until the owner saves theirs.
      let fileError: string | undefined;
      try {
        if (picked.length) this.writeLiveFile();
      } catch (e) {
        fileError = (e as Error).message;
      }
      step('Reading the TV guides');
      const guides = await refreshGuides(this.db, this.settings().liveGuides, fetchFn, now);
      const guideError = picked.length ? this.writeGuideFile() : undefined;
      step('Checking your channels');
      await checkStreams(this.db, picked, fetchFn, now);
      saveSettings(this.db, { liveRefreshedAt: now });
      const failed = [
        ...(fileError ? [`the file on the NAS (${fileError})`] : []),
        ...(guideError ? [`the guide file on the NAS (${guideError})`] : []),
        ...lists.filter((l) => l.error).map((l) => `the ${l.list} list (${l.error})`),
        ...guides.filter((g) => g.error).map((g) => `${g.source} (${g.error})`),
      ];
      return failed.length ? `Refreshed, except ${failed.join(', ')}` : 'Channel lists and guides refreshed';
    });
  }

  /** The guides alone: a guide channel the owner just picked by hand may not have been kept the last time. */
  readonly refreshLiveGuides = oneAtATime(async () => {
    await this.task('live', async (st) => {
      st.message = 'Reading the TV guides';
      this.emitStatus();
      const guides = await refreshGuides(this.db, this.settings().liveGuides, fetch, Date.now());
      const guideError = pickedChannels(this.db).length ? this.writeGuideFile() : undefined;
      const failed = [
        ...guides.filter((g) => g.error).map((g) => `${g.source} (${g.error})`),
        ...(guideError ? [`the guide file on the NAS (${guideError})`] : []),
      ];
      return failed.length ? `Guides read, except ${failed.join(', ')}` : 'Guides read';
    });
  });

  /** Whether every channel of the lists answers (from Settings). */
  readonly checkLiveStreams = oneAtATime(async () => {
    await this.task('live', async (st) => {
      st.message = 'Checking every channel';
      this.emitStatus();
      const keys = (this.db.prepare('SELECT key FROM live_catalog').all() as Array<{ key: string }>).map((r) => r.key);
      await checkStreams(this.db, keys, fetch, Date.now());
      return `${keys.length} channels checked`;
    });
  });

  schedule(): void {
    clearInterval(this.timer);
    const min = Math.max(1, this.settings().scanIntervalMin || 10);
    this.timer = setInterval(() => void this.scan(), min * 60_000);
    this.timer.unref();
  }

  start(): void {
    this.schedule();
    this.connectTvs();
    this.rewriteLiveFile();
    void this.scan();
    // Live TV once a day: looked at every hour, so a Mac that slept through it catches up.
    const liveDue = () => {
      if (Date.now() - this.settings().liveRefreshedAt > 24 * 3600_000) void this.refreshLive();
    };
    liveDue();
    this.liveTimer = setInterval(liveDue, 3600_000);
    this.liveTimer.unref();
    this.sleepTimer = setInterval(() => void this.checkSleep(), SLEEP_CHECK);
    this.sleepTimer.unref();
  }

  stop(): void {
    this.stopRequested = true;
    clearInterval(this.timer);
    clearInterval(this.liveTimer);
    clearInterval(this.sleepTimer);
    clearTimeout(this.kodiResyncTimer);
    for (const e of this.events.values()) e.ev.stop();
  }
}
