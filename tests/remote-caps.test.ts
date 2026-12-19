import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nowPlaying } from '../server/kodi.ts';
import { standInKodi } from './standInKodi.ts';

const T0 = { hours: 0, minutes: 0, seconds: 0 };

test('what plays says what Kodi allows: a radio station pauses but never seeks, has no subtitles and one audio track', async () => {
  const k = await standInKodi();
  try {
    const cfg = { host: '127.0.0.1', port: k.port };
    k.players.push({ playerid: 0, type: 'audio' });
    k.answers['Application.GetProperties'] = { volume: 50, muted: false };
    k.answers['Player.GetItem'] = { item: { type: 'channel', channeltype: 'radio', id: 638, label: 'Radio Une', channel: 'Radio Une' } };
    // As the Pi answered with a station playing (2026-12-19).
    k.answers['Player.GetProperties'] = {
      time: T0, totaltime: T0, speed: 1, subtitleenabled: false, canseek: false, canchangespeed: false, live: true,
      subtitles: [], audiostreams: [{ index: 0, language: '', name: '', codec: 'mp3', channels: 2 }],
    };
    // Kodi says no channel changes speed; a station pauses all the same (Lumen's test on the Pi, 2026-12-19).
    k.answers['XBMC.GetInfoBooleans'] = { 'Player.PauseEnabled': true };
    const np = await nowPlaying(cfg);
    assert.deepEqual([np.canSeek, np.canPause, np.subtitleCount, np.audioCount], [false, true, 0, 1]);
    assert.deepEqual(k.calls.find((c) => c.method === 'XBMC.GetInfoBooleans')!.params, { booleans: ['Player.PauseEnabled'] });
    const asked = k.calls.find((c) => c.method === 'Player.GetProperties')!.params.properties as string[];
    for (const p of ['canseek', 'canchangespeed', 'subtitles', 'audiostreams']) assert.ok(asked.includes(p), p);

    // Kodi says a channel can't change speed even with time-shift, where it pauses: asked whether it can pause.
    k.answers['XBMC.GetInfoBooleans'] = { 'Player.PauseEnabled': false };
    assert.equal((await nowPlaying(cfg)).canPause, false, 'a live channel without time-shift');
    k.invalid.add('XBMC.GetInfoBooleans');
    assert.equal((await nowPlaying(cfg)).canPause, true, "can't be read: allowed");
    k.invalid.delete('XBMC.GetInfoBooleans');

    // A Kodi that doesn't say: everything allowed, counts unknown.
    k.answers['Player.GetProperties'] = { time: T0, totaltime: T0, speed: 1, subtitleenabled: false };
    const old = await nowPlaying(cfg);
    assert.deepEqual([old.canSeek, old.canPause, old.subtitleCount, old.audioCount], [true, true, undefined, undefined]);
  } finally {
    k.server.close();
  }
});
