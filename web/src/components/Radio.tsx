import { useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { toast, tvChoice, useTv } from '../store.ts';
import { groupName, keepRadioGroup, playLabel, radioGroups, readRadioGroup, shownGroup, type RadioList, type RadioNow, type RadioStation } from '../radio.ts';
import { ProfileBadge } from './WhosWatching.tsx';
import { ChannelLogo } from './LiveTv.tsx';
import { IconRadio, IconStar } from './icons.tsx';

/** Lumen reads what a station plays about every 20 s. */
const NOW_EVERY = 20_000;
/** A station still opening when the server stopped waiting for Kodi (10 s) is asked about this long after: about 20 s from the tap. */
const PLAY_CHECK_MS = 10_000;

/** The radio stations of this device's TV (Lumen's), by its groups. A tap plays one there, in the group shown. */
export function Radio() {
  const tv = useTv();
  const [list, setList] = useState<RadioList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kept, setKept] = useState(readRadioGroup);
  const [now, setNow] = useState<RadioNow | null>(null);
  const [asked, setAsked] = useState(0);
  const chosen = useRef<HTMLButtonElement>(null);
  const plays = useRef(0);
  // A station still opening when Kodi stopped waiting, and the check of whether it plays.
  const pending = useRef<string | null>(null);
  const check = useRef<number>(undefined);
  useEffect(
    () => () => {
      window.clearTimeout(check.current);
      pending.current = null;
    },
    [tv?.id],
  );
  // Seen playing: nothing left to check.
  useEffect(() => {
    if (now?.station && now.station === pending.current) pending.current = null;
  }, [now]);

  // Asked again on coming back to the page: the TV may have gone into its kids view, or out of it.
  const [listAsk, setListAsk] = useState(0);
  useEffect(() => {
    setList(null);
    setError(null);
    setNow(null);
  }, [tv?.id]);
  useEffect(() => {
    let gone = false;
    api.get<RadioList>('/api/radio').then(
      (r) => {
        if (gone) return;
        setList(r);
        setError(null);
      },
      (e: Error) => !gone && setError(e.message),
    );
    const back = () => document.visibilityState === 'visible' && setListAsk((n) => n + 1);
    document.addEventListener('visibilitychange', back);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', back);
    };
  }, [tv?.id, listAsk]);

  // What plays, while the page shows; again soon after a station is started.
  useEffect(() => {
    let gone = false;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      api.get<RadioNow>('/api/radio/now').then(
        (r) => !gone && setNow(r),
        () => !gone && setNow(null),
      );
    };
    load();
    const t = setInterval(load, NOW_EVERY);
    const soon = asked ? [setTimeout(load, 4000), setTimeout(load, 10_000)] : [];
    document.addEventListener('visibilitychange', load);
    return () => {
      gone = true;
      clearInterval(t);
      soon.forEach(clearTimeout);
      document.removeEventListener('visibilitychange', load);
    };
  }, [tv?.id, asked]);

  const groups = list ? radioGroups(list) : [];
  const group = list ? shownGroup(groups, kept) : undefined;
  const favs = list?.favourites ?? null;
  // The filter kept on this device may sit past the screen's edge in the row.
  // In braces: scrollIntoView now answers a promise, which React would take for the effect's clean-up.
  // Once the stations are read, not at each star (the page would jump back up to the filters).
  useEffect(() => {
    chosen.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [list?.groups]);
  const shown = group?.stations ?? [];

  const pick = (label: string) => {
    setKept(label);
    keepRadioGroup(label);
  };

  const play = async (s: RadioStation) => {
    const n = ++plays.current;
    const onTv = tvChoice.get();
    // Kodi answers once the stream has opened, which may take over 10 s: said at once.
    toast(`Starting ${s.name} on ${tv?.name ?? 'the TV'}`);
    let r: { starting?: boolean };
    try {
      r = await api.post<{ starting?: boolean }>('/api/radio/play', { name: s.name, number: s.number, group: playLabel(groups, group!) });
      setAsked((k) => k + 1);
    } catch (e) {
      toast((e as Error).message, 'error');
      // The TV may have changed since the list was read (its kids view, its stations).
      setListAsk((k) => k + 1);
      return;
    }
    // Still opening when Kodi stopped waiting: whether it plays, asked later, unless it showed playing before
    // that, another station was asked for, this page left, or this device took another TV.
    if (!r.starting || n !== plays.current) return;
    const still = () => n === plays.current && onTv === tvChoice.get() && pending.current === s.name;
    pending.current = s.name;
    window.clearTimeout(check.current);
    check.current = window.setTimeout(() => {
      if (!still()) return;
      const done = (say: string | null) => {
        if (!still()) return;
        pending.current = null;
        if (say) toast(say, 'error');
      };
      api.get<RadioNow>('/api/radio/now').then(
        (now) => done(now.station === s.name ? null : `${s.name} didn't start: its stream may be down`),
        () => done(`Couldn't check whether ${s.name} started: ${tv?.name ?? 'the TV'} doesn't answer`),
      );
    }, PLAY_CHECK_MS);
  };

  // Lumen's favourites, shared by every TV: shown at once, put right if the NAS refuses. One star at a time, so each
  // starts from what the one before saved.
  const [starring, setStarring] = useState(false);
  const star = async (s: RadioStation) => {
    if (!favs || starring) return;
    setStarring(true);
    const on = !favs.includes(s.name);
    const set = (f: string[]) => setList((l) => (l ? { ...l, favourites: f } : l));
    set(on ? [...favs, s.name] : favs.filter((n) => n !== s.name));
    try {
      const r = await api.put<{ favourites: string[] }>('/api/radio/favourites', { name: s.name, on });
      set(r.favourites);
      toast(`${s.name} ${on ? 'added to' : 'removed from'} favourites: the TVs take it when their Radio tab opens`);
    } catch (e) {
      set(favs);
      toast((e as Error).message, 'error');
    } finally {
      setStarring(false);
    }
  };

  let body;
  if (!tv) body = <Empty title="No Kodi connected" text="Open Settings and tap “Find TVs”." />;
  else if (error) body = <p className="error-text pad">{error}</p>;
  else if (!list) body = <p className="hint pad">Asking {tv.name} for its stations…</p>;
  else if (list.kidsView) body = <Empty title="No radio in kids mode" text={`${tv.name} is showing its kids view.`} />;
  else if (list.noRadio || !group) body = <Empty title={`No radio on ${tv.name}`} text="Its stations come with the Lumen skin's radio list, once it is set up on that box." />;
  else
    body = (
      <ul className="radio-grid">
        {shown.map((s) => {
          const on = now?.playing && now.station === s.name;
          return (
            <li key={`${group!.label}\n${s.number}\n${s.name}`}>
              <button className={`radio-station${on ? ' is-on' : ''}`} aria-current={on || undefined} onClick={() => void play(s)} title={`Play ${s.name} on ${tv.name}`}>
                <ChannelLogo ch={{ name: s.name, logo: s.logo ?? '' }} />
                <span className="radio-name">
                  <span className="radio-num">{s.number}</span>
                  {s.name}
                </span>
              </button>
              {favs && (
                <button
                  className={`radio-star${favs.includes(s.name) ? ' is-on' : ''}`}
                  aria-pressed={favs.includes(s.name)}
                  aria-label={`${s.name}: favourite`}
                  disabled={starring}
                  onClick={() => void star(s)}
                >
                  <IconStar size={20} filled={favs.includes(s.name)} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    );

  return (
    <div className="scroller radio">
      <header className="page-head">
        <div className="head-row">
          <h1>Radio</h1>
          <ProfileBadge />
        </div>
        {list && groups.length > 1 && !list.kidsView && (
          <div className="chips" role="radiogroup" aria-label="Stations">
            {groups.map((g) => (
              <button key={g.label} ref={g === group ? chosen : undefined} className="chip" role="radio" aria-checked={g === group} aria-selected={g === group} onClick={() => pick(g.label)}>
                {groupName(g)}
                <span className="chip-count">{g.stations.length}</span>
              </button>
            ))}
          </div>
        )}
      </header>
      {now?.playing && list && !list.kidsView && (
        <section className="radio-now" aria-live="polite">
          <IconRadio size={22} />
          <div>
            <p className="np-label">On {tv?.name ?? 'the TV'}</p>
            <h2>{now.station ?? 'Radio'}</h2>
            {now.now && <p className="radio-song">{now.now}</p>}
          </div>
        </section>
      )}
      {body}
    </div>
  );
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="empty">
      <IconRadio size={40} />
      <h2>{title}</h2>
      <p>{text}</p>
    </div>
  );
}
