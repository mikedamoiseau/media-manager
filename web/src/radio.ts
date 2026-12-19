/** The TV's radio, read from it (see server/radio.ts). */
export interface RadioStation {
  number: number;
  name: string;
  logo: string | null;
}

export interface RadioList {
  /** the TV has no radio (Lumen's radio isn't set up there) */
  noRadio?: boolean;
  /** the TV shows its kids view: no radio there */
  kidsView: boolean;
  /** `all`: Kodi's group of every station (its label is in the TV's language); each with its own stations */
  groups: RadioGroup[];
  /** Lumen's favourites, shared by every TV (station names); null: their file can't be read, so no stars */
  favourites?: string[] | null;
}

/** `favourites`: the app's filter of Lumen's favourites, not one of Kodi's groups. */
export type RadioGroup = { label: string; all: boolean; favourites?: true; stations: RadioStation[] };

/** The favourites filter's label (kept on the device as any other): not a name Kodi gives a group. */
export const FAVOURITES = '\u2605';

/** The filters: the favourites first when there are some (in channel-number order, as on the TV), then the TV's groups. */
export function radioGroups(list: Pick<RadioList, 'groups' | 'favourites'>): RadioGroup[] {
  const all = list.groups.find((g) => g.all);
  const favs = new Set(list.favourites ?? []);
  const stations = (all?.stations ?? []).filter((s) => favs.has(s.name)).sort((a, b) => a.number - b.number);
  return stations.length ? [{ label: FAVOURITES, all: false, favourites: true, stations }, ...list.groups] : list.groups;
}

/** The group a station plays in: a favourite in All, as Lumen's own favourites play. */
export const playLabel = (groups: RadioGroup[], g: RadioGroup): string => (g.favourites ? (groups.find((x) => x.all)?.label ?? g.label) : g.label);

export interface RadioNow {
  playing: boolean;
  station: string | null;
  /** the song or programme, as the station tells it */
  now: string | null;
}

/** A group as a filter: Kodi's group of every station is All. */
export const groupName = (g: Pick<RadioGroup, 'label' | 'all' | 'favourites'>) => (g.favourites ? 'Favourites' : g.all ? 'All' : g.label);

const GROUP_KEY = 'mm.radioGroup';

/** This device's Radio filter (a group's label), '' when none. */
export function readRadioGroup(): string {
  try {
    return localStorage.getItem(GROUP_KEY) ?? '';
  } catch {
    return '';
  }
}

export function keepRadioGroup(label: string): void {
  try {
    localStorage.setItem(GROUP_KEY, label);
  } catch {
    // Private mode: kept for this visit only.
  }
}

/** The group shown: this device's when the TV has it, else All. */
export function shownGroup(groups: RadioGroup[], kept: string): RadioGroup | undefined {
  return groups.find((g) => g.label === kept) ?? groups.find((g) => g.all) ?? groups[0];
}

/** The group a station row steps through: this device's filter when the station is in it, else All. */
export function zapStations(groups: RadioGroup[], kept: string, station: string): RadioGroup | undefined {
  const has = (g: RadioGroup | undefined) => (g?.stations.some((s) => s.name === station) ? g : undefined);
  return has(groups.find((g) => g.label === kept)) ?? has(groups.find((g) => g.all));
}
