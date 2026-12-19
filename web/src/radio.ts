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
  groups: Array<{ label: string; all: boolean; stations: RadioStation[] }>;
}

export interface RadioNow {
  playing: boolean;
  station: string | null;
  /** the song or programme, as the station tells it */
  now: string | null;
}

/** A group as a filter: Kodi's group of every station is All. */
export const groupName = (g: { label: string; all: boolean }) => (g.all ? 'All' : g.label);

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
export function shownGroup(groups: RadioList['groups'], kept: string): RadioList['groups'][number] | undefined {
  return groups.find((g) => g.label === kept) ?? groups.find((g) => g.all) ?? groups[0];
}

/** The group a station row steps through: this device's filter when the station is in it, else All. */
export function zapStations(groups: RadioList['groups'], kept: string, station: string): RadioList['groups'][number] | undefined {
  const has = (g: RadioList['groups'][number] | undefined) => (g?.stations.some((s) => s.name === station) ? g : undefined);
  return has(groups.find((g) => g.label === kept)) ?? has(groups.find((g) => g.all));
}
