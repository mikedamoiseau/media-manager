import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mediaUrl, vlcLink, vlcBy, vlcPlaylistFile, playPlace, resumeAt, resumeLink, episodeName, handoffLink } from '../web/src/vlc.ts';
import { parseHandoff } from '../server/media.ts';
import { handoffTv } from '../server/tvs.ts';

const origin = 'http://192.168.0.29:8642';

test('the media URL is absolute on the address the phone used, with an encoded name', () => {
  assert.equal(mediaUrl(origin, 'item', 1901, 'Rocky II : La Revanche.mkv'), `${origin}/api/media/item/1901/Rocky%20II%20%3A%20La%20Revanche.mkv`);
});

test('VLC gets the stream URL and, when given, the page to come back to', () => {
  const media = mediaUrl(origin, 'episode', 7, 'Épisode 1');
  const link = new URL(vlcLink(media, `${origin}/title/1901`));
  assert.equal(link.protocol, 'vlc-x-callback:');
  assert.equal(`${link.host}${link.pathname}`, 'x-callback-url/stream');
  assert.equal(link.searchParams.get('url'), media);
  assert.equal(link.searchParams.get('x-success'), `${origin}/title/1901`);
  assert.equal(new URL(vlcLink(media, null)).searchParams.get('x-success'), null);
});

test('an episode reaches VLC as "Show S01E05" with its file extension', () => {
  assert.equal(episodeName('Shōgun', { name: 'Shogun.2024.S01E05.MULTi.1080p.mkv', season: 1, episode: 5 }), 'Shōgun S01E05.mkv');
  assert.equal(episodeName('Shōgun', { name: 'ep12.mp4', season: null, episode: 12 }), 'Shōgun E12.mp4');
  assert.equal(episodeName('Shōgun', { name: 'Making of.mkv', season: 0, episode: null }), 'Making of.mkv');
  assert.equal(episodeName('Show', { name: 'no-extension', season: 2, episode: 1 }), 'Show S02E01');
});

test('taking over from the TV: from 5 s before, with its tracks, on an address VLC has not seen, named like the film or episode', () => {
  const inner = (link: string | null) => decodeURIComponent(new URL(link!.replace('vlc-x-callback://', 'http://x/')).searchParams.get('url')!);
  const audio = { index: 2 };
  const subtitle = { index: 1 };
  const film = handoffLink(origin, { active: true, title: 'Heat', time: 4325, audio, subtitle, subtitlesOn: true, media: { kind: 'item', id: 7, ext: '.mkv' } }, null, 'k1');
  assert.equal(inner(film), `${origin}/api/handoff/item/7/t4320-a2-s1-kk1/Heat.mkv.m3u`);
  // Subtitles off on the TV; tracks unknown.
  const off = handoffLink(origin, { active: true, title: 'Heat', time: 3, audio, subtitle, subtitlesOn: false, media: { kind: 'item', id: 7, ext: '.mkv' } }, null, 'k2');
  assert.equal(inner(off), `${origin}/api/handoff/item/7/t0-a2-soff-kk2/Heat.mkv.m3u`);
  const ep = (season?: number, episode?: number) =>
    inner(handoffLink(origin, { active: true, title: 'Ghosts', showTitle: 'Dark', season, episode, time: 60, media: { kind: 'episode', id: 9, ext: '.mp4' } }, null, 'k3'));
  assert.equal(ep(1, 2), `${origin}/api/handoff/episode/9/t55-kk3/Dark S01E02.mp4.m3u`);
  assert.equal(ep(undefined, 5), `${origin}/api/handoff/episode/9/t55-kk3/Dark E05.mp4.m3u`);
  assert.equal(ep(), `${origin}/api/handoff/episode/9/t55-kk3/Dark - Ghosts.mp4.m3u`);
  assert.equal(handoffLink(origin, { active: true, title: 'YouTube', time: 30 }, null, 'k4'), null);
  // The TV this phone controls, to stop it once VLC has the film.
  const fromBedroom = handoffLink(origin, { active: true, title: 'Heat', time: 4325, audio, media: { kind: 'item', id: 7, ext: '.mkv' } }, null, 'k5', 'tv2');
  assert.equal(inner(fromBedroom), `${origin}/api/handoff/item/7/t4320-a2-vtv2-kk5/Heat.mkv.m3u`);
});

test("VLC's progress is the profile's of the device that sent it there", () => {
  const inner = (link: string | null) => decodeURIComponent(new URL(link!.replace('vlc-x-callback://', 'http://x/')).searchParams.get('url')!);
  assert.equal(mediaUrl(origin, 'item', 1901, 'Rocky.mkv', 3), `${origin}/api/media/item/1901/Rocky.mkv?p=3`);
  const link = handoffLink(origin, { active: true, title: 'Heat', time: 4325, media: { kind: 'item', id: 7, ext: '.mkv' } }, null, 'k6', 'tv2', 3);
  assert.equal(inner(link), `${origin}/api/handoff/item/7/t4320-vtv2-p3-kk6/Heat.mkv.m3u`);
});

test('how a device hands a video to VLC: a link on an iPhone or iPad, a playlist file on a computer', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
  assert.equal(vlcBy('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15', 5), 'link');
  assert.equal(vlcBy(mac, 5), 'link', 'an iPad says it is a Mac, with a touch screen');
  assert.equal(vlcBy(mac, 0), 'file');
  assert.equal(vlcBy('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 10), 'file', 'a Windows laptop with a touch screen');
  assert.equal(vlcBy('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36', 0), 'file');
  assert.equal(vlcBy('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36', 5), null);
});

test('the playlist file a computer opens in VLC: the stream, named like the film or episode', () => {
  const media = mediaUrl(origin, 'item', 1901, 'Été 85.mkv', 3);
  const f = vlcPlaylistFile(media, 'Été 85.mkv');
  assert.equal(f.download, 'Été 85.m3u');
  const [head, body] = [f.href.slice(0, f.href.indexOf(',')), decodeURIComponent(f.href.slice(f.href.indexOf(',') + 1))];
  assert.equal(head, 'data:audio/x-mpegurl;charset=utf-8');
  assert.equal(body, `#EXTM3U\n#EXTINF:-1,Été 85\n${media}\n`);
});

test('a title with dots but no file extension keeps its whole name in the playlist', () => {
  // A series folder has no extension to take off: "Mr. Robot" is not "Mr".
  assert.equal(vlcPlaylistFile(`${origin}/x`, 'Mr. Robot').download, 'Mr. Robot.m3u');
  assert.equal(vlcPlaylistFile(`${origin}/x`, 'S.W.A.T.').download, 'S.W.A.T..m3u');
  assert.equal(vlcPlaylistFile(`${origin}/x`, 'Dark S01E02.mp4').download, 'Dark S01E02.m3u');
  assert.equal(vlcPlaylistFile(`${origin}/x`, 'Love.com').download, 'Love.com.m3u');
  assert.equal(vlcPlaylistFile(`${origin}/x`, 'Dark S01E03.M2TS').download, 'Dark S01E03.m3u');
});

test('a line break in a name adds no line to the playlist', () => {
  const body = decodeURIComponent(vlcPlaylistFile(`${origin}/x`, 'Heat\r\n#EXTVLCOPT:y.mkv').href.split(',').slice(1).join(','));
  assert.equal(body, `#EXTM3U\n#EXTINF:-1,Heat #EXTVLCOPT:y\n${origin}/x\n`);
});

test('the play button goes where this device last played, and only where it can', () => {
  const both = { tv: true, vlc: true };
  assert.equal(playPlace(undefined, both), 'tv', 'the TV until VLC is picked');
  assert.equal(playPlace('vlc', both), 'vlc');
  assert.equal(playPlace('tv', both), 'tv');
  assert.equal(playPlace('vlc', { tv: true, vlc: false }), 'tv', 'kids mode, Android');
  assert.equal(playPlace('tv', { tv: false, vlc: true }), 'vlc', 'no TV connected');
  assert.equal(playPlace(undefined, { tv: false, vlc: false }), 'tv');
});

test('resuming: a little before where you stopped, from the share watched and the runtime', () => {
  assert.equal(resumeAt(0.5, 100), 2995);
  assert.equal(resumeAt(0.5, null), 0, 'runtime unknown: from the start');
  assert.equal(resumeAt(null, 100), 0);
  assert.equal(resumeAt(0.01, 100), 0, 'barely started');
});

test('a computer resumes through its playlist', () => {
  const body = (start?: number) => decodeURIComponent(vlcPlaylistFile(`${origin}/x`, 'Heat.mkv', start).href.split(',').slice(1).join(','));
  assert.equal(body(2995), `#EXTM3U\n#EXTINF:-1,Heat\n#EXTVLCOPT:start-time=2995\n${origin}/x\n`);
  assert.equal(body(0), `#EXTM3U\n#EXTINF:-1,Heat\n${origin}/x\n`);
});

test('an iPhone resumes through the handoff playlist, which stops no TV', () => {
  const url = new URL(resumeLink(origin, 'item', 7, 'Heat.mkv', 2995, null, 'k7', 3).replace('vlc-x-callback://', 'http://x/')).searchParams.get('url')!;
  assert.equal(url, `${origin}/api/handoff/item/7/t2995-vnone-p3-kk7/Heat.mkv.m3u`);
  const opts = parseHandoff(url.split('/').at(-2)!)!;
  assert.equal(opts.start, 2995);
  assert.equal(handoffTv([{ id: 'tv1' }] as Parameters<typeof handoffTv>[0], opts.tv), undefined);
});
