import { useEffect, useRef, useState } from 'react';
import { prefs } from '../store.ts';
import { isComputer } from '../vlc.ts';
import { IconDown, IconKodi, IconPlay, IconVlc } from './icons.tsx';

/**
 * Plays a title on the TV or, where this device can, in VLC: one button, and a menu of the two beside it.
 * Picking one plays there at once, and the button keeps to it on this device.
 */
export function PlayButton({ place, tv, vlc }: {
  place: 'tv' | 'vlc';
  tv: { name?: string; label: string; ready: boolean; play: () => void };
  vlc: { href: string; download?: string; label: string; onOpen: () => void } | null;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    ref.current?.querySelector<HTMLElement>('.play-menu :is(a, button:enabled)')?.focus();
    const away = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('focusin', away);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('focusin', away);
    };
  }, [open]);

  if (!vlc) {
    return (
      <button className="btn primary big" disabled={!tv.ready} onClick={tv.play}>
        <IconPlay size={20} />
        {tv.label}
      </button>
    );
  }

  const pick = (on: 'tv' | 'vlc') => {
    prefs.set({ ...prefs.get(), playOn: on });
    setOpen(false);
    toggle.current?.focus();
    if (on === 'tv') tv.play();
    else vlc.onOpen();
  };
  const link = { href: vlc.href, download: vlc.download };
  const Place = place === 'vlc' ? IconVlc : IconKodi;
  return (
    <div
      className="play-split"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        // Closes the menu, not the title under it.
        e.stopPropagation();
        setOpen(false);
        toggle.current?.focus();
      }}
    >
      {place === 'vlc' ? (
        <a className="btn primary big" {...link} aria-label={`${vlc.label} in VLC`} onClick={vlc.onOpen}>
          <IconPlay size={20} />
          {vlc.label}
        </a>
      ) : (
        <button className="btn primary big" disabled={!tv.ready} aria-label={`${tv.label} on TV`} onClick={tv.play}>
          <IconPlay size={20} />
          {tv.label}
        </button>
      )}
      <button
        ref={toggle}
        className="btn primary big play-where"
        aria-expanded={open}
        aria-label={`Choose where to play, currently ${place === 'vlc' ? 'VLC' : 'the TV'}`}
        onClick={() => setOpen(!open)}
      >
        <Place size={22} />
        <IconDown size={14} />
      </button>
      {open && (
        <ul className="play-menu">
          <li>
            <button className="track has-icon" disabled={!tv.ready} aria-current={place === 'tv'} onClick={() => pick('tv')}>
              <IconKodi size={24} />
              <span className="track-text">
                <span className="track-label">Kodi</span>
                <span className="track-detail">{tv.ready ? `On ${tv.name ?? 'the TV'}` : 'Not connected'}</span>
              </span>
            </button>
          </li>
          <li>
            <a className="track has-icon" {...link} aria-current={place === 'vlc'} onClick={() => pick('vlc')}>
              <IconVlc size={24} />
              <span className="track-text">
                <span className="track-label">VLC</span>
                <span className="track-detail">{isComputer ? 'On this computer' : 'On this device'}</span>
              </span>
            </a>
          </li>
        </ul>
      )}
    </div>
  );
}
