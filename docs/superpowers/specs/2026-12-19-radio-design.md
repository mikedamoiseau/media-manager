# Radio: the TVs' radio stations from the phone

Date: 2026-12-19. Follows [live TV on the TVs](2026-10-31-live-tv-kodi-design.md).

## Why

Lumen 0.13.0 (the TV skin) adds radio: French and Belgian stations, played full screen by Lumen's own
radio player. The stations come from a second IPTV Simple instance ("Radio") reading a playlist that
Lumen owns and builds itself. The phone should list them and start one on the TV, as it does for live TV.

## What the owner gets

- A **Radio** tab (not in kids mode), between Live TV and To review.
- The stations of the TV this phone controls, with their logo, number and name, and the TV's radio
  groups as filters: All, France, Belgium, Belgium (French), Belgium (Flemish). The filter is kept per
  device. Kodi's "All channels" group is shown as "All".
- A tap on a station plays it on that TV. Its remote's up and down then stay inside the filter picked.
- While radio plays on that TV, the page shows the station and what it plays (song or programme), when
  the station says. The Remote page's now-playing card shows the same.
- A TV without radio (the Mi Box until Lumen's radio is set up there, or a TV that doesn't answer) says
  so. A TV in its kids view shows no stations: Lumen has no radio in kids mode.

## How

- **Everything is read from the TV**, at each visit: `PVR.GetChannelGroups {channeltype: radio}`, then
  each group's stations with `PVR.GetChannelGroupDetails` (channel, channelnumber, icon, uniqueid,
  clientid). Nothing is stored, and the app never writes Lumen's playlist.
- **Stations are named by name and number** between the phone and the server, as live TV channels
  are: channel ids are each TV's own.
- **Playing** opens the station's path in the picked group, as for live TV groups:
  `pvr://channels/radio/<group label>@<group's client id, -1 for All>/<instance id>@<add-on id>_<unique id>.pvr`.
  The group folder form (`…/Belgium%20(Flemish)@2/`) was seen on the Pi; a station's path in it wasn't
  played before this was built. When Kodi refuses that path, the station plays by its channel id
  (`Player.Open {item: {channelid}}`, which plays it but leaves the remote's keys in whichever group
  Kodi had open).
- **Kids**: the radio routes are closed to kids profiles, as live TV's settings are. On a TV in its kids
  view (`Skin.HasSetting(CinemathequeKids)`) the list says so and nothing plays; Lumen would stop it.
- **What plays**: `PVR.IsPlayingRadio`, and Lumen's Home window properties `lumen.radio.now` (the
  song or programme, `[CR]` for a line break) and `lumen.radio.for` (the station it belongs to), shown
  only when `.for` is `MusicPlayer.ChannelName`. The page asks every 20 s while open (Lumen refreshes
  about as often). On the Remote page it comes with the now-playing answer.
- A radio station is never matched to the owner's live TV channels (a radio and a TV channel may share
  a name, e.g. franceinfo): only a video player's channel is.

## Not in this

- Playing radio on the phone (VLC).
- Choosing or ordering the stations: Lumen's list decides them.
- Radio in kids mode.
