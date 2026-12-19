# Radio favourites

Lumen 0.14.0 keeps radio favourites shared by every TV in `radio-favourites.json` (`{"stations": [names]}`, exact
channel names, order free, unknown names kept), next to the Live TV list. Lumen's skin string
`lumenradiofavourites` holds its Kodi path. Each TV mirrors the file into its own Kodi Favourites when Kodi starts and
when its Radio or Favourites tab opens; it doesn't notice a change while idle.

## Design

- The app's file is `radio-favourites.json` next to `liveFile`, as `kids-files.txt`. Each connected TV is told its
  Kodi path in `lumenradiofavourites`, like the kids list, so app and TVs read the same file.
- `GET /api/radio` adds `favourites` (names; `null` when the file isn't Lumen's: no stars then).
  `PUT /api/radio/favourites {name, on}` sets or clears one name and rewrites the file whole (temporary file
  renamed), keeping the other names and keys. Not when the share isn't mounted, not over a file that isn't Lumen's.
  Closed to kids profiles, as all radio routes.
- Radio tab: a Favourites filter first when there are some (stations of All, by number), a star on each station.
  A favourite plays in All, as Lumen's own favourites. The Remote's station row steps through the favourites when
  that filter is picked.

- After a star is saved, each connected TV is asked to read the file again: `lumenradiofavsrequest` set to a value it
  hasn't seen (Lumen's timer syncs within a second, in any window). A Lumen that hasn't saved that string yet refuses
  it ("Invalid params") until Kodi restarts: that TV syncs when its Radio tab opens.

## Decided by the owner (2026-12-19)

Show and edit: the app writes this file, a NAS write besides the Live TV and kids files.
