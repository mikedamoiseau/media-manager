import { access, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Lumen's radio favourites (0.14.0), shared by every TV: `{"stations": [names]}`, exact radio channel names, in a
 * file next to the Live TV list. Each TV mirrors it into its own Kodi Favourites when Kodi starts and when its Radio
 * or Favourites tab opens; a TV doesn't notice a change while idle. Lumen's skin string holds the file's Kodi path.
 * Read and written without blocking: the share may stall.
 */
export const RADIO_FAVOURITES = 'lumenradiofavourites';
/** Set to a value the TV hasn't seen, it reads the favourites again within a second (Lumen's timer), in any window. */
export const FAVOURITES_REQUEST = 'lumenradiofavsrequest';

export const favouritesFile = (liveFile: string): string => join(dirname(liveFile), 'radio-favourites.json');

/** A share that doesn't answer within this counts as not there: the Radio tab isn't held up by a stalled NAS. */
const SHARE_WAIT_MS = 3000;

const exists = (path: string): Promise<boolean> =>
  Promise.race([
    access(path).then(() => true, () => false),
    new Promise<boolean>((r) => setTimeout(r, SHARE_WAIT_MS, false).unref()),
  ]);

/**
 * The share is mounted: the Live TV folder itself is there (an empty mount point, or the Mac's own disk in the
 * share's place, has none). The app never makes it.
 */
export const shareMounted = (file: string): Promise<boolean> => exists(dirname(file));

type Read = { data: Record<string, unknown>; stations: string[] } | 'unreadable' | 'not_mounted';

async function read(file: string): Promise<Read> {
  if (!(await shareMounted(file))) return 'not_mounted';
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    // None yet: Lumen makes it at the first star.
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { data: {}, stations: [] };
    return 'unreadable';
  }
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return 'unreadable';
    const stations = (data as { stations?: unknown }).stations;
    if (!Array.isArray(stations) || !stations.every((s) => typeof s === 'string')) return 'unreadable';
    return { data: data as Record<string, unknown>, stations };
  } catch {
    return 'unreadable';
  }
}

/** The favourite stations' names; none before the first star; 'unreadable' for a file that isn't Lumen's. */
export async function readFavourites(file: string): Promise<string[] | 'unreadable' | 'not_mounted'> {
  const r = await read(file);
  return typeof r === 'string' ? r : r.stations;
}

// One change at a time: each reads what the one before wrote.
let turn: Promise<unknown> = Promise.resolve();

/**
 * One station starred or not, the rest of the file as it was (names the TV doesn't have, other keys), written whole
 * (a temporary file renamed) so a TV never reads half of it. Never over a file that isn't Lumen's, nor where the share
 * isn't mounted. Answers the favourites after.
 */
export function setFavourite(file: string, name: string, on: boolean): Promise<string[] | 'unreadable' | 'not_mounted'> {
  const change = turn.then(async () => {
    const r = await read(file);
    if (typeof r === 'string') return r;
    const stations = on ? (r.stations.includes(name) ? r.stations : [...r.stations, name]) : r.stations.filter((s) => s !== name);
    const dir = dirname(file);
    // Kodi doesn't scan a folder holding .nomedia: the file is never taken for a title.
    if (!(await exists(join(dir, '.nomedia')))) await writeFile(join(dir, '.nomedia'), '');
    const tmp = `${file}.tmp`;
    await writeFile(tmp, `${JSON.stringify({ ...r.data, stations }, null, 2)}\n`);
    await rename(tmp, file);
    return stations;
  });
  turn = change.catch(() => {});
  return change;
}
