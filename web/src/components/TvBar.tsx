import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { api } from '../api.ts';
import { useStore, nowPlaying, status, tvChoice, useKids, useTv } from '../store.ts';
import type { NowPlaying } from '../types.ts';
import { send } from './Remote.tsx';
import { TvIcon } from './TvIcon.tsx';
import { Sheet } from './Sheet.tsx';
import { IconCheck, IconDown, IconPause, IconPlay } from './icons.tsx';

/** Only playback needs a second row on a phone. The TV switch always lives beside the tabs. */
export function TvBar({ onRemote }: { onRemote: boolean }) {
  const tv = useTv();
  const np = useStore(nowPlaying);
  const [, navigate] = useLocation();
  if (!tv) return null;
  const playing = (np?.speed ?? 0) !== 0;
  const pct = np?.total ? ((np.time ?? 0) / np.total) * 100 : 0;
  return (
    <>
      {!onRemote && np?.active && (
        <div className="np-bar">
          <button className="np-bar-main" onClick={() => navigate('/remote')}>
            <span className="sr-only">Open remote for {tv.name}</span>
            <span className="np-live" aria-hidden="true" />
            <span className="np-bar-text">
              <strong>{np.title || 'Now playing'}</strong>
              {np.showTitle && <span>{np.showTitle}</span>}
            </span>
          </button>
          <button className="icon-btn" onClick={() => void send('playpause')} aria-label={playing ? 'Pause' : 'Play'}>
            {playing ? <IconPause /> : <IconPlay />}
          </button>
          <span className="np-bar-progress" style={{ width: `${pct}%` }} />
        </div>
      )}
      <TvSwitch />
    </>
  );
}

export function TvSwitch({ inGuide = false }: { inGuide?: boolean }) {
  const tv = useTv();
  const [picking, setPicking] = useState(false);
  if (!tv) return null;
  return (
    <>
      <button
        className={inGuide ? 'live-tv-chip' : 'tv-switch'}
        onClick={() => setPicking(true)}
        aria-label={`Choose TV, currently ${tv.name}`}
        aria-haspopup="dialog"
        aria-expanded={picking}
      >
        <TvIcon tv={tv} />
        <IconDown size={14} />
      </button>
      {picking && <TvPicker onClose={() => setPicking(false)} />}
    </>
  );
}

/** The TVs, each with what it plays: the one tapped is the one this device controls from now on. */
function TvPicker({ onClose }: { onClose: () => void }) {
  const st = useStore(status);
  const tv = useTv();
  const kid = useKids();
  const tvs = st?.tvs ?? [];
  // What each TV plays, asked when the list opens.
  const [now, setNow] = useState<Record<string, NowPlaying | 'off'>>({});
  const ids = tvs.map((t) => t.id).join(',');
  useEffect(() => {
    let live = true;
    for (const id of ids.split(',').filter(Boolean)) {
      api.get<NowPlaying>(`/api/kodi/now?tv=${encodeURIComponent(id)}`).then(
        (np) => live && setNow((m) => ({ ...m, [id]: np })),
        () => live && setNow((m) => ({ ...m, [id]: 'off' })),
      );
    }
    return () => {
      live = false;
    };
  }, [ids]);

  return (
    <Sheet title="Control which TV?" onClose={onClose}>
      <ul className="tracks" role="radiogroup" aria-label="TVs">
        {tvs.map((t) => {
          const np = now[t.id];
          const line = np === undefined ? 'Checking…' : np === 'off' ? 'Not answering' : !np.active ? 'Ready'
            : [np.speed === 0 ? 'Paused' : 'Playing', np.title].filter(Boolean).join(' · ');
          return (
            <li key={t.id}>
              <button
                className={`track has-icon${np === 'off' ? ' is-off' : ''}`}
                role="radio"
                aria-checked={t.id === tv?.id}
                onClick={() => {
                  tvChoice.set(t.id);
                  onClose();
                }}
              >
                <TvIcon tv={t} />
                <span className="track-text">
                  <span className="track-label">{t.name}</span>
                  <span className="track-detail">{line}</span>
                </span>
                {t.id === tv?.id && <IconCheck size={20} className="track-end" />}
              </button>
            </li>
          );
        })}
      </ul>
      {!kid && <p className="hint">Change TV icons in Settings → TVs.</p>}
    </Sheet>
  );
}
