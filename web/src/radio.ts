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

/** The group shown: this device's when the TV has it, else All. */
export function shownGroup(groups: RadioList['groups'], kept: string): RadioList['groups'][number] | undefined {
  return groups.find((g) => g.label === kept) ?? groups.find((g) => g.all) ?? groups[0];
}
