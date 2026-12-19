import { type KodiConfig, KodiError, kodiCall } from './kodi.ts';
import { findChannel, kidsViewOn } from './liveKodi.ts';

// Radio comes from Lumen (the TV skin, 0.13.0 on): a second IPTV Simple instance reading Lumen's own playlist,
// with groups Lumen names (All channels, France, Belgium, Belgium (French), Belgium (Flemish)). Everything is
// read from the TV at each visit; the app stores nothing and never writes that playlist.

type Station = { channelid: number; channel: string; channelnumber: number; icon?: string; uniqueid: number; clientid: number };
type Group = { channelgroupid: number; label: string };
type Client = { clientid: number; instanceid: number; addonid: string };

/**
 * The TV's radio groups, and which is Kodi's group of all radio channels (by Kodi's own id for it: its label
 * follows the box's language). That group's path names no client (-1), as live TV's all-channels group.
 */
async function radioGroups(cfg: KodiConfig, call: typeof kodiCall): Promise<{ groups: Group[]; all: number } | undefined> {
  try {
    const groups = (await call<{ channelgroups?: Group[] }>(cfg, 'PVR.GetChannelGroups', { channeltype: 'radio' })).channelgroups ?? [];
    if (!groups.length) return undefined;
    const all = (await call<{ channelgroupdetails: { channelgroupid: number } }>(cfg, 'PVR.GetChannelGroupDetails', { channelgroupid: 'allradio' })).channelgroupdetails.channelgroupid;
    return { groups, all };
  } catch (e) {
    // Kodi answers but won't list radio: no live TV or radio set up there.
    if (e instanceof KodiError && e.code === 'rpc') return undefined;
    throw e;
  }
}

async function stationsOf(cfg: KodiConfig, g: Group, call: typeof kodiCall): Promise<Station[]> {
  const properties = ['channel', 'channelnumber', 'icon', 'uniqueid', 'clientid'];
  return (await call<{ channelgroupdetails: { channels?: Station[] } }>(cfg, 'PVR.GetChannelGroupDetails', { channelgroupid: g.channelgroupid, channels: { properties } }))
    .channelgroupdetails.channels ?? [];
}

export type RadioList = {
  /** the TV shows its kids view: Lumen has no radio there */
  kidsView: boolean;
  /** `all`: Kodi's group of every station. Each group's own stations: a TV may number each group its own way. */
  groups: Array<{ label: string; all: boolean; stations: Array<{ number: number; name: string; logo: string | null }> }>;
};

/** The TV's radio groups, as Lumen names them, with their stations; 'no_radio' when it has none, 'kids_unknown' when its kids view can't be read. */
export async function radioStations(cfg: KodiConfig, call: typeof kodiCall = kodiCall): Promise<RadioList | 'no_radio' | 'kids_unknown'> {
  const kidsView = await kidsViewOn(cfg, call);
  // Not known: no list of stations that won't play.
  if (kidsView === undefined) return 'kids_unknown';
  if (kidsView) return { kidsView: true, groups: [] };
  const r = await radioGroups(cfg, call);
  if (!r) return 'no_radio';
  const each = await Promise.all(r.groups.map(async (g) => ({ label: g.label, all: g.channelgroupid === r.all, stations: await stationsOf(cfg, g, call) })));
  // Groups and no station: the TV hasn't loaded Lumen's list.
  if (!each.some((g) => g.stations.length)) return 'no_radio';
  return {
    kidsView: false,
    groups: each.map((g) => ({ label: g.label, all: g.all, stations: g.stations.map((s) => ({ number: s.channelnumber, name: s.channel, logo: s.icon || null })) })),
  };
}

/**
 * Plays a station on the TV in a group, by its path there, so the TV's own keys stay in that group:
 * `pvr://channels/radio/<group>@<group's client id, -1 for all channels>/<instance id>@<add-on id>_<unique id>.pvr`,
 * as for live TV's groups. When Kodi refuses that path, by its channel id (it plays, but the keys go along
 * whichever group Kodi had open). Never in the kids view, nor when it can't be read.
 */
export async function startStation(
  cfg: KodiConfig,
  want: { name: string; number: number; group: string },
  call: typeof kodiCall = kodiCall,
): Promise<'started' | 'starting' | 'kids_view' | 'kids_unknown' | 'not_loaded' | 'no_radio'> {
  const kidsView = await kidsViewOn(cfg, call);
  if (kidsView === undefined) return 'kids_unknown';
  if (kidsView) return 'kids_view';
  const r = await radioGroups(cfg, call);
  if (!r) return 'no_radio';
  const g = r.groups.find((x) => x.label === want.group);
  const ch = g && findChannel(await stationsOf(cfg, g, call), want);
  const clients = ch ? ((await call<{ clients?: Client[] }>(cfg, 'PVR.GetClients')).clients ?? []) : [];
  const client = ch && clients.find((c) => c.clientid === ch.clientid);
  if (!g || !ch) return 'not_loaded';
  // Kodi opening the station that already plays only shows it again, in the group it plays in: stopped first.
  const audio = (await call<Array<{ playerid: number; type: string }>>(cfg, 'Player.GetActivePlayers')).find((p) => p.type === 'audio');
  if (audio && (await call<{ item: { id?: number } }>(cfg, 'Player.GetItem', { playerid: audio.playerid })).item.id === ch.channelid) {
    await call(cfg, 'Player.Stop', { playerid: audio.playerid });
  }
  // Kodi answers Player.Open once the stream has opened, which took over 10 s on the Pi (2026-12-19): the TV
  // answered all the above, so no answer by then is a station still opening, not a TV gone.
  const open = (item: object) =>
    call(cfg, 'Player.Open', { item }, OPEN_WAIT).then(
      () => 'started' as const,
      (e) => {
        if (e instanceof KodiError && e.timedOut) return 'starting' as const;
        throw e;
      },
    );
  if (client) {
    const file = `pvr://channels/radio/${encodeURIComponent(g.label)}@${g.channelgroupid === r.all ? -1 : ch.clientid}/${client.instanceid}@${client.addonid}_${ch.uniqueid}.pvr`;
    try {
      return await open({ file });
    } catch (e) {
      if (!(e instanceof KodiError && e.code === 'rpc')) throw e;
    }
  }
  return open({ channelid: ch.channelid });
}

/** How long a station's start is waited for before it counts as still opening. */
const OPEN_WAIT = 10_000;

const NOW = 'Window(home).Property(lumen.radio.now)';
const FOR = 'Window(home).Property(lumen.radio.for)';
const CHANNEL = 'MusicPlayer.ChannelName';

/**
 * What radio plays on the TV: the station, and the song or programme Lumen read for it (refreshed about every
 * 20 s; `[CR]` is a line break). Lumen's text only when it belongs to the station playing.
 */
export async function radioNow(cfg: KodiConfig, call: typeof kodiCall = kodiCall): Promise<{ playing: boolean; station: string | null; now: string | null }> {
  const on = await call<Record<string, boolean>>(cfg, 'XBMC.GetInfoBooleans', { booleans: ['PVR.IsPlayingRadio'] });
  if (!on['PVR.IsPlayingRadio']) return { playing: false, station: null, now: null };
  const l = await call<Record<string, string>>(cfg, 'XBMC.GetInfoLabels', { labels: [NOW, FOR, CHANNEL] });
  const station = l[CHANNEL] || null;
  const now = station && l[FOR] === station && l[NOW]?.trim() ? l[NOW].replace(/\[CR\]/g, '\n').trim() : null;
  return { playing: true, station, now };
}
