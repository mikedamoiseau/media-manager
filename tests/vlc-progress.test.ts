import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { openDb, saveSettings } from '../server/db.ts';
import { Service } from '../server/service.ts';
import { createApi } from '../server/api.ts';

const MB = 1024 * 1024;

/** A library with one 200 MB film, VLC taking it, and how far the app says it got. */
function library(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mm-vlc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'media/MOVIES'), { recursive: true });
  const file = join(dir, 'media/MOVIES/Heat.mkv');
  writeFileSync(file, '');
  truncateSync(file, 200 * MB);
  const db = openDb(':memory:');
  saveSettings(db, { mediaRoot: join(dir, 'media'), liveFile: join(dir, 'live/channels.m3u') });
  db.prepare(`INSERT INTO items (path, folder, category, media_type, match_state, present, added_at, updated_at)
    VALUES ('MOVIES/Heat.mkv', 'MOVIES', 'movies', 'movie', 'matched', 1, 1, 1)`).run();
  const app = new Hono().route('/api', createApi(new Service(db, dir, 0)));
  const at = () => {
    const r = db.prepare('SELECT fraction FROM watching').get() as { fraction: number } | undefined;
    return r && Math.round(r.fraction * 200);
  };
  const plays = () => (db.prepare('SELECT COUNT(*) n FROM plays').get() as { n: number }).n;
  const open = async (from: number) => {
    const body = (await app.request('/api/media/item/1/Heat.mkv', { headers: { range: `bytes=${from * MB}-` } })).body!.getReader();
    return {
      take: async (mb: number) => {
        for (let n = 0; n < mb * MB; ) {
          const { value, done } = await body.read();
          if (done) return;
          n += value.length;
        }
      },
      close: async () => {
        await body.cancel();
        await new Promise((r) => setTimeout(r, 50));
      },
    };
  };
  return { db, at, plays, open };
}

const near = (got: number | undefined, want: number) => assert.ok(got !== undefined && Math.abs(got - want) <= 2, `${got} MB, not about ${want}`);

test("VLC's progress is kept while it plays, not only once it lets go of the file", async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { at, plays, open } = library(t);
  const vlc = await open(50);
  await vlc.take(46);
  t.mock.timers.tick(10_000);
  near(at(), 80); // 50 + 46, less the 16 MB VLC reads ahead
  await vlc.take(20);
  t.mock.timers.tick(10_000);
  near(at(), 100);
  assert.equal(plays(), 1, 'one play in the log');
  await vlc.close();
  near(at(), 100);
});

test('VLC opening the file, or an old stream closing late, moves nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { at, open } = library(t);
  const before = await open(0);
  await before.take(20); // read ahead from the start, then VLC goes to where it resumes
  t.mock.timers.tick(10_000);
  assert.equal(at(), undefined);
  await before.take(40);
  t.mock.timers.tick(10_000);
  near(at(), 44);
  const after = await open(100);
  await after.take(46);
  t.mock.timers.tick(10_000);
  near(at(), 130);
  await before.close();
  near(at(), 130);
  await after.close();
});

test('VLC taking the file to its end has seen it all', async (t) => {
  const { at, open } = library(t);
  const vlc = await open(150);
  await vlc.take(51);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(at(), 200);
});

test('a stream VLC left does not undo a newer one, though its last bytes were not noted yet', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { at, open } = library(t);
  const old = await open(0);
  await old.take(40);
  t.mock.timers.tick(10_000);
  await old.take(6);
  await new Promise((r) => setTimeout(r, 5));
  const seek = await open(100);
  await seek.take(46);
  await seek.close();
  near(at(), 130);
  t.mock.timers.tick(10_000);
  near(at(), 130);
  await old.close();
  near(at(), 130);
});

test('a title gone from the library while VLC plays it does not stop the app', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const warned = t.mock.method(console, 'warn', () => {});
  const { db, at, open } = library(t);
  const vlc = await open(0);
  await vlc.take(46);
  db.prepare('DELETE FROM items').run();
  t.mock.timers.tick(10_000);
  await vlc.take(10);
  await vlc.close();
  assert.equal(at(), undefined);
  assert.ok(warned.mock.callCount() > 0);
});
