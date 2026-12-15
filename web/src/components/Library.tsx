import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useLocation, useRoute } from 'wouter';
import { useStore, library, prefs, toast, loadLibrary, personRequest, profileChoice, useKids, yearStore } from '../store.ts';
import { ProfileBadge } from './WhosWatching.tsx';
import { YearCard } from './YearInFilm.tsx';
import {
  activeFilters, applyFilters, allGenres, groupCards, groupSets, isSet, setName, splitSet, displayTitle, formatDay, CATEGORIES, DECADES, DEFAULT_FILTERS, STATUSES,
  type Filters, type SortKey, type StatusKey,
} from '../search.ts';
import type { Entry, Film, Group, Person, SetGroup, SetPart, SoonEntry, Suggestion, TitleLang, Watching } from '../types.ts';
import { soonWhy } from '../series.ts';
import { api } from '../api.ts';
import { forProfile } from '../profiles.ts';
import { peopleTitles } from '../peopleTitles.ts';
import { Poster } from './Poster.tsx';
import { Sheet } from './Sheet.tsx';
import { IconSearch, IconClose, IconFilter, IconCheck, IconSets, IconBack, IconLeft, IconRight, IconBell, IconGrid, IconRows } from './icons.tsx';
import { useOpenTitle, useOpenSet, useOpenFilm, useOpenRow } from '../nav.ts';
import { rowOf, ROW_TITLES, type RowKey } from '../rows.ts';
import { PullToRefresh, serverRefresh } from './PullToRefresh.tsx';

function loadFilters(): Filters {
  try {
    return { ...DEFAULT_FILTERS, ...JSON.parse(sessionStorage.getItem('mm.filters') ?? '{}') };
  } catch {
    return DEFAULT_FILTERS;
  }
}

const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: 'added', label: 'Recently added' },
  { key: 'title', label: 'Title' },
  { key: 'year', label: 'Newest first' },
  { key: 'rating', label: 'Best rated' },
];

// A kid's titles are all on the NAS, matched or not, never hidden: the other choices would show nothing.
const KIDS_STATUSES = new Set<StatusKey>(['all', 'unwatched', 'progress']);

const QUALITIES = ['4K', 'HDR', '1080p', 'MULTI', 'VF', 'VOSTFR'];

/** wouter only applies decodeURI, which leaves "%3A" (Mission: Impossible) and "%2F" encoded. */
function decodeKey(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function yearSpan(list: Array<number | null>): string {
  const years = list.filter((y): y is number => !!y);
  if (!years.length) return '';
  const from = Math.min(...years);
  const to = Math.max(...years);
  return from === to ? String(from) : `${from}–${to}`;
}

export function Library({ active }: { active: boolean }) {
  const { items, loading, error, version } = useStore(library);
  // Someone else watching on this device: their rows.
  const who = useStore(profileChoice);
  const p = useStore(prefs);
  // Kids mode: nothing that leads past the kid's titles (films elsewhere or at the cinema, people, a set's other films).
  const kid = useKids();
  const { titleLang, showContinue, showSuggested } = p;
  const setsOn = p.groupSets && !kid;
  const showElsewhere = p.showElsewhere && !kid;
  const showCinema = p.showCinema && !kid;
  const showSoon = p.showSoon && !kid;
  const [chosen, setFilters] = useState<Filters>(loadFilters);
  // A grown-up's people and status filters wait for them, out of kids mode.
  const filters = useMemo(
    () => (kid ? { ...chosen, people: [], status: KIDS_STATUSES.has(chosen.status) ? chosen.status : 'all' } : chosen),
    [kid, chosen],
  );
  const [, setParams] = useRoute('/set/:key');
  const openSet = setParams ? decodeKey(setParams.key) : null;
  const [location] = useLocation();
  const openRow = rowOf(location, !!kid);
  const [showFilters, setShowFilters] = useState(false);
  const [gridOnly, setGridOnly] = useState(false);
  const categories = useRef<HTMLDivElement>(null);
  const deferred = useDeferredValue(filters);
  const scroller = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // The titles of each person in the filter (group keys), from the server.
  const people = useMemo(() => peopleTitles((name) => api.get<{ g: string[] }>(`/api/person?name=${encodeURIComponent(name)}`).then((r) => r.g)), []);
  const { keys: peopleKeys, error: peopleError } = useSyncExternalStore(people.subscribe, people.get);
  const person = useStore(personRequest);
  const year = useStore(yearStore);

  useEffect(() => {
    sessionStorage.setItem('mm.filters', JSON.stringify(chosen));
  }, [chosen]);

  useEffect(() => people.want(filters.people, version ?? ''), [people, filters.people, version, peopleError]);
  // A name tapped on a title's page: only their titles, whatever was filtered before.
  useEffect(() => {
    if (!person) return;
    setFilters((f) => ({ ...DEFAULT_FILTERS, sort: f.sort, people: [person] }));
    scroller.current?.scrollTo({ top: 0 });
    personRequest.set(null);
  }, [person]);

  const groups = useMemo(() => groupCards(items), [items]);
  const genres = useMemo(() => allGenres(groups), [groups]);
  const results = useMemo(() => applyFilters(groups, deferred, titleLang, peopleKeys), [groups, deferred, titleLang, peopleKeys]);
  const entries = useMemo(() => (setsOn ? groupSets(results, deferred) : results), [setsOn, results, deferred]);
  const [suggested, setSuggested] = useState<Suggestion[]>([]);
  const [watching, setWatching] = useState<Watching[]>([]);
  // These rows are the profile's: an answer that comes back after a switch is dropped.
  const loadWatching = () =>
    api.get<{ items: Watching[] }>('/api/continue').then(
      forProfile(profileChoice.get, (r) => setWatching(r.items)),
      () => setWatching([]),
    );
  const loadSuggestions = () =>
    api.get<{ suggestions: Suggestion[] }>('/api/suggestions').then(
      forProfile(profileChoice.get, (r) => setSuggested(r.suggestions)),
      () => setSuggested([]),
    );
  const [elsewhere, setElsewhere] = useState<Array<Film & { because: number }>>([]);
  const [cinema, setCinema] = useState<Array<Film & { soon: boolean }>>([]);
  const loadElsewhere = () =>
    api.get<{ films: typeof elsewhere }>('/api/elsewhere').then(
      forProfile(profileChoice.get, (r) => setElsewhere(r.films)),
      () => setElsewhere([]),
    );
  const loadCinema = () =>
    api.get<{ films: typeof cinema }>('/api/cinema').then(
      (r) => setCinema(r.films),
      () => setCinema([]),
    );
  const [soon, setSoon] = useState<SoonEntry[]>([]);
  const soonTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const soonOn = useRef(false);
  soonOn.current = showSoon && active;
  // The first time, TMDB's seasons and set lists come in the background (a couple of minutes): asked again until
  // they are in, while the row is on and the library shown.
  const loadSoon = (): Promise<void> =>
    api.get<{ entries: SoonEntry[]; running: boolean }>('/api/soon').then(
      (r) => {
        setSoon(r.entries);
        clearTimeout(soonTimer.current);
        if (r.running && soonOn.current) soonTimer.current = setTimeout(() => void loadSoon(), 5000);
      },
      () => setSoon([]),
    );
  useEffect(() => {
    if (!showSoon || !active) clearTimeout(soonTimer.current);
  }, [showSoon, active]);
  useEffect(() => () => clearTimeout(soonTimer.current), []);
  useEffect(() => {
    // Refetched on coming back to the library (after opening a title, playing, a trailer) and when
    // Kodi reports something newly watched (the library changes).
    if (!active) return;
    if (showContinue) void loadWatching();
    if (showSuggested) void loadSuggestions();
    if (showElsewhere) void loadElsewhere();
    if (showCinema) void loadCinema();
    if (showSoon) void loadSoon();
  }, [version, who, active, showContinue, showSuggested, showElsewhere, showCinema, showSoon]); // eslint-disable-line react-hooks/exhaustive-deps
  // Pull to refresh: new files on the NAS, what Kodi says was watched, then everything shown here.
  const refreshAll = async () => {
    await serverRefresh(() => api.post('/api/refresh'));
    await Promise.all([
      loadLibrary(),
      showContinue && loadWatching(),
      showSuggested && loadSuggestions(),
      showElsewhere && loadElsewhere(),
      showCinema && loadCinema(),
      showSoon && loadSoon(),
    ]);
  };
  const dismiss = (id: number) => {
    setWatching((list) => list.filter((w) => w.id !== id));
    api.post(`/api/continue/${id}/dismiss`).catch((e: Error) => {
      toast(e.message, 'error');
      void loadWatching();
    });
  };
  const groupOf = useMemo(() => {
    const m = new Map<number, Group>();
    for (const g of groups) for (const c of g.items) m.set(c.id, g);
    return m;
  }, [groups]);
  const inCategory = (g: Group) => deferred.cat === 'all' || g.main.c === deferred.cat;
  const filmsInView = deferred.cat === 'all' || deferred.cat === 'movies';
  const started = useMemo(
    () =>
      watching.flatMap((w) => {
        const g = groupOf.get(w.id);
        return g && inCategory(g) ? [{ w, g }] : [];
      }),
    [watching, groupOf, deferred.cat], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const shelf = useMemo(
    () =>
      suggested.flatMap((s) => {
        const g = groupOf.get(s.id);
        const seed = groupOf.get(s.because);
        return g && seed && inCategory(g) ? [{ s, g, seed }] : [];
      }),
    [suggested, groupOf, deferred.cat], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const elsewhereFilms = useMemo(
    () =>
      elsewhere.map((f) => {
        const seed = groupOf.get(f.because);
        const like = seed ? displayTitle(seed.main, titleLang).main : null;
        return { f, why: like ? `Like ${like}` : '' };
      }),
    [elsewhere, groupOf, titleLang],
  );
  // What is coming to cinemas is in Coming soon, where that row shows.
  const soonInView = showSoon && deferred.cat === 'all';
  const cinemaFilms = useMemo(
    () => cinema.filter((f) => !(f.soon && soonInView)).map((f) => ({ f, why: f.soon && f.date ? `Out ${formatDay(f.date)}` : 'In cinemas' })),
    [cinema, soonInView],
  );
  // A season's tile is its series' card in the library.
  const soonTiles = useMemo(
    () =>
      soon.flatMap((e) => {
        const g = e.kind === 'season' ? groupOf.get(e.itemId) : undefined;
        return e.kind === 'film' || g ? [{ e, g }] : [];
      }),
    [soon, groupOf],
  );
  const catCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    const base = applyFilters(groups, { ...deferred, cat: 'all' }, titleLang, peopleKeys);
    for (const g of base) counts[g.main.c] = (counts[g.main.c] ?? 0) + 1;
    counts.all = base.length;
    return counts;
  }, [groups, deferred, titleLang, peopleKeys]);

  const set = (patch: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    scroller.current?.scrollTo({ top: 0 });
  };
  const tags = activeFilters(filters);
  const resetFilters = () => set({ genres: [], decade: null, quality: [], status: 'all', people: [] });
  const browsing = !filters.q.trim() && tags.length === 0;
  const rows: RowKey[] = [];
  if (showContinue && started.length) rows.push('continue');
  if (showSuggested && shelf.length >= 3) rows.push('suggested');
  if (showElsewhere && filmsInView && elsewhere.length >= 3) rows.push('elsewhere');
  if (showCinema && filmsInView && cinemaFilms.length) rows.push('cinema');
  if (soonInView && soonTiles.length) rows.push('soon');
  const tilesFor = (row: RowKey, preview = false) => {
    if (row === 'continue') return started.map(({ w, g }) => <ContinueTile key={g.key} w={w} g={g} lang={titleLang} onDismiss={dismiss} />);
    if (row === 'suggested') return shelf.map(({ s, g, seed }) => <SuggestionTile key={g.key} s={s} g={g} seed={seed} lang={titleLang} />);
    if (row === 'soon') return (preview ? soonTiles.slice(0, 20) : soonTiles).map(({ e, g }) => <SoonTile key={soonKey(e)} e={e} g={g} lang={titleLang} />);
    return (row === 'elsewhere' ? elsewhereFilms : cinemaFilms).map(({ f, why }) => (
      <FilmTile key={f.id} f={f} why={why} lang={titleLang} notOnNas={row === 'elsewhere'} />
    ));
  };
  const titleCount = `${results.length.toLocaleString()} ${results.length === 1 ? 'title' : 'titles'}`;
  const peopleLoading = filters.people.some((n) => !peopleKeys.has(n));
  const togglePerson = (name: string) =>
    set({ people: filters.people.includes(name) ? filters.people.filter((x) => x !== name) : [...filters.people, name] });

  // Session restore and changing results can put the selected category outside the phone viewport.
  useLayoutEffect(() => {
    const row = categories.current;
    const selected = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!active || !row || !selected) return;
    const left = selected.offsetLeft;
    if (left < row.scrollLeft || left + selected.offsetWidth > row.scrollLeft + row.clientWidth) {
      row.scrollLeft = left - (row.clientWidth - selected.offsetWidth) / 2;
    }
  }, [active, filters.cat, catCounts, gridOnly]);

  // "/" focuses search on desktop.
  useEffect(() => {
    if (!active || openSet || openRow) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !document.querySelector('[aria-modal="true"]')
        && !document.activeElement?.matches('input, textarea, select, [contenteditable]')) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, openSet, openRow]);

  return (
    <>
      <div className="scroller library" ref={scroller} inert={!!openRow || !!openSet}>
        <header className="lib-head">
          <div className="lib-row">
            <h1>Library</h1>
            <div className="search">
              <IconSearch size={20} />
              <input
                ref={searchRef}
                type="search"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                spellCheck={false}
                placeholder="Title, actor, director, year…"
                value={filters.q}
                onChange={(e) => set({ q: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    if (filters.q) set({ q: '' });
                    else e.currentTarget.blur();
                  }
                }}
                aria-label="Search the library"
                aria-keyshortcuts="/"
              />
              {filters.q ? (
                <button className="icon-btn" onClick={() => {
                  set({ q: '' });
                  searchRef.current?.focus();
                }} aria-label="Clear search">
                  <IconClose size={18} />
                </button>
              ) : <kbd aria-hidden="true">/</kbd>}
            </div>
            <button
              className={`filter-btn${tags.length ? ' is-on' : ''}`}
              onClick={() => setShowFilters(true)}
              aria-label={`Filters${tags.length ? ` (${tags.length} on)` : ''}`}
              aria-haspopup="dialog"
            >
              <IconFilter />
              <span>Filters</span>
              {tags.length > 0 && <b>{tags.length}</b>}
            </button>
            <ProfileBadge />
          </div>
          <div className="lib-browse">
            <div className="categories" ref={categories} role="group" aria-label="Category">
              {CATEGORIES.filter((c) => c.key === 'all' || c.key === filters.cat || catCounts[c.key]).map((c) => (
                <button key={c.key} aria-pressed={filters.cat === c.key} onClick={() => set({ cat: c.key })}>
                  {c.label}
                  <span className="chip-count">{(catCounts[c.key] ?? 0).toLocaleString()}</span>
                </button>
              ))}
            </div>
            {browsing && (rows.length > 0 || year?.asked) && (
              <button
                className="view-toggle"
                onClick={() => {
                  setGridOnly(!gridOnly);
                  scroller.current?.scrollTo({ top: 0 });
                }}
                aria-label={gridOnly ? 'Show rows above the grid' : 'Show grid only'}
              >
                {gridOnly ? <IconRows size={18} /> : <IconGrid size={18} />}
                {gridOnly ? 'Rows' : 'Grid'}
              </button>
            )}
          </div>
          {tags.length > 0 && (
            <div className="chips active-filters" role="group" aria-label="Active filters">
              {tags.length > 1 && <button className="link-btn" onClick={resetFilters}>Clear filters</button>}
              {tags.map(({ key, label, remove }) => (
                <button key={key} className="chip" onClick={() => set(remove)} aria-label={`Remove filter ${label}`}>
                  {label}
                  <IconClose size={15} />
                </button>
              ))}
            </div>
          )}
        </header>

        {browsing && !gridOnly && (
          <>
            {year?.asked && <YearCard year={year} />}
            {rows.map((row) => <Shelf key={row} row={row}>{tilesFor(row, true)}</Shelf>)}
          </>
        )}

        {error && !items.length ? (
          <div className="empty">
            <h2>Can't load the library</h2>
            <p>{error}</p>
            <button className="btn" onClick={() => void loadLibrary()}>Try again</button>
          </div>
        ) : loading && !items.length ? (
          <div className="loading-grid" role="status">
            <span className="sr-only">Loading your library…</span>
            {Array.from({ length: 12 }, (_, i) => <div className="poster" key={i} />)}
          </div>
        ) : peopleLoading ? (
          <div className="empty">
            {peopleError ? (
              <>
                <h2>Can't find their titles</h2>
                <p>{peopleError}</p>
                <button className="btn" onClick={() => people.retry()}>
                  Try again
                </button>
              </>
            ) : (
              <p>Finding their titles…</p>
            )}
          </div>
        ) : !items.length && browsing ? (
          <div className="empty">
            <h2>No titles yet</h2>
            <p>{kid ? 'Ask a grown-up to add titles for you.' : 'Check the media folder and scan the NAS in Settings.'}</p>
          </div>
        ) : results.length === 0 ? (
          <div className="empty">
            <h2>Nothing matches</h2>
            <p>{filters.q ? `No results for “${filters.q}” in this selection.` : 'Try another category or remove a filter.'}</p>
            {filters.cat !== 'all' && catCounts.all > 0 && (
              <button className="btn primary" onClick={() => set({ cat: 'all' })}>Search all categories ({catCounts.all.toLocaleString()})</button>
            )}
            <button className="btn" onClick={() => set({ ...DEFAULT_FILTERS, sort: filters.sort })}>
              Clear search and filters
            </button>
          </div>
        ) : (
          <>
            <div className="result-line">
              <span role="status">{titleCount}</span>
              {!kid && (
                <button
                  className="chip sets-toggle"
                  aria-pressed={setsOn}
                  onClick={() => prefs.set({ ...p, groupSets: !setsOn })}
                >
                  <IconSets size={16} /> Group sets
                </button>
              )}
              <label className="sort">
                <span className="sr-only">Sort by</span>
                <select value={filters.sort} onChange={(e) => setFilters({ ...chosen, sort: e.target.value as SortKey })}>
                  {SORTS.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <Grid entries={entries} scroller={scroller} />
          </>
        )}

        {showFilters && (
          <Sheet
            title="Filters"
            onClose={() => setShowFilters(false)}
            footer={
              <>
                <button className="btn ghost" onClick={resetFilters} disabled={!tags.length}>Reset filters</button>
                <button className="btn primary" onClick={() => setShowFilters(false)} aria-live="polite">
                  {peopleLoading ? 'Done' : `Show ${titleCount}`}
                </button>
              </>
            }
          >
            <h3 className="field-label">Show</h3>
            <div className="chips wrap">
              {STATUSES.filter((s) => !kid || KIDS_STATUSES.has(s.key)).map((s) => (
                <button key={s.key} className="chip" aria-pressed={filters.status === s.key} onClick={() => set({ status: s.key })}>
                  {s.label}
                </button>
              ))}
            </div>
            <h3 className="field-label">Decade</h3>
            <div className="chips wrap">
              {DECADES.map((d) => (
                <button key={d.key} className="chip" aria-pressed={filters.decade === d.key} onClick={() => set({ decade: filters.decade === d.key ? null : d.key })}>
                  {d.label}
                </button>
              ))}
            </div>
            <h3 className="field-label">Quality and language</h3>
            <div className="chips wrap">
              {QUALITIES.map((q) => (
                <button
                  key={q}
                  className="chip"
                  aria-pressed={filters.quality.includes(q)}
                  onClick={() => set({ quality: filters.quality.includes(q) ? filters.quality.filter((x) => x !== q) : [...filters.quality, q] })}
                >
                  {q}
                </button>
              ))}
            </div>
            <h3 className="field-label">Genres</h3>
            <div className="chips wrap">
              {genres.map((g) => (
                <button
                  key={g}
                  className="chip"
                  aria-pressed={filters.genres.includes(g)}
                  onClick={() => set({ genres: filters.genres.includes(g) ? filters.genres.filter((x) => x !== g) : [...filters.genres, g] })}
                >
                  {g}
                </button>
              ))}
            </div>
            {!kid && <PeoplePicker chosen={filters.people} onToggle={togglePerson} version={version} />}
          </Sheet>
        )}
      </div>
      <PullToRefresh scroller={scroller} onRefresh={refreshAll} />
      {/* A sibling of the library scroller, so the grid underneath keeps its scroll position. */}
      {openSet && <SetView key={openSet} name={openSet} results={results} groups={groups} />}
      {openRow && <RowView key={openRow} row={openRow}>{tilesFor(openRow)}</RowView>}
    </>
  );
}

/** The Filters' actors and directors: those with the most titles, or those whose name you type. */
function PeoplePicker({ chosen, onToggle, version }: { chosen: string[]; onToggle: (name: string) => void; version: string | null }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Person[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Again when the library changes: new people, new counts.
  useEffect(() => {
    let stale = false;
    const t = setTimeout(
      () =>
        api.get<{ people: Person[] }>(`/api/people?q=${encodeURIComponent(q)}`).then(
          (r) => {
            if (stale) return;
            setFound(r.people);
            setError(null);
          },
          (e: Error) => {
            if (stale) return;
            setFound(null);
            setError(e.message);
          },
        ),
      q ? 150 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [q, version, attempt]);
  const others = (found ?? []).filter((p) => !chosen.includes(p.name));

  return (
    <>
      <h3 className="field-label">Actors and directors</h3>
      <div className="search people-search">
        <IconSearch size={18} />
        <input
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          placeholder="Find an actor or director"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Find an actor or director"
        />
      </div>
      <div className="chips wrap">
        {chosen.map((n) => (
          <button key={n} className="chip" aria-pressed="true" onClick={() => onToggle(n)}>
            {n}
          </button>
        ))}
        {others.map((p) => (
          <button key={p.name} className="chip" aria-pressed="false" onClick={() => onToggle(p.name)}>
            {p.name}
            <span className="chip-count">{p.n}</span>
          </button>
        ))}
      </div>
      {error ? (
        <p className="muted small">
          Can't load actors and directors: {error}{' '}
          <button className="link-btn" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </p>
      ) : (
        found && !found.length && q && <p className="muted small">No one called “{q}” in the library.</p>
      )}
    </>
  );
}

/** A page over the library (a film set, a row's titles): Back or Escape returns to the library as it was. */
function LibraryPage({ title, meta, children }: { title: string; meta: string; children: React.ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [, navigate] = useLocation();
  const close = () => {
    if ((history.state as { fromApp?: boolean } | null)?.fromApp) history.back();
    else navigate('/', { replace: true });
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    scroller.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[aria-modal="true"]')) closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="scroller set-view" ref={scroller} tabIndex={-1} aria-label={title}>
      <header className="set-head">
        <button className="icon-btn" onClick={close} aria-label="Back to the library">
          <IconBack />
        </button>
        <div className="set-head-text">
          <h1 className="set-title">{title}</h1>
          <p className="set-meta">{meta}</p>
        </div>
      </header>
      {children}
    </div>
  );
}

/** All the titles of a row above the library, as a grid. */
function RowView({ row, children }: { row: RowKey; children: React.ReactNode[] }) {
  const n = children.length;
  const noun = row === 'elsewhere' || row === 'cinema' ? (n === 1 ? 'film' : 'films') : n === 1 ? 'title' : 'titles';
  return (
    <LibraryPage title={ROW_TITLES[row]} meta={`${n} ${noun}`}>
      {n ? <div className="set-grid">{children}</div> : <p className="set-note">Nothing here right now.</p>}
    </LibraryPage>
  );
}

function SetView({ name, results, groups }: { name: string; results: Group[]; groups: Group[] }) {
  const { titleLang } = useStore(prefs);
  const openTitle = useOpenTitle();
  const [parts, setParts] = useState<SetPart[] | null>(null);
  const [partsError, setPartsError] = useState(false);

  useEffect(() => {
    api.get<{ parts: SetPart[] }>(`/api/set?name=${encodeURIComponent(name)}`).then(
      (r) => setParts(r.parts),
      () => setPartsError(true),
    );
  }, [name]);

  const { available, missing, onNas, released } = useMemo(() => splitSet(name, parts ?? [], results, groups), [name, parts, results, groups]);
  // The whole set's range when TMDB knows it, not just the films on the NAS.
  const span = yearSpan(parts?.length ? parts.map((p) => (p.date ? Number(p.date.slice(0, 4)) : null)) : available.map((g) => g.main.y));
  const count = released > 0 ? `${onNas} of ${released} films on the NAS` : `${available.length} ${available.length === 1 ? 'film' : 'films'}`;
  return (
    <LibraryPage title={setName(name)} meta={span ? `${count}, ${span}` : count}>
      {missing.length > 0 && <h2 className="set-section">On the NAS</h2>}
      {available.length ? (
        <div className="set-grid">
          {available.map((g) => (
            <TitleTile key={g.key} g={g} lang={titleLang} onOpen={openTitle} />
          ))}
        </div>
      ) : (
        <p className="set-note">None of these films is on the NAS.</p>
      )}
      {!parts && !partsError && <p className="set-note">Looking up the rest of the set…</p>}
      {partsError && <p className="set-note">Couldn't get the full set from TMDB.</p>}
      {missing.length > 0 && (
        <>
          <h2 className="set-section">
            Missing <span className="chip-count">{missing.length}</span>
          </h2>
          <div className="set-grid">
            {missing.map(({ part, group }) =>
              group ? <TitleTile key={part.id} g={group} lang={titleLang} onOpen={openTitle} /> : <MissingTile key={part.id} part={part} lang={titleLang} />,
            )}
          </div>
        </>
      )}
    </LibraryPage>
  );
}

/** "S1 E5", or what there is of it. */
function episodeLabel(e: NonNullable<Watching['episode']>): string {
  if (e.season != null && e.episode != null) return `S${e.season} E${e.episode}`;
  return e.episode != null ? `E${e.episode}` : (e.title ?? 'Next episode');
}

/** Swipe a row, page through it with a mouse, or open every title as a grid. */
function Shelf({ row, children }: { row: RowKey; children: React.ReactNode[] }) {
  const openRow = useOpenRow();
  const heading = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ prev: false, next: false });
  useLayoutEffect(() => {
    const el = strip.current!;
    const update = () => {
      const prev = el.scrollLeft > 1;
      const next = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;
      setEdges((old) => old.prev === prev && old.next === next ? old : { prev, next });
    };
    const resize = new ResizeObserver(([entry]) => {
      // Wide screens have paging arrows, so fit a whole number of posters between them.
      el.style.setProperty('--per-page', String(Math.max(1, Math.round(entry.contentRect.width / 152))));
      update();
    });
    // The heading gives us the available width without observing the height we just changed.
    resize.observe(heading.current!);
    el.addEventListener('scroll', update);
    update();
    return () => {
      resize.disconnect();
      el.removeEventListener('scroll', update);
    };
  }, [children.length]);

  const move = (direction: number) => {
    const el = strip.current!;
    const [first, second] = el.children;
    if (!first || !second) return;
    const step = second.getBoundingClientRect().left - first.getBoundingClientRect().left;
    const page = Math.max(1, Math.round((el.clientWidth - 2 * parseFloat(getComputedStyle(el).paddingLeft)) / step));
    el.scrollBy({ left: direction * step * page });
  };

  return (
    <section className="shelf" aria-labelledby={`${row}-title`}>
      <div className="shelf-head" ref={heading}>
        <h2 id={`${row}-title`}>
          <button className="shelf-more" onClick={() => openRow(row)}>
            {ROW_TITLES[row]}
            <span className="see-all">See all <IconRight size={16} /></span>
          </button>
        </h2>
        {(edges.prev || edges.next) && (
          <div className="shelf-arrows">
            <button className="icon-btn" aria-label={`Previous titles in ${ROW_TITLES[row]}`} disabled={!edges.prev} onClick={() => move(-1)}><IconLeft size={18} /></button>
            <button className="icon-btn" aria-label={`Next titles in ${ROW_TITLES[row]}`} disabled={!edges.next} onClick={() => move(1)}><IconRight size={18} /></button>
          </div>
        )}
      </div>
      <div className="shelf-row" ref={strip}>{children}</div>
    </section>
  );
}

function ContinueTile({ w, g, lang, onDismiss }: { w: Watching; g: Group; lang: TitleLang; onDismiss: (id: number) => void }) {
  const openTitle = useOpenTitle();
  const t = displayTitle(g.main, lang);
  const pct = Math.round(w.fraction * 100);
  // A series' bar is the share of its episodes watched.
  const bar = w.seen ? Math.round((w.seen.watched / Math.max(1, w.seen.total)) * 100) : pct;
  const why = !w.episode
    ? `${pct}% ${w.where === 'tv' ? 'on the TV' : 'in VLC'}`
    : w.fraction > 0
      ? `${episodeLabel(w.episode)} at ${pct}%`
      : `Next: ${episodeLabel(w.episode)}`;
  return (
    <div className="shelf-item">
      <button className="tile shelf-tile" onClick={() => openTitle(w.id)}>
        <Poster src={g.main.p} title={t.main} year={g.main.y} />
        <span className="tile-bar" aria-hidden="true">
          <span>
            <i style={{ width: `${bar}%` }} />
          </span>
        </span>
        <span className="tile-title">{t.main}</span>
        <span className="tile-meta">
          <span className="shelf-why">{why}</span>
        </span>
      </button>
      <button className="tile-remove" onClick={() => onDismiss(w.id)} aria-label={`Remove ${t.main} from Continue watching`}>
        <IconClose size={14} />
      </button>
    </div>
  );
}

function SuggestionTile({ s, g, seed, lang }: { s: Suggestion; g: Group; seed: Group; lang: TitleLang }) {
  const openTitle = useOpenTitle();
  const t = displayTitle(g.main, lang);
  const seedTitle = displayTitle(seed.main, lang).main;
  // "Dragons, like Dragons": the year tells the 2010 film from the 2025 one you watched.
  const like = seedTitle === t.main && seed.main.y ? `${seedTitle} (${seed.main.y})` : seedTitle;
  const why = s.kind === 'next' && g.main.k ? `Next in ${setName(g.main.k)}` : `Like ${like}`;
  return (
    <button className="tile shelf-tile" onClick={() => openTitle(g.main.id)}>
      <Poster src={g.main.p} title={t.main} year={g.main.y} />
      <span className="tile-title">{t.main}</span>
      <span className="tile-meta">
        <span className="shelf-why">{why}</span>
      </span>
    </button>
  );
}

function FilmTile({ f, why, lang, notOnNas }: { f: Film; why: string; lang: TitleLang; notOnNas: boolean }) {
  const openFilm = useOpenFilm();
  const t = displayTitle(f, lang);
  return (
    <button className={`tile shelf-tile${notOnNas ? ' is-elsewhere' : ''}`} onClick={() => openFilm(f.id)}>
      <Poster src={f.poster} title={t.main} year={f.date ? Number(f.date.slice(0, 4)) : null} />
      {notOnNas && <span className="tile-flag is-plain">Not on NAS</span>}
      <span className="tile-title">{t.main}</span>
      <span className="tile-meta">
        <span className="shelf-why">{why}</span>
      </span>
    </button>
  );
}

const soonKey = (e: SoonEntry) => (e.kind === 'season' ? `s${e.tmdbId}` : `f${e.film.id}`);

/** A season opens its series' page; a film its own page, with a bell when you asked to be reminded. */
function SoonTile({ e, g, lang }: { e: SoonEntry; g?: Group; lang: TitleLang }) {
  const openTitle = useOpenTitle();
  const openFilm = useOpenFilm();
  if (e.kind === 'season') {
    const t = displayTitle(g!.main, lang);
    return (
      <button className="tile shelf-tile" onClick={() => openTitle(e.itemId)}>
        <Poster src={g!.main.p} title={t.main} year={g!.main.y} />
        <span className="tile-title">{t.main}</span>
        <span className="tile-meta">
          <span className="shelf-why">{soonWhy(e)}</span>
        </span>
      </button>
    );
  }
  const t = displayTitle(e.film, lang);
  return (
    <button className="tile shelf-tile" onClick={() => openFilm(e.film.id)}>
      <Poster src={e.film.poster} title={t.main} year={e.date ? Number(e.date.slice(0, 4)) : null} />
      {e.reminder && (
        <span className="tile-flag is-plain" aria-label="Reminder set">
          <IconBell size={14} />
        </span>
      )}
      <span className="tile-title">{t.main}</span>
      <span className="tile-meta">
        <span className="shelf-why">{soonWhy(e)}</span>
      </span>
    </button>
  );
}

/** A film of the set that is not in the library at all: shown greyed, nothing to open. */
export function MissingTile({ part, lang }: { part: SetPart; lang: TitleLang }) {
  const t = displayTitle(part, lang);
  const year = part.date ? Number(part.date.slice(0, 4)) : null;
  const out = part.date !== null && part.date <= new Date().toISOString().slice(0, 10);
  return (
    <div className="tile is-missing">
      <Poster src={part.poster} title={t.main} year={year} />
      <span className="tile-title">{t.main}</span>
      <span className="tile-meta">{out ? year : 'Not out yet'}</span>
    </div>
  );
}

function Grid({ entries, scroller }: { entries: Entry[]; scroller: React.RefObject<HTMLDivElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [offset, setOffset] = useState(0);
  const { titleLang } = useStore(prefs);
  const openTitle = useOpenTitle();
  const openSet = useOpenSet();

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setWidth(el.clientWidth);
      setOffset(el.offsetTop);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Content above the grid can change without resizing it (the suggestions row arriving).
  useLayoutEffect(() => {
    const top = ref.current?.offsetTop;
    if (top !== undefined && top !== offset) setOffset(top);
  });

  const gap = width < 600 ? 10 : 16;
  const minCol = width < 600 ? 100 : 152;
  const cols = Math.max(3, Math.floor((width + gap) / (minCol + gap)));
  const colW = width ? (width - gap * (cols - 1)) / cols : 0;
  // Poster (2:3) + caption with two title lines and a meta line.
  const rowH = Math.ceil(colW * 1.5 + (width < 600 ? 64 : 70) + gap);
  const rows = Math.ceil(entries.length / cols);

  const virt = useVirtualizer({
    count: rows,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowH,
    overscan: 3,
    scrollMargin: offset,
  });
  useEffect(() => virt.measure(), [rowH, virt]);

  return (
    <div ref={ref} className="grid" style={{ height: rows * rowH }}>
      {width > 0 &&
        virt.getVirtualItems().map((row) => (
          <div
            key={row.key}
            className="grid-row"
            style={{ transform: `translateY(${row.start - offset}px)`, gridTemplateColumns: `repeat(${cols}, 1fr)`, gap, height: rowH - gap }}
          >
            {entries.slice(row.index * cols, row.index * cols + cols).map((g) => {
              if (isSet(g)) return <SetTile key={`set:${g.key}`} set={g} onOpen={() => openSet(g.key)} />;
              return <TitleTile key={g.key} g={g} lang={titleLang} onOpen={openTitle} />;
            })}
          </div>
        ))}
    </div>
  );
}

export function TitleTile({ g, lang, onOpen, current }: { g: Group; lang: TitleLang; onOpen: (id: number) => void; current?: boolean }) {
  const c = g.main;
  const t = displayTitle(c, lang);
  const present = g.items.some((i) => i.pr);
  const needsMatch = present && g.items.some((i) => i.pr && (i.m === 'unmatched' || i.m === 'pending'));
  return (
    <button
      className={`tile${present ? '' : ' is-missing'}${current ? ' is-current' : ''}`}
      aria-current={current || undefined}
      onClick={() => !current && onOpen(c.id)}
    >
      <Poster src={c.p} title={t.main} year={c.y} />
      {g.items.some((i) => i.w) && (
        <span className="tile-watched" aria-label="Watched">
          <IconCheck size={13} strokeWidth={3} />
        </span>
      )}
      {needsMatch && <span className="tile-flag">Needs a match</span>}
      {g.items.some((i) => i.rs) && (
        <span className="tile-progress">
          <span>In progress</span>
        </span>
      )}
      <span className="tile-title">{t.main}</span>
      <span className="tile-meta">
        {c.y ?? ''}
        {g.items.length > 1 && <span className="tile-copies">{g.items.length} copies</span>}
        {c.q.includes('4K') && <span className="tile-q">4K</span>}
      </span>
    </button>
  );
}

/** Box-set tile: the first film's poster with sleeves peeking above it. */
function SetTile({ set, onOpen }: { set: SetGroup; onOpen: () => void }) {
  const first = set.members[0]!.main;
  const present = set.members.some((g) => g.items.some((i) => i.pr));
  const n = set.members.length;
  return (
    <button className={`tile is-set${present ? '' : ' is-missing'}`} onClick={onOpen} aria-label={`${set.name}, set of ${n} films`}>
      <Poster src={first.p} title={set.name} year={first.y} />
      {set.members.every((g) => g.items.some((i) => i.w)) && (
        <span className="tile-watched" aria-label="All watched">
          <IconCheck size={13} strokeWidth={3} />
        </span>
      )}
      <span className="tile-title">{set.name}</span>
      {/* The year range would not fit next to the count on a phone; the set page shows it. */}
      <span className="tile-meta">
        <span className="tile-copies">{n} films</span>
      </span>
    </button>
  );
}
