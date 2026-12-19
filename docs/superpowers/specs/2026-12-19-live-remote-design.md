# Remote for live TV and radio

## Problem

The Remote shows the same controls for everything Kodi plays. On a live channel or a radio station most of them do
nothing: Kodi can't seek a live stream, can only pause it with time-shift, and a radio station has no subtitles and
one audio track. Observed on the Pi with a station playing: `canseek` false, `canchangespeed` false, `live` true,
`Player.CanPause` false, no subtitles, one audio stream.

## Design

The Remote asks Kodi what the item allows instead of guessing from its kind. `/api/kodi/now` gains:

- `canSeek`: Kodi's `canseek`. Off: no back 10 s / forward 30 s.
- `canPause`: Kodi's `canchangespeed`, and for a channel (Kodi says no channel changes speed: that is about
  fast-forward) `Player.PauseEnabled`. A radio station pauses (Lumen's test on the Pi); a live channel without
  time-shift doesn't. Off: no play/pause. (Kodi 21 has no `Player.CanPause`: unknown, it reads false.)
- `subtitleCount`, `audioCount`: how many tracks. No subtitles: no Subtitles button. One audio track or none: no
  Audio button.

Anything Kodi doesn't say counts as allowed, so a Kodi that leaves a property out keeps today's Remote. Stop, the
navigation pad, Back/Home/Info/Menu, Keyboard and volume always stay (Lumen's on-screen menus need them).

While a radio station plays (grown-ups only, as the Radio tab):

- The card shows the station's logo and a "Stations" link to the Radio tab.
- A station row, like live TV's CH − / +, steps through the stations of this device's Radio filter when the
  station is in it, else through All. Taps add up; the TV is told once after the last, through `/api/radio/play`,
  so the station opens in that group and the TV's own keys stay in it.

Live TV keeps its CH − / + row; it only loses the buttons its Kodi says don't work.

## Not verified

What Kodi reports for a live TV channel (with or without time-shift) was not observed: nothing played on the TVs.
The design follows Kodi's flags, so it adapts either way.
