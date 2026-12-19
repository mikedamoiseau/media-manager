import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { favouritesFile, readFavourites, setFavourite } from '../server/radioFavourites.ts';

/** The Live TV folder on a share that is mounted: the folder is there. */
function share() {
  const root = mkdtempSync(join(tmpdir(), 'favs-'));
  mkdirSync(join(root, 'IPTV'));
  return favouritesFile(join(root, 'IPTV', 'channels.m3u'));
}

test("Lumen's radio favourites: none before the first star; the file's names as they are; one that isn't Lumen's is not read", async () => {
  const file = share();
  assert.match(file, /IPTV\/radio-favourites\.json$/);
  assert.deepEqual(await readFavourites(file), []);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify({ stations: ['FIP', 'Radio 1'] }));
  assert.deepEqual(await readFavourites(file), ['FIP', 'Radio 1']);
  for (const other of ['{"stations": [', JSON.stringify({ stations: 'FIP' }), JSON.stringify({ stations: null }), JSON.stringify({ other: [] }), '[]']) {
    writeFileSync(file, other);
    assert.equal(await readFavourites(file), 'unreadable', other);
  }
});

test('a star sets or clears one name, keeping the others as they are (unknown ones too) and whatever else the file holds', async () => {
  const file = share();
  assert.deepEqual(await setFavourite(file, 'FIP', true), ['FIP']);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { stations: ['FIP'] });
  writeFileSync(file, JSON.stringify({ stations: ['FIP', 'Gone FM'], note: 'Lumen' }));
  assert.deepEqual(await setFavourite(file, 'Radio 1', true), ['FIP', 'Gone FM', 'Radio 1']);
  assert.deepEqual(await setFavourite(file, 'Radio 1', true), ['FIP', 'Gone FM', 'Radio 1'], 'once');
  assert.deepEqual(await setFavourite(file, 'FIP', false), ['Gone FM', 'Radio 1']);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { stations: ['Gone FM', 'Radio 1'], note: 'Lumen' });
  assert.ok(existsSync(join(file, '..', '.nomedia')), 'Kodi never takes the folder for titles');
});

test('stars at the same moment: each one kept', async () => {
  const file = share();
  await Promise.all(['A', 'B', 'C', 'D'].map((n) => setFavourite(file, n, true)));
  assert.deepEqual([...(await readFavourites(file) as string[])].sort(), ['A', 'B', 'C', 'D']);
});

test("not read nor written when the share isn't mounted (an empty mount point has no Live TV folder), nor over a file that isn't Lumen's", async () => {
  const mountPoint = mkdtempSync(join(tmpdir(), 'favs-'));
  const gone = favouritesFile(join(mountPoint, 'IPTV', 'channels.m3u'));
  assert.equal(await readFavourites(gone), 'not_mounted');
  assert.equal(await setFavourite(gone, 'FIP', true), 'not_mounted');
  assert.equal(existsSync(join(mountPoint, 'IPTV')), false, 'no folder made in its place');
  const file = share();
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, '{"stations": null}');
  assert.equal(await setFavourite(file, 'FIP', true), 'unreadable');
  assert.equal(readFileSync(file, 'utf8'), '{"stations": null}');
});
