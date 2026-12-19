import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { openDb, saveSettings } from '../server/db.ts';
import { Service } from '../server/service.ts';
import { createApi } from '../server/api.ts';
import { addProfile, PROFILE_COLORS } from '../server/profiles.ts';
import { setParentsCode } from '../server/kids.ts';
import { radioStations, startStation, radioNow } from '../server/radio.ts';
import type { KodiConfig } from '../server/kodi.ts';
import { standInKodi } from './standInKodi.ts';

const station = (channelid: number, channel: string, channelnumber: number, icon = '') => ({ channelid, channel, channelnumber, icon, uniqueid: channelid * 10, clientid: 2 });
const INTER = station(626, 'Radio Une', 1, 'https://logos.example/une.png');
const INFO = station(623, 'Info', 2);
const KLARA = station(618, 'Klassiek', 40, 'https://logos.example/k.png');
const une = { number: 1, name: 'Radio Une', logo: 'https://logos.example/une.png' };
const info = { number: 2, name: 'Info', logo: null };
const klassiek = { number: 40, name: 'Klassiek', logo: 'https://logos.example/k.png' };
const GROUPS: Record<string, { label: string; channels: ReturnType<typeof station>[] }> = {
  9: { label: 'Toutes les chaînes', channels: [INTER, INFO, KLARA] },
  19: { label: 'France', channels: [INTER, INFO] },
  22: { label: 'Belgium (Flemish)', channels: [KLARA] },
};

/** The stand-in Kodi with Lumen's radio: three groups, two instances of IPTV Simple (TV, then Radio). */
async function tv() {
  const kodi = await standInKodi();
  kodi.server.unref();
  kodi.answers['PVR.GetChannelGroups'] = (p: { channeltype: string }) => ({
    channelgroups: p.channeltype === 'radio' ? Object.entries(GROUPS).map(([id, g]) => ({ channelgroupid: Number(id), channeltype: 'radio', label: g.label })) : [],
  });
  // Kodi's own id for all radio channels; its label follows the box's language.
  kodi.answers['PVR.GetChannelGroupDetails'] = (p: { channelgroupid: number | 'allradio' }) => {
    const id = p.channelgroupid === 'allradio' ? 9 : p.channelgroupid;
    return { channelgroupdetails: { channelgroupid: id, ...GROUPS[id] } };
  };
  kodi.answers['PVR.GetClients'] = { clients: [{ addonid: 'pvr.iptvsimple', clientid: 1, instanceid: 1 }, { addonid: 'pvr.iptvsimple', clientid: 2, instanceid: 2 }] };
  kodi.answers['XBMC.GetInfoBooleans'] = { 'Skin.HasSetting(CinemathequeKids)': false };
  const cfg: KodiConfig = { host: '127.0.0.1', port: kodi.port, user: '', pass: '' } as KodiConfig;
  return { kodi, cfg, [Symbol.dispose]: () => kodi.server.close() };
}

test("the TV's radio: its groups as Lumen names them (Kodi's all-channels group in the box's language), and the stations with their number and logo", async () => {
  using t = await tv();
  assert.deepEqual(await radioStations(t.cfg), {
    kidsView: false,
    groups: [
      { label: 'Toutes les chaînes', all: true, stations: [une, info, klassiek] },
      { label: 'France', all: false, stations: [une, info] },
      { label: 'Belgium (Flemish)', all: false, stations: [klassiek] },
    ],
  });
});

test("each group's own stations, even when a TV numbers its groups each from 1", async () => {
  using t = await tv();
  const saved = GROUPS[22]!.channels;
  GROUPS[22]!.channels = [{ ...KLARA, channelnumber: 1 }];
  try {
    const r = await radioStations(t.cfg);
    assert.ok(typeof r === 'object');
    assert.deepEqual(r.groups[2]!.stations, [{ number: 1, name: 'Klassiek', logo: 'https://logos.example/k.png' }]);
    assert.deepEqual(r.groups[1]!.stations[0]!.name, 'Radio Une');
  } finally {
    GROUPS[22]!.channels = saved;
  }
});

test('a TV without radio, or in its kids view, lists no station', async () => {
  using t = await tv();
  t.kodi.answers['XBMC.GetInfoBooleans'] = { 'Skin.HasSetting(CinemathequeKids)': true };
  assert.deepEqual(await radioStations(t.cfg), { kidsView: true, groups: [] });
  t.kodi.answers['XBMC.GetInfoBooleans'] = { 'Skin.HasSetting(CinemathequeKids)': false };
  t.kodi.answers['PVR.GetChannelGroups'] = { channelgroups: [] };
  assert.equal(await radioStations(t.cfg), 'no_radio');
  t.kodi.answers['PVR.GetChannelGroups'] = { channelgroups: [{ channelgroupid: 7, label: 'All channels' }] };
  t.kodi.answers['PVR.GetChannelGroupDetails'] = { channelgroupdetails: { channelgroupid: 7, channels: [] } };
  assert.equal(await radioStations(t.cfg), 'no_radio', 'a group, and no station loaded yet');
  t.kodi.invalid.add('PVR.GetChannelGroups');
  assert.equal(await radioStations(t.cfg), 'no_radio', 'no live TV or radio set up there');
});

test("a station plays in the group picked, so the TV's keys stay in it", async () => {
  using t = await tv();
  assert.equal(await startStation(t.cfg, { name: 'Klassiek', number: 40, group: 'Belgium (Flemish)' }), 'started');
  assert.equal(await startStation(t.cfg, { name: 'Info', number: 2, group: 'Toutes les chaînes' }), 'started');
  assert.deepEqual(t.kodi.opened(), [
    { file: 'pvr://channels/radio/Belgium%20(Flemish)@2/2@pvr.iptvsimple_6180.pvr' },
    { file: `pvr://channels/radio/${encodeURIComponent('Toutes les chaînes')}@-1/2@pvr.iptvsimple_6230.pvr` },
  ]);
});

test('Kodi refusing the path: the station plays by its id', async () => {
  using t = await tv();
  t.kodi.refused.push({ file: 'pvr://channels/radio/France@2/2@pvr.iptvsimple_6260.pvr' });
  assert.equal(await startStation(t.cfg, { name: 'Radio Une', number: 1, group: 'France' }), 'started');
  assert.deepEqual(t.kodi.opened().at(-1), { channelid: 626 });
});

test('no station in a kids view, nor one the TV lacks', async () => {
  using t = await tv();
  assert.equal(await startStation(t.cfg, { name: 'Klassiek', number: 40, group: 'France' }), 'not_loaded');
  assert.equal(await startStation(t.cfg, { name: 'Klassiek', number: 40, group: 'Nowhere' }), 'not_loaded');
  t.kodi.answers['XBMC.GetInfoBooleans'] = { 'Skin.HasSetting(CinemathequeKids)': true };
  assert.equal(await startStation(t.cfg, { name: 'Radio Une', number: 1, group: 'France' }), 'kids_view');
  t.kodi.invalid.add('XBMC.GetInfoBooleans');
  assert.equal(await startStation(t.cfg, { name: 'Radio Une', number: 1, group: 'France' }), 'kids_unknown');
  assert.deepEqual(t.kodi.opened(), []);
});

test("what plays: the station, and Lumen's song or programme when it is that station's", async () => {
  using t = await tv();
  const set = (playing: boolean, channel: string, now: string, forName: string) => {
    t.kodi.answers['XBMC.GetInfoBooleans'] = { 'PVR.IsPlayingRadio': playing };
    t.kodi.answers['XBMC.GetInfoLabels'] = { 'MusicPlayer.ChannelName': channel, 'Window(home).Property(lumen.radio.now)': now, 'Window(home).Property(lumen.radio.for)': forName };
  };
  set(true, 'Klassiek', 'Bolero – Ravel[CR]Live', 'Klassiek');
  assert.deepEqual(await radioNow(t.cfg), { playing: true, station: 'Klassiek', now: 'Bolero – Ravel\nLive' });
  set(true, 'Info', 'Bolero – Ravel', 'Klassiek');
  assert.deepEqual(await radioNow(t.cfg), { playing: true, station: 'Info', now: null }, 'the text of the station before');
  set(true, 'Info', '', 'Info');
  assert.deepEqual(await radioNow(t.cfg), { playing: true, station: 'Info', now: null });
  set(false, '', '', '');
  assert.deepEqual(await radioNow(t.cfg), { playing: false, station: null, now: null });
});

test('the radio routes: the TV this phone controls, grown-ups only', async () => {
  using t = await tv();
  const db = openDb(':memory:');
  const tmp = mkdtempSync(join(tmpdir(), 'radio-'));
  saveSettings(db, { liveFile: join(tmp, 'live', 'channels.m3u'), kodiTvs: [{ id: 'tv1', name: 'TV', host: '127.0.0.1', port: t.kodi.port, user: '', pass: '', pathPrefix: '' }] });
  const app = new Hono().route('/api', createApi(new Service(db, join(tmp, 'data'))));
  setParentsCode(db, '4821');
  const kid = addProfile(db, { name: 'Kid', color: PROFILE_COLORS[2], kids: true }).id;
  const as = (profile: number, body?: unknown) => ({ headers: { 'x-profile': String(profile), 'x-kodi-tv': 'tv1', 'content-type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
  const list = (await (await app.request('/api/radio', as(1))).json()) as { groups: Array<{ stations: unknown[] }> };
  assert.equal(list.groups[0]!.stations.length, 3);
  assert.equal((await app.request('/api/radio/play', as(1, { name: 'Info', number: 2, group: 'France' }))).status, 200);
  assert.deepEqual(t.kodi.opened(), [{ file: 'pvr://channels/radio/France@2/2@pvr.iptvsimple_6230.pvr' }]);
  const missing = await app.request('/api/radio/play', as(1, { name: 'Gone', number: 9, group: 'France' }));
  assert.equal(missing.status, 409);
  assert.equal((await app.request('/api/radio/play', as(1, { name: 'Info' }))).status, 400);
  assert.equal((await app.request('/api/radio/play', { ...as(1), method: 'POST', body: 'null' })).status, 400);
  for (const [url, init] of [['/api/radio', as(kid)], ['/api/radio/now', as(kid)], ['/api/radio/play', as(kid, { name: 'Info', number: 2, group: 'France' })]] as const) {
    assert.equal((await app.request(url, init)).status, 403, url);
  }
  assert.equal(t.kodi.opened().length, 1);
});

test('radio favourites over the API: with the stations, starred from the phone, closed to kids', async () => {
  using t = await tv();
  const db = openDb(':memory:');
  const tmp = mkdtempSync(join(tmpdir(), 'radio-'));
  saveSettings(db, { liveFile: join(tmp, 'live', 'channels.m3u'), kodiTvs: [{ id: 'tv1', name: 'TV', host: '127.0.0.1', port: t.kodi.port, user: '', pass: '', pathPrefix: '' }] });
  const app = new Hono().route('/api', createApi(new Service(db, join(tmp, 'data'))));
  setParentsCode(db, '4821');
  const kid = addProfile(db, { name: 'Kid', color: PROFILE_COLORS[2], kids: true }).id;
  const as = (profile: number, body?: unknown) => ({ headers: { 'x-profile': String(profile), 'x-kodi-tv': 'tv1', 'content-type': 'application/json' }, ...(body ? { method: 'PUT', body: JSON.stringify(body) } : {}) });
  const favs = async () => ((await (await app.request('/api/radio', as(1))).json()) as { favourites: string[] | null }).favourites;
  // The Live TV folder not there: no stars, rather than stars that can't be saved.
  assert.equal(await favs(), null);
  assert.equal((await app.request('/api/radio/favourites', as(1, { name: 'Info', on: true }))).status, 409);
  mkdirSync(join(tmp, 'live'));
  assert.deepEqual(await favs(), []);
  const r = await app.request('/api/radio/favourites', as(1, { name: 'Info', on: true }));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { favourites: ['Info'] });
  assert.deepEqual(await favs(), ['Info']);
  assert.equal((await app.request('/api/radio/favourites', as(1, { name: 'Info' }))).status, 400);
  assert.equal((await app.request('/api/radio/favourites', { ...as(1), method: 'PUT', body: 'null' })).status, 400);
  assert.equal((await app.request('/api/radio/favourites', as(kid, { name: 'Info', on: false }))).status, 403);
  assert.deepEqual(await favs(), ['Info']);
});

test('a station already playing, picked in another group: started again there, or the keys stay in the old group', async () => {
  using t = await tv();
  t.kodi.players.push({ playerid: 0, type: 'audio' });
  t.kodi.answers['Player.GetItem'] = { item: { type: 'channel', channeltype: 'radio', id: 626, label: 'Radio Une' } };
  assert.equal(await startStation(t.cfg, { name: 'Radio Une', number: 1, group: 'France' }), 'started');
  const after = t.kodi.calls.slice(t.kodi.calls.findIndex((c) => c.method === 'Player.Stop'));
  assert.deepEqual(after.map((c) => c.method).filter((m) => m.startsWith('Player.') && m !== 'Player.GetItem'), ['Player.Stop', 'Player.Open']);
  t.kodi.calls.length = 0;
  t.kodi.answers['Player.GetItem'] = { item: { type: 'channel', channeltype: 'radio', id: 623, label: 'Info' } };
  await startStation(t.cfg, { name: 'Radio Une', number: 1, group: 'France' });
  assert.ok(!t.kodi.calls.some((c) => c.method === 'Player.Stop'), 'another station: Kodi changes over by itself');
});

test("a TV whose kids view can't be read lists nothing", async () => {
  using t = await tv();
  t.kodi.invalid.add('XBMC.GetInfoBooleans');
  assert.equal(await radioStations(t.cfg), 'kids_unknown');
});

test('a station slow to open: starting, not "the TV is unreachable" (Kodi answers once the stream opened)', async () => {
  using t = await tv();
  const { kodiCall, KodiError } = await import('../server/kodi.ts');
  const failing = (e: Error): typeof kodiCall => async (cfg, method, params, ms) => {
    if (method === 'Player.Open') throw e;
    return kodiCall(cfg, method, params, ms);
  };
  const want = { name: 'Info', number: 2, group: 'France' };
  assert.equal(await startStation(t.cfg, want, failing(new KodiError('unreachable', 'timed out', true))), 'starting');
  await assert.rejects(startStation(t.cfg, want, failing(new KodiError('unreachable', 'refused'))), /refused/, 'any other failure is one');
});

test('a Kodi call that times out says so; a TV that drops the call does not', async () => {
  using t = await tv();
  const { kodiCall } = await import('../server/kodi.ts');
  t.kodi.hold.until = new Promise(() => {});
  await assert.rejects(kodiCall(t.cfg, 'JSONRPC.Ping', undefined, 300), (e: { code: string; timedOut?: boolean }) => e.code === 'unreachable' && e.timedOut === true);
  t.kodi.hold.until = undefined;
  t.kodi.down.now = true;
  await assert.rejects(kodiCall(t.cfg, 'JSONRPC.Ping', undefined, 300), (e: { code: string; timedOut?: boolean }) => e.code === 'unreachable' && !e.timedOut);
});
