import { useEffect, useRef } from 'react';
import { useLocation, useRoute } from 'wouter';
import { Library } from './components/Library.tsx';
import { DetailView } from './components/Detail.tsx';
import { FilmView } from './components/Film.tsx';
import { Review } from './components/Review.tsx';
import { Remote } from './components/Remote.tsx';
import { SettingsView } from './components/Settings.tsx';
import { LiveTv } from './components/LiveTv.tsx';
import { Radio } from './components/Radio.tsx';
import { TvBar } from './components/TvBar.tsx';
import { Toasts } from './components/Toasts.tsx';
import { KodiKeyboard } from './components/KodiKeyboard.tsx';
import { WhosWatching } from './components/WhosWatching.tsx';
import { KidsPlaying } from './components/Kids.tsx';
import { YearQuestion, YearStory } from './components/YearInFilm.tsx';
import { IconFilm, IconInbox, IconPlay, IconRadio, IconRemote, IconSettings, IconTv } from './components/icons.tsx';
import { useStore, status, online, profileChoice, useProfile, yearStore } from './store.ts';
import { rowOf } from './rows.ts';

type Tab = 'library' | 'live' | 'radio' | 'review' | 'remote' | 'settings';

const TABS: Array<{ key: Tab; path: string; label: string; Icon: typeof IconFilm }> = [
  { key: 'library', path: '/', label: 'Library', Icon: IconFilm },
  { key: 'live', path: '/live', label: 'Live TV', Icon: IconTv },
  { key: 'radio', path: '/radio', label: 'Radio', Icon: IconRadio },
  { key: 'review', path: '/review', label: 'To review', Icon: IconInbox },
  { key: 'remote', path: '/remote', label: 'Remote', Icon: IconRemote },
  { key: 'settings', path: '/settings', label: 'Settings', Icon: IconSettings },
];
// Kids mode: the library, the channels for kids and what plays, nothing else.
const KIDS_TABS: typeof TABS = [
  { key: 'library', path: '/', label: 'Library', Icon: IconFilm },
  { key: 'live', path: '/live', label: 'TV', Icon: IconTv },
  { key: 'remote', path: '/remote', label: 'Playing', Icon: IconPlay },
];

function tabFor(path: string): Tab | null {
  if (path.startsWith('/title/') || path.startsWith('/film/')) return null;
  return TABS.find((t) => t.path !== '/' && path.startsWith(t.path))?.key ?? 'library';
}

export function App() {
  const [location, navigate] = useLocation();
  const [, titleParams] = useRoute('/title/:id');
  const [, filmParams] = useRoute('/film/:id');
  const [onYear] = useRoute('/year');
  const params = titleParams ?? filmParams;
  const lastTab = useRef<Tab>('library');
  const current = tabFor(location);
  if (current) lastTab.current = current;
  const tab = current ?? lastTab.current;
  const st = useStore(status);
  const isOnline = useStore(online);
  const choice = useStore(profileChoice);
  const me = useProfile();
  const year = useStore(yearStore);
  const kids = !!me?.kids;
  const tabs = kids ? KIDS_TABS : TABS;
  const reviewCount = (st?.counts.unmatched ?? 0) + (st?.counts.pending ?? 0);

  const closeDetail = () => {
    if ((history.state as { fromApp?: boolean } | null)?.fromApp) history.back();
    else navigate((tabs.find((t) => t.key === lastTab.current) ?? tabs[0]!).path, { replace: true });
  };

  // Kids mode has its own live channels and library, without review, settings or off-NAS films.
  const offLimits =
    kids && (tab === 'review' || tab === 'radio' || tab === 'settings' || !!filmParams || location.startsWith('/set/') || (location.startsWith('/row/') && !rowOf(location, true)));
  useEffect(() => {
    if (offLimits) navigate('/', { replace: true });
  }, [offLimits]); // eslint-disable-line react-hooks/exhaustive-deps

  // No one picked on this device yet, or the one picked was removed: ask first.
  if (!choice || (st && !me)) {
    return (
      <>
        <WhosWatching />
        <Toasts />
      </>
    );
  }

  return (
    <div className={`app${kids ? ' is-kids' : ''}${tab === 'live' && !params ? ' on-live' : ''}`}>
      {!isOnline && <div className="offline">Reconnecting to the media server…</div>}
      <main className="pages" inert={!!params || onYear}>
        <section className="page" hidden={tab !== 'library'}>
          <Library active={tab === 'library' && !params} />
        </section>
        <section className="page" hidden={tab !== 'live'}>
          {/* A kids profile's channels are not the grown-ups': none of their guide stays when kids mode comes or goes. */}
          {tab === 'live' && <LiveTv key={kids ? 'kids' : 'all'} />}
        </section>
        <section className="page" hidden={tab !== 'radio'}>
          {tab === 'radio' && !kids && <Radio />}
        </section>
        <section className="page" hidden={tab !== 'review'}>
          {tab === 'review' && !kids && <Review />}
        </section>
        <section className="page" hidden={tab !== 'remote'}>
          {tab === 'remote' && (kids ? <KidsPlaying /> : <Remote />)}
        </section>
        <section className="page" hidden={tab !== 'settings'}>
          {tab === 'settings' && !kids && <SettingsView />}
        </section>
      </main>

      {titleParams && <DetailView key={`${titleParams.id}-${choice}`} id={Number(titleParams.id)} onClose={closeDetail} />}
      {filmParams && !kids && <FilmView key={filmParams.id} id={Number(filmParams.id)} onClose={closeDetail} />}

      <div className="chrome">
        <span className="wordmark"><IconPlay size={26} />Cinémathèque</span>
        <nav className="tabbar" aria-label="Sections">
          {tabs.map(({ key, path, label, Icon }) => (
            <button
              key={key}
              className="tab"
              aria-current={tab === key && !params ? 'page' : undefined}
              onClick={() => {
                if (tab === key && !params && location === path) {
                  // Second tap on the active tab scrolls back to the top, like iOS.
                  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
                  document.querySelector('.page:not([hidden]) .scroller')?.scrollTo({ top: 0, behavior: reduceMotion ? 'instant' : 'smooth' });
                } else navigate(path);
              }}
            >
              <Icon />
              <span>{label}</span>
              {key === 'review' && reviewCount > 0 && <b className="tab-badge">{reviewCount > 999 ? '999+' : reviewCount}</b>}
            </button>
          ))}
        </nav>
        {!kids && <TvBar onRemote={tab === 'remote' && !params} />}
      </div>
      {!kids && <KodiKeyboard />}
      {year && !year.asked && me && tab === 'library' && !params && !onYear && <YearQuestion year={year} me={me} />}
      {onYear && <YearStory onClose={closeDetail} />}
      <Toasts />
    </div>
  );
}
