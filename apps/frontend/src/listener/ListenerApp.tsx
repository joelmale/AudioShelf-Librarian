import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, Headphones, RefreshCw, SlidersHorizontal, ThumbsDown, ThumbsUp } from 'lucide-react';
import { ChipInput, appendChipTerm, appendChipTerms } from './ChipInput.js';
import { HistorySchedule, type SyncSchedule } from './HistorySchedule.js';
import { HistoryPreview, type HistoryReview } from './HistoryPreview.js';
import { ListenerDesk } from './ListenerDesk.js';
import './listener.css';

type Edition = { language?: string | null; abridged?: boolean | null };
type Preferences = Edition & {
  genres: string[]; authors: string[]; avoid: string[]; hideFinished: boolean;
  narrators?: string[]; avoidNarrators?: string[];
};
type Book = Edition & {
  id: string; title: string; author: string | null; genres: string[];
  narrators?: string[]; series?: string | null; seriesSequence?: number | null;
  saved: boolean; fromScout: boolean; verdict: 'accepted' | 'rejected' | null; finished: boolean; progress: number;
};
type Shelf = {
  schedule?: SyncSchedule;
  binding: string; username: string; preferences: Preferences; syncedAt: number | null;
  sync: { matched: number; unmatched: number };
  taste: {
    available: boolean; minimum: number; positives: number; modes: number; finished: number;
    liked: number; fromListening: number;
  };
  slateId: string;
  books: Book[]; recommendations: { id: string; reason: string }[];
  nextInSeries?: string[];
  scoutLanguages?: string[];
};

function readEdition(data: FormData) {
  const language = String(data.get('language') ?? '') || null;
  const abridged = data.get('abridged');
  return { language, abridged: abridged === 'true' ? true : abridged === 'false' ? false : null };
}

function EditionFields({ languages, initial, onChange }: {
  languages: readonly string[]; initial?: Edition; onChange?: (edition: Edition) => void;
}) {
  const options = [...new Set(initial?.language ? [...languages, initial.language] : languages)]
    .sort((a, b) => a.localeCompare(b));
  return <div className="ls-edition-fields">
    <label>Language
      <select name="language" defaultValue={initial?.language ?? ''}
        onChange={event => onChange?.({ language: event.target.value || null })}>
        <option value="">Any language</option>
        {options.map(language => <option key={language}>{language}</option>)}
      </select>
    </label>
    <label>Edition
      <select name="abridged" defaultValue={initial?.abridged == null ? '' : String(initial.abridged)}
        onChange={event => onChange?.({
          abridged: event.target.value === 'true' ? true : event.target.value === 'false' ? false : null,
        })}>
        <option value="">Any edition</option>
        <option value="false">Unabridged</option>
        <option value="true">Abridged</option>
      </select>
    </label>
  </div>;
}

function editionDescription({ language, abridged }: Edition) {
  return [language, abridged == null ? null : abridged ? 'Abridged' : 'Unabridged'].filter(Boolean).join(' · ');
}

function post(path: string, body: object, binding?: string) {
  return fetch('/api/listener/' + path, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-Audioshelf-Listener': '1',
      ...(binding ? { 'X-Listener-Binding': binding } : {}) },
    body: JSON.stringify(body),
  });
}

function PreferencesForm({
  initial,
  libraryGenres,
  libraryAuthors,
  libraryNarrators,
  libraryLanguages,
  save,
}: {
  initial: Preferences;
  libraryGenres: readonly string[];
  libraryAuthors: readonly string[];
  libraryNarrators: readonly string[];
  libraryLanguages: readonly string[];
  save: (p: Preferences) => void;
}) {
  const [genres, setGenres] = useState<string[]>(initial.genres);
  const [authors, setAuthors] = useState<string[]>(initial.authors);
  const [avoid, setAvoid] = useState<string[]>(initial.avoid);
  const [narrators, setNarrators] = useState<string[]>(initial.narrators ?? []);
  const [avoidNarrators, setAvoidNarrators] = useState<string[]>(initial.avoidNarrators ?? []);

  return <form className="ls-panel ls-form" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const merge = (current: string[], name: string) =>
      appendChipTerms(current, String(data.get(name) ?? '')).values;
    save({
      ...readEdition(data),
      genres: merge(genres, 'genres'),
      authors: merge(authors, 'authors'),
      avoid: merge(avoid, 'avoid'),
      narrators: appendChipTerm(narrators, String(data.get('narrators') ?? '')).values,
      avoidNarrators: appendChipTerm(avoidNarrators, String(data.get('avoidNarrators') ?? '')).values,
      hideFinished: data.has('hide'),
    });
  }}>
    <h2>Listening preferences</h2>
    <p>Press Enter to add a label. You can also separate genres and authors with commas. Common genre names like Sci-Fi or Scary match automatically.</p>
    <ChipInput
      name="genres"
      label="Favorite genres"
      values={genres}
      onChange={setGenres}
      suggestions={libraryGenres}
      libraryGenres={libraryGenres}
      normalizeGenre
      placeholder="Mystery, Fantasy"
    />
    <ChipInput
      name="authors"
      label="Favorite authors"
      values={authors}
      onChange={setAuthors}
      suggestions={libraryAuthors}
      placeholder="Ursula K. Le Guin"
    />
    <ChipInput
      name="avoid"
      label="Genres to leave out"
      values={avoid}
      onChange={setAvoid}
      suggestions={libraryGenres}
      libraryGenres={libraryGenres}
      normalizeGenre
      placeholder="Horror"
    />
    <p>Enter one narrator name at a time and press Enter to add it. Narrator preferences apply to library picks. Books with unknown narrators remain eligible. Scout’s Apple Books search can’t verify narrator credits.</p>
    <ChipInput
      name="narrators"
      label="Favorite narrators"
      values={narrators}
      onChange={setNarrators}
      suggestions={libraryNarrators}
      splitOnComma={false}
    />
    <ChipInput
      name="avoidNarrators"
      label="Narrators to leave out"
      values={avoidNarrators}
      onChange={setAvoidNarrators}
      suggestions={libraryNarrators}
      splitOnComma={false}
    />
    <label><input type="checkbox" name="hide" defaultChecked={initial.hideFinished} /> Hide finished books from picks</label>
    <EditionFields languages={libraryLanguages} initial={initial} />
    <small>Language and edition preferences apply to For you and Next in series. A filter requires a known match.</small>
    <button className="ls-primary">Save preferences</button>
  </form>;
}

function ProfileDetails({ shelf }: { shelf: Shelf }) {
  return <details className="ls-profile">
    <summary>How your picks are built</summary>
    <p>Your votes and preferences carry more weight than listening history. Each book counts once.</p>
    <dl>
      <dt>Liked books shaping your profile</dt><dd>{shelf.taste.liked}</dd>
      <dt>Books counted from listening</dt><dd>{shelf.taste.fromListening}</dd>
      <dt>Books with progress matched to this library</dt><dd>{shelf.sync.matched}</dd>
      <dt>Books with progress missing from this library</dt><dd>{shelf.sync.unmatched}</dd>
    </dl>
    {shelf.sync.unmatched > 0 && <p>Missing books can contribute once they appear in this library.</p>}
  </details>;
}

type ScoutBook = Edition & {
  narrators?: string[]; series?: string; seriesSequence?: number;
  providerId: number; title: string; author: string; genre: string | null;
  durationSeconds: number | null; reason: string; verdict: Book['verdict'];
};
type ScoutList = { slateId: string; results: ScoutBook[]; missingRuntimes: boolean; interpretation?: string[] };
type ScoutChoice = Pick<ScoutBook, 'title' | 'author' | 'providerId' | 'verdict'> & { slateId: string };
type ScoutSearchTurn = { query: string; maxHours?: number; language?: string; abridged?: boolean };
type ChartSourceId = 'audible' | 'audiobooksnow' | 'apple' | 'nyt-fiction' | 'nyt-nonfiction';
type ListenerChartBook = {
  rank: number;
  title: string;
  author: string;
  coverUrl: string | null;
  description: string | null;
  storeUrl: string | null;
  inLibrary: boolean;
  finished: boolean;
  note: string | null;
};
type ListenerChartSource = {
  id: ChartSourceId;
  label: string;
  status: 'ready' | 'stale' | 'unavailable' | 'empty';
  attributionUrl: string;
  publicationDate: string | null;
  books: ListenerChartBook[];
};
type ListenerChartsResponse = { fetchedAt: number; sources: ListenerChartSource[] };

const MAX_SCOUT_REFINEMENTS = 3;

type ForgetVote = (body: object) => Promise<Response>;

function Scout({ binding, denied, forget, languages }: {
  binding: string; denied: (status: number) => void; forget: ForgetVote; languages: readonly string[];
}) {
  const [history, setHistory] = useState<ScoutChoice[] | null>(null);
  const [list, setList] = useState<ScoutList | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<'keyword' | 'describe' | 'charts'>('keyword');
  const [turns, setTurns] = useState<ScoutSearchTurn[]>([]);
  const [keywordSeed, setKeywordSeed] = useState('');
  const [charts, setCharts] = useState<ListenerChartsResponse | null>(null);
  const [activeChartId, setActiveChartId] = useState<ChartSourceId | null>(null);
  const [hideOwnedCharts, setHideOwnedCharts] = useState(false);
  const current = useRef(0);
  useEffect(() => () => { current.current++; }, []);

  const loadCharts = useCallback(async () => {
    const seq = ++current.current;
    setBusy(true);
    setError('');
    setHistory(null);
    setList(null);
    setTurns([]);
    try {
      const res = await post('scout/charts', {}, binding);
      if (seq !== current.current) return;
      if (res.status === 401 || res.status === 403) { denied(res.status); return; }
      if (res.status === 429) { setError('Too many chart refreshes. Try again in a minute.'); return; }
      if (!res.ok) throw new Error();
      const next = await res.json() as ListenerChartsResponse;
      if (seq !== current.current) return;
      setCharts(next);
      setActiveChartId((prev) =>
        prev && next.sources.some((source) => source.id === prev)
          ? prev
          : (next.sources[0]?.id ?? null),
      );
    } catch {
      if (seq === current.current) setError('Could not load top charts. Try again.');
    } finally {
      if (seq === current.current) setBusy(false);
    }
  }, [binding, denied]);

  function changeMode(next: typeof mode) {
    if (next === mode) return;
    current.current++;
    setMode(next);
    setTurns([]);
    setList(null);
    setHistory(null);
    setError('');
    setBusy(false);
    if (next === 'keyword') setKeywordSeed('');
    if (next === 'charts' && !charts) {
      void loadCharts();
    }
  }

  async function submit(path: 'scout' | 'scout/history' | 'scout/forget' | 'scout/vote', body: object,
    vote?: { providerId: number; verdict: Book['verdict'] },
    description?: { turns: ScoutSearchTurn[]; refine: boolean; form: HTMLFormElement }) {
    const seq = ++current.current;
    setBusy(true);
    setError('');
    if (path === 'scout') setHistory(null);
    if (path === 'scout/history') setTurns([]);
    if (!vote && !description?.refine) setList(null);
    try {
      const res = path === 'scout/forget' ? await forget(body) : await post(path, body, binding);
      if (seq !== current.current) return;
      if (res.status === 401 || res.status === 403) { denied(res.status); return; }
      if (res.status === 429) { setError('Too many searches. Try again in a minute.'); return; }
      if (res.status === 404) { setList(null); setError('Run your search again to vote.'); return; }
      if (res.status === 422 && description) {
        const { clarification } = await res.json() as { clarification?: unknown };
        if (seq === current.current) {
          setError(typeof clarification === 'string' && clarification.trim()
            ? clarification : 'Try rephrasing your request.');
        }
        return;
      }
      if (!res.ok) throw new Error();
      if (path === 'scout/history' || path === 'scout/forget') {
        const choices = await res.json() as ScoutChoice[];
        if (seq === current.current) {
          setHistory(choices);
          if (path === 'scout/forget') setCharts(null);
        }
      } else if (vote) {
        setList(old => old && { ...old, results: old.results.map(book =>
          book.providerId === vote.providerId ? { ...book, verdict: vote.verdict } : book) });
        setCharts(null);
      } else {
        const next = await res.json() as ScoutList;
        if (seq === current.current) {
          setList(next);
          if (description) {
            setTurns(description.turns);
            description.form.reset();
          }
        }
      }
    } catch {
      if (seq === current.current) setError(path !== 'scout' ? 'Could not update your Scout votes. Try again.'
        : 'Scout could not reach the catalog. Try again.');
    } finally {
      if (seq === current.current) setBusy(false);
    }
  }

  const canRefine = turns.length > 0 && turns.length <= MAX_SCOUT_REFINEMENTS;
  const activeChart = charts?.sources.find((source) => source.id === activeChartId) ?? charts?.sources[0] ?? null;
  const visibleChartBooks = activeChart
    ? activeChart.books.filter((book) => !hideOwnedCharts || !book.inLibrary)
    : [];

  function searchChartBook(book: ListenerChartBook) {
    const query = `${book.title} ${book.author}`.trim().slice(0, 160);
    setKeywordSeed(query);
    setMode('keyword');
    setTurns([]);
    setHistory(null);
    void submit('scout', { query });
  }

  return <fieldset disabled={busy} aria-busy={busy}>
    <div className="ls-panel ls-form ls-scout">
      <div><h2>Find audiobooks beyond your library</h2>
        <p>{mode === 'charts' ? 'Browse public bestseller charts filtered privately against your library and hidden Scout titles.'
          : mode === 'describe' ? 'Scout sends search terms derived from your description to Apple Books. Your preferences, votes and listening history stay on this server.'
          : 'Scout sends your search terms to Apple Books. Your preferences, votes and listening history stay on this server.'}</p>
      </div>
      <div className="ls-tools" role="group" aria-label="Scout search mode">
        <button type="button" aria-pressed={mode === 'keyword'} onClick={() => changeMode('keyword')}>Keywords</button>
        <button type="button" aria-pressed={mode === 'describe'} onClick={() => changeMode('describe')}>Describe</button>
        <button type="button" aria-pressed={mode === 'charts'} onClick={() => changeMode('charts')}>Top charts</button>
      </div>
      {mode === 'charts' ? (
        <div className="ls-chart-controls">
          <div className="ls-tools" role="group" aria-label="Chart source">
            {charts?.sources.map((source) => (
              <button
                key={source.id}
                type="button"
                aria-pressed={activeChart?.id === source.id}
                onClick={() => setActiveChartId(source.id)}
              >
                {source.label} ({source.books.length})
              </button>
            ))}
          </div>
          <div className="ls-tools">
            <label className="ls-chart-toggle">
              <input
                type="checkbox"
                checked={hideOwnedCharts}
                onChange={(event) => setHideOwnedCharts(event.target.checked)}
              />
              Hide books in my library
            </label>
            <button type="button" onClick={() => void loadCharts()}>
              <RefreshCw />Refresh charts
            </button>
          </div>
        </div>
      ) : (
        <form key={mode + ':' + keywordSeed} className="ls-form ls-scout-form" onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          const query = String(data.get('query') ?? '').trim();
          const maxHours = data.get('hours') ? Number(data.get('hours')) : undefined;
          if (!query || query.length > 160) {
            setError(query ? 'Use up to 160 characters.' : mode === 'describe'
              ? 'Describe the audiobook you want.' : 'Enter a title, author or keyword.');
            return;
          }
          const { language, abridged } = readEdition(data);
          const turn: ScoutSearchTurn = {
            query, maxHours, ...(language ? { language } : {}), ...(abridged == null ? {} : { abridged }),
          };
          if (mode === 'keyword') {
            void submit('scout', turn);
            return;
          }
          const submitter = (event.nativeEvent as SubmitEvent).submitter;
          const refine = canRefine && !(submitter instanceof HTMLButtonElement && submitter.value === 'fresh');
          const previous = refine ? turns : [];
          if (!refine) setTurns([]);
          void submit('scout', { ...turn, mode, ...(refine ? { previous } : {}) },
            undefined, { turns: [...previous, turn], refine, form });
        }}>
          <div className="ls-tools">
            <label>{mode === 'describe' ? 'What would you like to listen to?' : 'Title, author or keywords'}
              <input type="search" name="query" autoComplete="off" required maxLength={160}
                defaultValue={mode === 'keyword' ? keywordSeed : undefined}
                placeholder={mode === 'describe' ? 'A cozy mystery by the sea' : 'Coastal mystery'} />
            </label>
            <label>Max hours (optional)<input type="number" name="hours" min="0.1" max="100" step="0.1" placeholder="Any length" /></label>
          </div>
          <EditionFields languages={languages} />
          <small>Language and edition filters require explicit catalog labels, so matches may be sparse.
            {canRefine && ' Leave a filter at Any to keep the current search’s constraint, or start a new search to clear it.'}</small>
          <div className="ls-tools">
            {canRefine && <button type="submit" className="ls-primary">Refine results</button>}
            <button type="submit" value="fresh" className={canRefine ? undefined : 'ls-primary'}>
              {mode === 'describe' && turns.length ? 'Start new search' : 'Search Scout'}
            </button>
          </div>
          {mode === 'describe' && <small>{canRefine ? 'Try “Make it lighter, still no horror” to refine the current search.'
            : turns.length ? 'Start a new search to use a different description.'
            : 'Try “Fantasy narrated by Robin Miles” or “Next in the Harbor series”.'}</small>}
          <div className="ls-tools">
            <button type="button" onClick={() => submit('scout/history', {})}>My Scout votes</button>
            <small>Many titles have no runtime and drop out when you set a time limit.</small>
          </div>
        </form>
      )}
    </div>
    {busy && <p role="status">{mode === 'charts' ? 'Loading top charts…' : 'Updating Scout…'}</p>}
    {error && <p role="alert">{error}</p>}
    {mode === 'charts' && activeChart && (
      <section className="ls-chart-section" aria-label={activeChart.label}>
        {activeChart.status === 'stale' && (
          <p role="status" className="ls-chart-notice">Showing cached chart while this source refreshes.</p>
        )}
        {activeChart.status === 'unavailable' && (
          <p role="status" className="ls-chart-notice">This chart is temporarily unavailable.</p>
        )}
        {activeChart.status === 'empty' && (
          <p role="status" className="ls-chart-notice">No chart entries are available right now.</p>
        )}
        {activeChart.status !== 'unavailable' && activeChart.status !== 'empty' && !visibleChartBooks.length && (
          <p role="status" className="ls-chart-notice">
            {hideOwnedCharts && activeChart.books.length > 0
              ? 'Every book on this chart is already in your library.'
              : 'No chart entries are available right now.'}
          </p>
        )}
        <div className="ls-grid">
          {visibleChartBooks.map((book) => (
            <article className="ls-panel ls-chart-card" key={`${activeChart.id}-${book.rank}-${book.title}`}>
              <div className="ls-chart-head">
                {book.coverUrl && (
                  <img
                    className="ls-chart-cover"
                    src={book.coverUrl}
                    alt=""
                    loading="lazy"
                    onError={(event) => { event.currentTarget.hidden = true; }}
                  />
                )}
                <div className="ls-chart-meta">
                  <span className="ls-chart-rank">#{book.rank}</span>
                  <h2>{book.title}</h2>
                  <p>{book.author}</p>
                </div>
              </div>
              {(book.finished || book.inLibrary || book.note) && (
                <div className="ls-chart-badges">
                  {book.finished && <span className="ls-chart-badge ls-chart-badge-finished">Finished</span>}
                  {!book.finished && book.inLibrary && <span className="ls-chart-badge ls-chart-badge-owned">In your library</span>}
                  {book.note && <span className="ls-chart-badge">{book.note}</span>}
                </div>
              )}
              {book.description && <p className="ls-chart-desc">{book.description}</p>}
              <div className="ls-tools">
                <button type="button" onClick={() => searchChartBook(book)}>Search in Scout</button>
                {book.storeUrl && (
                  <a href={book.storeUrl} rel="noreferrer" target="_blank">View listing ↗</a>
                )}
              </div>
            </article>
          ))}
        </div>
        {activeChart.attributionUrl && (
          <p className="ls-chart-footer">
            <a href={activeChart.attributionUrl} rel="noreferrer" target="_blank">
              View full chart on {activeChart.label} ↗
            </a>
            {activeChart.publicationDate && <small> · Updated {activeChart.publicationDate}</small>}
          </p>
        )}
      </section>
    )}
    {mode === 'charts' && charts && !charts.sources.length && !busy && (
      <p role="status">No top charts are available right now.</p>
    )}
    {history && <section>
      <h2>My Scout votes</h2>
      <p>Votes follow matching books into your library. Changing or clearing a vote in Library takes priority.</p>
      {!history.length && <p>You have no active Scout votes.</p>}
      <div className="ls-grid">{history.map(({ slateId, providerId, title, author, verdict }) =>
        <article key={providerId} className="ls-panel">
          <small>{verdict === 'rejected' ? 'Hidden' : 'Liked'}</small>
          <h2>{title}</h2><p>{author}</p>
          <button onClick={() => submit('scout/forget', { slateId, providerId })}>
            {verdict === 'rejected' ? 'Restore title' : 'Remove like'}
          </button>
        </article>)}</div>
    </section>}
    {list && <p><small>Scout checks up to 12 Apple Books pages for credits. Missing credits can limit narrator and series matches.</small></p>}
    {!!list?.interpretation?.length && <section className="ls-scout-interpretation" aria-label="How Scout interpreted your request">
      <h2>Search interpretation</h2>
      <ul>{list.interpretation.map((item, index) => <li key={index}>{item}</li>)}</ul>
    </section>}
    {list && !list.results.length && <p role="status">{list.missingRuntimes
      ? 'No matches with a verified runtime in that range. Try removing the time limit.'
      : mode === 'describe' ? 'No matching audiobooks. Try broadening your description or checking your preferences.'
      : 'No matching audiobooks. Try fewer keywords or check your preferences.'}</p>}
    <div className="ls-grid">{list?.results.map(book =>
      <article className="ls-panel" key={book.providerId}>
        <small>{book.reason}</small>
        <h2>{book.title}</h2><p>{book.author}</p>
        <small>{[book.genre, book.durationSeconds && Math.ceil(book.durationSeconds / 60) + ' min'].filter(Boolean).join(' · ')}</small>
        {!!book.narrators?.length && <small>Narrated by {book.narrators.join(', ')}</small>}
        {book.series && <small>{book.series} · Book {book.seriesSequence}</small>}
        {editionDescription(book) && <small>{editionDescription(book)}</small>}
        <div className="ls-tools">
          {(['accepted', 'rejected'] as const).map(value => {
            const active = book.verdict === value;
            const label = value === 'accepted' ? 'More like this' : 'Hide from future searches';
            const vote = { providerId: book.providerId, verdict: active ? null : value };
            return <button key={value} aria-pressed={active} title={label} aria-label={label + ' — ' + book.title}
              onClick={() => submit('scout/vote', { slateId: list.slateId, ...vote }, vote)}>
              {value === 'accepted' ? <ThumbsUp /> : <ThumbsDown />}
            </button>;
          })}
          <a href={'https://books.apple.com/us/audiobook/id' + book.providerId} rel="noreferrer" target="_blank">Apple Books ↗</a>
        </div>
        {book.verdict === 'rejected' && <small>Hidden next time. Tap again to undo.</small>}
      </article>)}</div>
  </fieldset>;
}

function Collection({ shelf, change, shown, denied, forget, libraryLanguages }: {
  forget: ForgetVote;
  denied: (status: number) => void;
  shelf: Shelf; change: (value: object) => void; shown: (slateId: string, binding: string) => void;
  libraryLanguages: readonly string[];
}) {
  const [tab, setTab] = useState('For you');
  const [search, setSearch] = useState('');
  const [edition, setEdition] = useState<Edition>({});
  const [limit, setLimit] = useState(24);
  const picks = tab === 'For you';
  const seriesPicks = tab === 'Next in series';
  const searchable = tab === 'Library' || tab === 'Saved';
  const { binding, slateId, recommendations } = shelf;
  useEffect(() => {
    if (!picks || !recommendations.length) return;
    const report = () => {
      if (document.visibilityState === 'visible') shown(slateId, binding);
    };
    report();
    document.addEventListener('visibilitychange', report);
    return () => document.removeEventListener('visibilitychange', report);
  }, [picks, recommendations.length, slateId, binding, shown]);
  const byId = new Map(shelf.books.map(b => [b.id, b]));
  const ordered = seriesPicks
    ? (shelf.nextInSeries ?? []).map(id => ({ id, reason: 'Next in your series' }))
    : shelf.recommendations;
  const searchText = search.trim().toLowerCase();
  const list = searchable
    ? shelf.books.filter(book => (tab !== 'Saved' || book.saved) &&
      (edition.language == null || book.language === edition.language) &&
      (edition.abridged == null || book.abridged === edition.abridged) &&
      [book.title, book.author, ...book.genres, ...(book.narrators ?? []), book.series]
        .join(' ').toLowerCase().includes(searchText))
      .map(book => ({ book, reason: '' }))
    : ordered.flatMap(({ id, reason }) => {
      const book = byId.get(id);
      return book ? [{ book, reason }] : [];
    });
  return <>
    <nav aria-label="My books">{['For you', 'Next in series', 'Library', 'Saved', 'Scout', 'Desk'].map(name =>
      <button key={name} aria-pressed={name === tab} onClick={() => {
        if (name !== tab) { setTab(name); setSearch(''); setEdition({}); setLimit(24); }
      }}>{name}</button>)}</nav>
    {tab === 'Desk' ? <ListenerDesk binding={binding} post={post} denied={denied} books={shelf.books} change={change} />
      : tab === 'Scout' ? <Scout key={shelf.syncedAt} binding={binding} denied={denied} forget={forget}
      languages={shelf.scoutLanguages ?? []} /> : <>
    {searchable && <div className="ls-library-filters">
      <input aria-label="Search books" type="search" placeholder="Search title, author, narrator, genre or series"
        value={search} onChange={e => { setSearch(e.target.value); setLimit(24); }} />
      <EditionFields key={tab} languages={libraryLanguages} initial={edition} onChange={next => {
        setEdition(current => ({ ...current, ...next })); setLimit(24);
      }} />
      <small>Language and edition filters exclude books with missing information for that field.</small>
    </div>}
    {!list.length && <p>{seriesPicks ? 'No next volumes found. Finish a book in a series and sync your library to check for the next volume.'
      : tab === 'Saved' && !searchText && !edition.language && edition.abridged == null ? 'Use the bookmark on a book to save it here.'
      : picks ? 'No matching picks. Check your preferences or sync your library.' : 'No books found.'}</p>}
    <div className="ls-grid">{list.slice(0, limit).map(({ book, reason }) => (
      <article className="ls-panel" key={book.id}>
        {(book.finished || !!book.progress) && <small>{book.finished ? 'Finished' : Math.round(book.progress * 100) + '% played'}</small>}
        {reason && <small>{reason}</small>}
        <h2>{book.title}</h2>
        {book.fromScout && <small>{book.verdict === 'accepted' ? 'Liked in Scout' : 'Hidden from picks in Scout'}</small>}
        <p>{book.author}</p>
        {!!book.narrators?.length && <small>Narrated by {book.narrators.join(', ')}</small>}
        {book.series && <small>{book.series}{book.seriesSequence != null && ' · Book ' + book.seriesSequence}</small>}
        <small>{book.genres.slice(0, 3).join(' · ')}</small>
        {editionDescription(book) && <small>{editionDescription(book)}</small>}
        <div className="ls-tools">
          {(['accepted', 'rejected'] as const).map(verdict => {
            const active = book.verdict === verdict;
            const label = verdict === 'accepted' ? 'More like this' : 'Less like this';
            return <button key={verdict} title={label} aria-label={label + ' — ' + book.title} aria-pressed={active}
              onClick={() => change({ type: 'vote', bookId: book.id, verdict: active ? null : verdict,
                ...(picks ? { slateId } : {}) })}>
              {verdict === 'accepted' ? <ThumbsUp /> : <ThumbsDown />}</button>;
          })}
          <button title={book.saved ? 'Remove bookmark' : 'Save'} aria-label={'Save — ' + book.title}
            aria-pressed={book.saved} onClick={() => change({ type: 'save', bookId: book.id, saved: !book.saved })}>
            <Bookmark /></button>
        </div>
      </article>
    ))}</div>
    {limit < list.length && <button onClick={() => setLimit(limit + 24)}>Show more</button>}
    </>}
  </>;
}

export default function ListenerApp({ onOperatorLogin }: { onOperatorLogin?: () => void } = {}) {
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [review, setReview] = useState<HistoryReview | null>(null);
  useEffect(() => {
    if (review) document.getElementById('history-heading')?.focus();
  }, [review]);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);
  const started = useRef(false);
  const lastShown = useRef<Pick<Shelf, 'binding' | 'slateId'> | null>(null);
  const onOperatorLoginRef = useRef(onOperatorLogin);
  useEffect(() => { onOperatorLoginRef.current = onOperatorLogin; }, [onOperatorLogin]);

  // Invalidate a pending report before React paints a replacement shelf,
  // even when the replacement arrives while the Library tab is open.
  const replaceShelf = useCallback((next: Shelf | null) => {
    if (!next || lastShown.current?.binding !== next.binding || lastShown.current.slateId !== next.slateId) {
      lastShown.current = null;
    }
    setReview(null);
    setShelf(next);
  }, []);

  // Returning from Preferences must not count a list twice. Ignore transient
  // failures, but remove private data on an explicit denial for this list.
  const shown = useCallback((slateId: string, binding: string) => {
    if (lastShown.current?.slateId === slateId && lastShown.current.binding === binding) return;
    const report = { slateId, binding };
    lastShown.current = report;
    void post('shown', { slateId }, binding).then(response => {
      if (lastShown.current !== report || ![401, 403, 404].includes(response.status)) return;
      // A newer sync can still succeed. Leave its generation and busy state intact.
      replaceShelf(null);
      setEditing(false);
      setUnconfirmed(response.status !== 401);
      setError(response.status === 401 ? 'Please sign in again.' : 'Your library access changed. Please try again.');
    }).catch(() => undefined);
  }, [replaceShelf]);

  const clear = useCallback(() => {
    generation.current++;
    setUnconfirmed(false); replaceShelf(null); setEditing(false); setBusy(false); setError('');
  }, [replaceShelf]);

  const send = useCallback(async (action: string, body: object = {}, binding?: string) => {
    const seq = ++generation.current;
    setBusy(true); setError('');
    try {
      let res = await post(action, body, binding);
      if (seq !== generation.current) return;
      if (action === 'schedule') {
        if (res.status === 422) { setError('Check your Audiobookshelf password and try again.'); return; }
        if (res.ok && 'enabled' in body && body.enabled === false) {
          // Revocation also works while ABS is down. Do not depend on a
          // second upstream request to acknowledge it.
          setShelf(old => old?.schedule && old.binding === binding ? { ...old, schedule: {
            available: old.schedule.available, state: 'off', hours: null, nextRunAt: null, lastAttemptAt: null,
          } } : old);
          return;
        }
        if (res.ok || res.status === 409) {
          res = await post('refresh', {}, binding);
          if (seq !== generation.current) return;
        }
      }
      if (action === 'logout' && (res.ok || res.status === 401)) {
        channel.current?.postMessage('clear'); clear(); return;
      }
      if (action === 'login' && res.ok) {
        channel.current?.postMessage('clear');
        if (res.headers.get('x-audioshelf-operator') === '1') {
          clear();
          onOperatorLoginRef.current?.();
          return;
        }
        res = await post('open', {});
        if (seq !== generation.current) return;
      }
      if (res.status === 401) {
        clear();
        if (action !== 'open') setError(action === 'login'
          ? 'Check your Audiobookshelf username and password.' : 'Please sign in again.');
        return;
      }
      if ((action === 'sync/preview' && res.ok) || (action === 'sync' && res.status === 409)) {
        const preview = await res.json() as HistoryReview;
        if (seq !== generation.current) return;
        lastShown.current = null;
        setReview(preview);
        if (res.status === 409) setError('Your review expired or the history changed. Check the new preview before importing.');
        return;
      }
      if (!res.ok) {
        if (res.status === 429) { setError('Too many attempts. Try again in a minute.'); return; }
        if (res.status === 400 && action === 'change') {
          setError('Use up to 30 entries per field and 100 characters per entry.'); return;
        }
        throw new Error();
      }
      const next = await res.json() as Shelf;
      if (seq !== generation.current) return;
      setUnconfirmed(false); replaceShelf(next); setError('');
      if (action === 'change') setEditing(false);
    } catch {
      if (seq !== generation.current) return;
      // The cookie may have been issued before an interrupted /open. Hide
      // any stale private results but always offer a way to revoke it.
      setUnconfirmed(true); replaceShelf(null); setEditing(false);
      setError(action === 'logout' ? 'Sign out failed. Reconnect and try again.'
        : 'Could not reach your Audiobookshelf library. Please try again.');
    } finally {
      if (seq === generation.current) setBusy(false);
    }
  }, [clear, replaceShelf]);

  // The parent owns the mutation so a tab change can't drop a pending
  // update. A sign-out or account change invalidates its generation.
  async function forgetVote(body: object, source: Shelf) {
    const seq = ++generation.current;
    setBusy(true);
    try {
      const response = await post('scout/forget', body, source.binding);
      if (seq === generation.current && response.ok && source.books.some(book => book.fromScout)) {
        await send('refresh', {}, source.binding);
      }
      return response;
    } finally {
      if (seq === generation.current) setBusy(false);
    }
  }

  useEffect(() => {
    if (!started.current) { started.current = true; void send('open'); }
    const events = typeof BroadcastChannel === 'function' ? new BroadcastChannel('audioshelf-listener') : null;
    channel.current = events;
    if (events) events.onmessage = () => clear();
    const restore = (event: PageTransitionEvent) => { if (event.persisted) clear(); };
    window.addEventListener('pageshow', restore);
    return () => { events?.close(); window.removeEventListener('pageshow', restore); };
  }, [clear, send]);

  const { libraryGenres, libraryAuthors, libraryNarrators, libraryLanguages } = useMemo(() => {
    const genreSet = new Set<string>();
    const authorSet = new Set<string>();
    const narratorSet = new Set<string>();
    const languageSet = new Set<string>();
    if (shelf?.preferences.language) languageSet.add(shelf.preferences.language);
    for (const book of shelf?.books ?? []) {
      if (book.language) languageSet.add(book.language);
      for (const genre of book.genres) {
        const trimmed = genre.trim();
        if (trimmed) genreSet.add(trimmed);
      }
      const author = book.author?.trim();
      if (author) authorSet.add(author);
      for (const narrator of book.narrators ?? []) {
        const name = narrator.trim();
        if (name) narratorSet.add(name);
      }
    }
    return {
      libraryGenres: [...genreSet].sort((a, b) => a.localeCompare(b)),
      libraryAuthors: [...authorSet].sort((a, b) => a.localeCompare(b)),
      libraryNarrators: [...narratorSet].sort((a, b) => a.localeCompare(b)),
      libraryLanguages: [...languageSet],
    };
  }, [shelf]);

  return <main className="ls-app" aria-busy={busy}>
    <header><strong><Headphones />AudioShelf</strong>
      {(shelf || unconfirmed) && <button disabled={busy} onClick={() => send('logout', {}, shelf?.binding)}>Sign out</button>}</header>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Updating your shelf…</p>}
    {unconfirmed && !busy && <button onClick={() => send('open')}>Retry</button>}
    {!shelf && !unconfirmed && !busy && <form className="ls-panel ls-form ls-login" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      event.currentTarget.reset();
      void send('login', { username: data.get('username'), password: data.get('password') });
    }}>
      <h1>Your listening shelf</h1>
      <p>Sign in with Audiobookshelf to get personal picks. You can review your history before importing it.</p>
      <label>Username<input name="username" required autoComplete="username" /></label>
      <label>Password<input name="password" type="password" required autoComplete="current-password" /></label>
      <button className="ls-primary">Sign in with Audiobookshelf</button>
    </form>}
    {shelf && review && <HistoryPreview review={review} username={shelf.username} busy={busy}
      cancel={() => send('refresh', {}, shelf.binding)}
      confirm={() => send('sync', { previewId: review.previewId }, shelf.binding)} />}
    {shelf && !review && <fieldset key={shelf.binding} disabled={busy}>
      <section className="ls-intro">
        <div><h1>{shelf.username}’s shelf</h1>
          <p>{shelf.taste.available ? 'Taste profile active · ' + shelf.taste.positives + ' books shaping your picks'
            : 'Taste profile · ' + shelf.taste.positives + ' of ' + shelf.taste.minimum + ' books'}</p>
          {!shelf.taste.available && <p>Choose favorites in Preferences or like books in Library. Finished and liked books count once AudioShelf can match them to similar titles.</p>}
          <small>{shelf.books.length} books · {shelf.taste.finished} finished · {shelf.syncedAt === null
            ? 'History not imported' : 'Synced ' + new Date(shelf.syncedAt).toLocaleString()}</small>
          <ProfileDetails shelf={shelf} />
          {shelf.schedule && <HistorySchedule key={shelf.schedule.state} schedule={shelf.schedule}
            imported={shelf.syncedAt !== null} save={body => send('schedule', body, shelf.binding)} />}
        </div>
        <div className="ls-tools">
          <button onClick={() => send('sync/preview', {}, shelf.binding)}><RefreshCw />
            {shelf.syncedAt === null ? 'Review history' : 'Sync'}</button>
          <button aria-expanded={editing} onClick={() => setEditing(!editing)}><SlidersHorizontal />Preferences</button>
        </div>
      </section>
      {editing ? <PreferencesForm
        initial={shelf.preferences}
        libraryGenres={libraryGenres}
        libraryAuthors={libraryAuthors}
        libraryNarrators={libraryNarrators}
        libraryLanguages={libraryLanguages}
        save={preferences => send('change', { type: 'preferences', preferences }, shelf.binding)}
      />
        : <Collection shelf={shelf} libraryLanguages={libraryLanguages} shown={shown} forget={body => forgetVote(body, shelf)} denied={status => {
          clear();
          setUnconfirmed(status !== 401);
          setError(status === 401 ? 'Please sign in again.' : 'Your library access changed. Please try again.');
        }} change={value => send('change', value, shelf.binding)} />}
    </fieldset>}
  </main>;
}
