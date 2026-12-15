import { prefs, useStore } from '../store.ts';
import { tvIcon } from '../tvs.ts';

export function TvIcon({ tv }: { tv: { id: string; name: string } }) {
  const icon = tvIcon(tv.name, useStore(prefs).tvIcons?.[tv.id]);
  if (icon === 'pi') {
    return (
      <svg aria-hidden="true" width="28" height="28" viewBox="0 0 32 32">
        <path fill="#88cf69" d="M15.7 9C9 11 4 7 3 1.5 10 .5 15 3 15.7 9Zm.6 0C23 11 28 7 29 1.5 22 .5 17 3 16.3 9Z" />
        <g fill="#f3456b" stroke="#142730" strokeWidth="1.3">
          <circle cx="11.4" cy="13" r="5" />
          <circle cx="20.6" cy="13" r="5" />
          <circle cx="8" cy="19" r="4.3" />
          <circle cx="24" cy="19" r="4.3" />
          <circle cx="11" cy="24" r="4.4" />
          <circle cx="21" cy="24" r="4.4" />
          <circle cx="16" cy="27" r="4.4" />
          <circle cx="16" cy="19" r="5.3" />
        </g>
      </svg>
    );
  }
  if (icon === 'mi') {
    return (
      <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24">
        <rect width="24" height="24" rx="7" fill="#ff6900" />
        <path fill="white" d="M4 7h7a5 5 0 0 1 5 5v5h-2.6v-5A2.4 2.4 0 0 0 11 9.6H6.6V17H4Zm4.7 4.4h2.6V17H8.7ZM17.5 7H20v10h-2.5Z" />
      </svg>
    );
  }
  const initials = tv.name.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]).join('');
  return <span className="tv-initials" aria-hidden="true">{initials.toUpperCase()}</span>;
}
