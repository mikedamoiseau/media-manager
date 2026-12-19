import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlsFor } from '../web/src/remoteControls.ts';

test('remote buttons: what Kodi says works; all of them when it says nothing; disabled, not hidden, when nothing plays', () => {
  assert.deepEqual(controlsFor({ active: true, canSeek: false, canPause: false, subtitleCount: 0, audioCount: 1 }), { seek: false, pause: false, subtitles: false, audio: false });
  assert.deepEqual(controlsFor({ active: true, canSeek: true, canPause: true, subtitleCount: 3, audioCount: 2 }), { seek: true, pause: true, subtitles: true, audio: true });
  assert.deepEqual(controlsFor({ active: true }), { seek: true, pause: true, subtitles: true, audio: true });
  assert.deepEqual(controlsFor({ active: true, audioCount: 0 }).audio, false);
  // Paused: play stays, whatever Kodi says about changing speed.
  assert.equal(controlsFor({ active: true, canPause: false, speed: 0 }).pause, true);
  assert.deepEqual(controlsFor({ active: false }), { seek: true, pause: true, subtitles: true, audio: true });
  assert.deepEqual(controlsFor(null), { seek: true, pause: true, subtitles: true, audio: true });
});
