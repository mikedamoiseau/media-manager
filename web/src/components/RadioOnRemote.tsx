import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { api } from '../api.ts';
import { toast, tvChoice } from '../store.ts';
import { groupName, playLabel, radioGroups, readRadioGroup, zapStations, type RadioList, type RadioNow, type RadioStation } from '../radio.ts';
import { zapTarget } from '../liveTv.ts';
import { ChannelLogo } from './LiveTv.tsx';
import { IconMinus, IconPlus } from './icons.tsx';

/** Taps on − and + add up: the TV is told this long after the last one. */
const ZAP_WAIT_MS = 700;
/** A station just asked for is counted from until the TV reports it, or this long (a station may take 10 s and more to open). */
const ASKED_MS = 20_000;
/** A station still opening when the server stopped waiting for Kodi (10 s) is asked about this long after. */
const PLAY_CHECK_MS = 10_000;

/** The TV's radio stations while one plays (for its logo and the station row); null until read, or when it can't be. */
export function useRadioList(tvId: string | undefined, on: boolean): RadioList | null {
  const [list, setList] = useState<RadioList | null>(null);
  useEffect(() => {
    setList(null);
    if (!on) return;
    let gone = false;
    api.get<RadioList>('/api/radio').then(
      (r) => !gone && setList(r),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [tvId, on]);
  return list;
}

const logoOf = (list: RadioList | null, station: string) => list?.groups.find((g) => g.all)?.stations.find((s) => s.name === station)?.logo ?? null;

/** The Remote's card while a radio station plays: its logo and name, what it plays, and the way back to the stations. */
export function RadioCard({ station, now, list }: { station: string; now: string | null; list: RadioList | null }) {
  const [, go] = useLocation();
  return (
    <>
      <p className="np-label np-channel">
        <ChannelLogo key={station} ch={{ name: station, logo: logoOf(list, station) ?? '' }} />
        Radio
      </p>
      <h2 className="np-title">{station}</h2>
      {now && <p className="radio-song">{now}</p>}
      <button className="btn np-stations" onClick={() => go('/radio')}>
        Stations
      </button>
    </>
  );
}

/** Taps not yet sent, dropped when Stop is pressed: the station row would start one again. */
const pendingZaps = new Set<() => void>();
export function cancelRadioZap(): void {
  for (const cancel of pendingZaps) cancel();
}

const keyOf = (s: RadioStation) => `${s.number}\n${s.name}`;

/**
 * − and + through the stations of this device's Radio filter when the playing one is in it, else through All. Taps
 * add up, the row shows where they lead, and the TV opens the station once, after the last, in that group.
 */
export function RadioZap({ station, list, tvName }: { station: string; list: RadioList; tvName?: string }) {
  const groups = radioGroups(list);
  const group = zapStations(groups, readRadioGroup(), station);
  // Stations by number and name: two may share a name.
  const keyed = (group?.stations ?? []).map((s) => ({ ...s, key: keyOf(s) }));
  const [to, setTo] = useState<RadioStation | null>(null);
  const toRef = useRef<RadioStation | null>(null);
  const asked = useRef<{ station: RadioStation; at: number } | null>(null);
  const timer = useRef(0);
  const check = useRef(0);
  useEffect(() => {
    const cancel = () => {
      clearTimeout(timer.current);
      toRef.current = null;
      setTo(null);
    };
    pendingZaps.add(cancel);
    return () => {
      pendingZaps.delete(cancel);
      clearTimeout(timer.current);
      clearTimeout(check.current);
    };
  }, []);
  // The TV plays the station asked for: counted from what it plays again (its own keys may move on).
  useEffect(() => {
    if (asked.current?.station.name === station) asked.current = null;
  }, [station]);

  // Taps right after a switch count from the station asked for, not the one the TV still plays.
  const a = asked.current;
  const playingNow = keyed.find((s) => s.name === station);
  const from = a && Date.now() - a.at < ASKED_MS ? keyOf(a.station) : playingNow?.key;

  const tap = (step: 1 | -1) => {
    const at = toRef.current ? keyOf(toRef.current) : from;
    const next = group && at !== undefined ? zapTarget(keyed, at, step) : null;
    if (!next || !group) return;
    const onTv = tvChoice.get();
    toRef.current = next;
    setTo(next);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      toRef.current = null;
      setTo(null);
      // All the way round: already there. Another TV taken meanwhile: the taps were for the first.
      if (next.key === from || tvChoice.get() !== onTv) return;
      const mine = { station: next, at: Date.now() };
      asked.current = mine;
      const still = () => asked.current === mine && tvChoice.get() === onTv;
      api.post<{ starting?: boolean }>('/api/radio/play', { name: next.name, number: next.number, group: playLabel(groups, group) }).then(
        (r) => {
          toast(`Starting ${next.name} on ${tvName ?? 'the TV'}`);
          // Still opening when Kodi stopped waiting: whether it plays, asked later, unless it showed playing meanwhile.
          if (!r.starting) return;
          clearTimeout(check.current);
          check.current = window.setTimeout(() => {
            if (!still()) return;
            api.get<RadioNow>('/api/radio/now').then(
              (now) => still() && now.station !== next.name && toast(`${next.name} didn't start: its stream may be down`, 'error'),
              () => still() && toast(`Couldn't check whether ${next.name} started: ${tvName ?? 'the TV'} doesn't answer`, 'error'),
            );
          }, PLAY_CHECK_MS);
        },
        (e: Error) => {
          if (asked.current === mine) asked.current = null;
          toast(e.message, 'error');
        },
      );
    }, ZAP_WAIT_MS);
  };

  if (!group) return null;
  const shown = to ?? (a && Date.now() - a.at < ASKED_MS ? a.station : playingNow);
  return (
    <div className="zap" role="group" aria-label="Stations">
      <button className="round" onClick={() => tap(-1)} aria-label="Previous station">
        <IconMinus />
      </button>
      <div className={`zap-to${to ? ' is-pending' : ''}`} aria-live="polite">
        <span className="zap-num">{shown?.number ?? ''}</span>
        <span className="zap-name">{shown?.name ?? station}</span>
        {!group.all && <span className="zap-on">{groupName(group)}</span>}
      </div>
      <button className="round" onClick={() => tap(1)} aria-label="Next station">
        <IconPlus />
      </button>
    </div>
  );
}
