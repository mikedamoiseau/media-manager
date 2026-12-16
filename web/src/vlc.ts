import type { NowPlaying } from './types.ts';

const nav = globalThis.navigator as { userAgent?: string; maxTouchPoints?: number } | undefined;
const ua = nav?.userAgent ?? '';

/**
 * How a device hands a video to VLC. 'link': iPhone, iPod, or iPad (which reports itself as a Mac with a
 * touch screen), whose VLC opens links (vlcLink). 'file': a computer, whose VLC has no such link but opens
 * a playlist file (vlcPlaylistFile). null: neither (Android).
 */
export function vlcBy(userAgent: string, touchPoints: number): 'link' | 'file' | null {
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)) return 'link';
  return /Android/.test(userAgent) ? null : 'file';
}

const by = vlcBy(ua, nav?.maxTouchPoints ?? 0);
export const isIOS = by === 'link';
export const isComputer = by === 'file';

/** Where the play button plays: where this device last did (the TV at first), if it can go there. */
export function playPlace(last: 'tv' | 'vlc' | undefined, can: { tv: boolean; vlc: boolean }): 'tv' | 'vlc' {
  return can.vlc && (last === 'vlc' || !can.tv) ? 'vlc' : 'tv';
}

/** An iPad (iPadOS reports itself as a Mac with a touch screen). */
export const isTablet = /iPad/.test(ua) || (/Macintosh/.test(ua) && (nav?.maxTouchPoints ?? 0) > 1);

/**
 * The original file, served with byte ranges so the player can seek. The name is only what VLC shows;
 * the profile, whose progress VLC makes.
 */
export function mediaUrl(origin: string, kind: 'item' | 'episode', id: number, name: string, profile?: number): string {
  return new URL(`/api/media/${kind}/${id}/${encodeURIComponent(name)}${profile ? `?p=${profile}` : ''}`, origin).href;
}

/**
 * The playlist that hands a video over to VLC (see server/media.ts vlcPlaylist): where to start, the
 * tracks, and a key new each time, so VLC treats it as an address it has never seen.
 */
export function handoffUrl(
  origin: string,
  kind: 'item' | 'episode',
  id: number,
  o: { start: number; audio?: number; sub?: number | 'off'; tv?: string; profile?: number },
  key: string,
  name: string,
): string {
  const parts = [`t${Math.max(0, Math.floor(o.start))}`];
  if (o.audio !== undefined) parts.push(`a${o.audio}`);
  if (o.sub !== undefined) parts.push(o.sub === 'off' ? 'soff' : `s${o.sub}`);
  if (o.tv) parts.push(`v${o.tv}`);
  if (o.profile) parts.push(`p${o.profile}`);
  parts.push(`k${key}`);
  return new URL(`/api/handoff/${kind}/${id}/${parts.join('-')}/${encodeURIComponent(name)}.m3u`, origin).href;
}

/**
 * Hand a video to VLC for iOS (x-callback-url "stream": plays without asking to download).
 * `back` is the page VLC reopens when you tap Done.
 */
export function vlcLink(url: string, back: string | null): string {
  return `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(url)}${back ? `&x-success=${encodeURIComponent(back)}` : ''}`;
}

// As the scanner's (server/parse.ts): what else follows a dot is the title's ("Love.com").
const VIDEO_EXT = /\.(mkv|mp4|avi|mov|m4v|wmv|mpe?g|ts|m2ts|divx|flv|webm|iso|vob|ogm|rmvb)$/i;

/**
 * A playlist file of one video, made in the page: what a computer downloads and opens in VLC.
 * `name` is the one in the media URL; the file goes without its video extension. `start`: seconds in.
 */
export function vlcPlaylistFile(url: string, name: string, start = 0): { href: string; download: string } {
  const title = name.replace(VIDEO_EXT, '').replace(/[\r\n]+/g, ' ');
  const at = start > 0 ? `#EXTVLCOPT:start-time=${start}\n` : '';
  return { href: `data:audio/x-mpegurl;charset=utf-8,${encodeURIComponent(`#EXTM3U\n#EXTINF:-1,${title}\n${at}${url}\n`)}`, download: `${title}.m3u` };
}

/** What VLC shows for an episode: "Show S01E05.mkv", or the file name when it has no number. */
export function episodeName(show: string, e: { name: string; season: number | null; episode: number | null }): string {
  const ext = /\.[^./]+$/.exec(e.name)?.[0] ?? '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const num = e.season != null && e.episode != null ? ` S${pad(e.season)}E${pad(e.episode)}` : e.episode != null ? ` E${pad(e.episode)}` : '';
  return num ? `${show}${num}${ext}` : e.name;
}

// Back a little when taking over on the phone, to pick up the thread.
const HANDOFF_REWIND = 5;

/**
 * Where VLC resumes, in seconds: `fraction` of the way in (see Version.at), near enough with a runtime in
 * minutes. 0, the start, when there is nothing to resume or the runtime is unknown.
 */
export function resumeAt(fraction: number | null | undefined, runtime: number | null): number {
  return fraction && fraction > 0.02 && runtime ? Math.max(0, Math.round(fraction * runtime * 60) - HANDOFF_REWIND) : 0;
}

/** As vlcLink, from `start` seconds in: VLC's links take no time, the handoff playlist does. It stops no TV. */
export function resumeLink(origin: string, kind: 'item' | 'episode', id: number, name: string, start: number, back: string | null, key: string, profile?: number): string {
  return vlcLink(handoffUrl(origin, kind, id, { start, tv: 'none', profile }, key, name), back);
}

/**
 * VLC on the phone taking over from the TV: a few seconds before where the TV is, with its audio and
 * subtitle tracks, named like the episode or the film. The TV stops once VLC loads the playlist, so
 * nothing stops when VLC doesn't open. `key`: new for each link; `tv`: the TV to stop; `profile`: whose
 * progress VLC makes. Null when Kodi plays no file of the library.
 */
export function handoffLink(origin: string, np: NowPlaying, back: string | null, key: string, tv?: string, profile?: number): string | null {
  const m = np.media;
  if (!m) return null;
  const name =
    m.kind === 'episode' && np.showTitle
      ? episodeName(np.showTitle, { name: `${np.showTitle} - ${np.title ?? 'Episode'}${m.ext}`, season: np.season ?? null, episode: np.episode ?? null })
      : `${np.title ?? 'Video'}${m.ext}`;
  const sub: number | 'off' | undefined = np.subtitlesOn === false ? 'off' : np.subtitlesOn && np.subtitle ? np.subtitle.index : undefined;
  const o = { start: (np.time ?? 0) - HANDOFF_REWIND, audio: np.audio?.index, sub, tv, profile };
  return vlcLink(handoffUrl(origin, m.kind, m.id, o, key, name), back);
}

/**
 * Where VLC's Done button returns: this page in Safari. Not from the home-screen app, where the
 * link would open Safari instead of the app.
 */
export function vlcBack(): string | null {
  const g = globalThis as { matchMedia?: (q: string) => { matches: boolean }; location?: { href: string } };
  const standalone = g.matchMedia?.('(display-mode: standalone)').matches || (nav as { standalone?: boolean } | undefined)?.standalone === true;
  return standalone ? null : (g.location?.href ?? null);
}

export const VLC_APP_STORE = 'https://apps.apple.com/app/id650377962';
export const VLC_DOWNLOAD = 'https://www.videolan.org/vlc/';
