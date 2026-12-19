# Plan: Remote for live TV and radio

1. `server/kodi.ts` `nowPlaying`: read `canseek`, `canchangespeed`, `subtitles`, `audiostreams`; return `canSeek`,
   `canPause`, `subtitleCount`, `audioCount` (test in `tests/live-api.test.ts`).
2. `web/src/remoteControls.ts`: which buttons show for a `NowPlaying` (`*-web` test).
3. `web/src/radio.ts`: the stations a radio zap steps through (`*-web` test).
4. `web/src/components/RadioOnRemote.tsx`: radio card (logo, Stations link) and station row; `Remote.tsx` uses
   them and the button rules.
5. Browser check with the stand-in Kodi (film, live, radio), Codex review, release.
