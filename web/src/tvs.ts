/** This device's TV: the one it picked, else the first (also when the one it picked was removed). */
export function chosenTv<T extends { id: string }>(tvs: T[], id: string | null): T | null {
  return tvs.find((t) => t.id === id) ?? tvs[0] ?? null;
}

export type TvIconChoice = 'pi' | 'mi' | 'initials';

/** Kodi reports room names, not hardware. These defaults can be changed in Settings. */
export function tvIcon(name: string, choice?: TvIconChoice): TvIconChoice {
  if (choice) return choice;
  const label = name.trim().toLowerCase();
  if (label === 'living room' || /\b(raspberry\s*pi|rpi|pi)\b/.test(label)) return 'pi';
  if (label === 'bedroom' || /\b(xiaomi|mi(?:\s*box)?)\b/.test(label)) return 'mi';
  return 'initials';
}
