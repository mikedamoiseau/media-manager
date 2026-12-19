import type { Context, Hono } from 'hono';
import type { KodiConfig } from './kodi.ts';
import { radioStations, startStation, radioNow } from './radio.ts';
import { favouritesFile, readFavourites, setFavourite } from './radioFavourites.ts';

/** Why a station didn't start, as the owner reads it. */
const REFUSED = {
  kids_view: { status: 409, error: 'This TV is showing its kids view: no radio there' },
  kids_unknown: { status: 503, error: "Couldn't check whether this TV is in its kids view" },
  not_loaded: { status: 409, error: "This TV doesn't have that station" },
  no_radio: { status: 409, error: 'This TV has no radio' },
} as const;

/** Radio on the TV this phone controls: its stations, playing one, and what plays. Closed to kids profiles (not in KIDS_ROUTES). */
export function radioRoutes(api: Hono, tvOf: (c: Context) => { cfg: KodiConfig }, liveFile: () => string, saved: () => void): void {
  api.get('/radio', async (c) => {
    const r = await radioStations(tvOf(c).cfg);
    if (r === 'kids_unknown') return c.json({ error: REFUSED.kids_unknown.error, code: r }, 503);
    if (r === 'no_radio') return c.json({ noRadio: true, kidsView: false, groups: [] });
    // Lumen's favourites, shared by every TV (null: the share isn't there, or a file that isn't Lumen's: no stars).
    const favourites = r.kidsView ? [] : await readFavourites(favouritesFile(liveFile()));
    return c.json({ ...r, favourites: typeof favourites === 'string' ? null : favourites });
  });

  api.put('/radio/favourites', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const b = (typeof body === 'object' && body !== null ? body : {}) as { name?: unknown; on?: unknown };
    if (typeof b.name !== 'string' || !b.name || typeof b.on !== 'boolean') return c.json({ error: 'A station name and on (true or false) are expected' }, 400);
    const r = await setFavourite(favouritesFile(liveFile()), b.name, b.on);
    if (r === 'not_mounted') return c.json({ error: "The NAS folder for the TVs' files isn't there: favourites not saved", code: r }, 409);
    if (r === 'unreadable') return c.json({ error: "The TVs' favourites file isn't one the app can read: left as it is", code: r }, 409);
    // The TVs read the favourites again (and one that had no place for the file yet is told it).
    saved();
    return c.json({ favourites: r });
  });

  api.post('/radio/play', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const b = (typeof body === 'object' && body !== null ? body : {}) as { name?: unknown; number?: unknown; group?: unknown };
    if (typeof b.name !== 'string' || !Number.isInteger(b.number) || typeof b.group !== 'string') return c.json({ error: 'A station (name, number) and a group are expected' }, 400);
    const r = await startStation(tvOf(c).cfg, { name: b.name, number: b.number as number, group: b.group });
    if (r === 'started' || r === 'starting') return c.json({ ok: true, starting: r === 'starting' });
    const why = REFUSED[r];
    return c.json({ error: why.error, code: r }, why.status);
  });

  api.get('/radio/now', async (c) => c.json(await radioNow(tvOf(c).cfg)));
}
