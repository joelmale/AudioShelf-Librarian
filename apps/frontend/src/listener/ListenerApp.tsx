import { useCallback, useEffect, useRef, useState } from 'react';
import { Bookmark, Headphones, RefreshCw, SlidersHorizontal, ThumbsDown, ThumbsUp } from 'lucide-react';
import './listener.css';

type Preferences = { genres: string[]; authors: string[]; avoid: string[]; hideFinished: boolean };
type Book = {
  id: string; title: string; author: string | null; genres: string[];
  saved: boolean; verdict: 'accepted' | 'rejected' | null; finished: boolean; progress: number;
};
type Shelf = {
  binding: string; username: string; preferences: Preferences; syncedAt: number;
  taste: { available: boolean; minimum: number; positives: number; modes: number; finished: number };
  books: Book[]; recommendations: { id: string; reason: string }[];
};

function post(path: string, body: object, binding?: string) {
  return fetch('/api/listener/' + path, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-Audioshelf-Listener': '1',
      ...(binding ? { 'X-Listener-Binding': binding } : {}) },
    body: JSON.stringify(body),
  });
}

function PreferencesForm({ initial, save }: { initial: Preferences; save: (p: Preferences) => void }) {
  return <form className="ls-panel ls-form" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const terms = (name: string) => String(data.get(name) ?? '').split(',').map(s => s.trim()).filter(Boolean);
    save({ genres: terms('genres'), authors: terms('authors'), avoid: terms('avoid'), hideFinished: data.has('hide') });
  }}>
    <h2>Listening preferences</h2>
    <p>Use the names on your books, separated by commas. You can leave any field empty.</p>
    <label>Favorite genres<input name="genres" defaultValue={initial.genres.join(', ')} placeholder="Mystery, Fantasy" /></label>
    <label>Favorite authors<input name="authors" defaultValue={initial.authors.join(', ')} placeholder="Ursula K. Le Guin" /></label>
    <label>Genres to leave out<input name="avoid" defaultValue={initial.avoid.join(', ')} placeholder="Horror" /></label>
    <label><input type="checkbox" name="hide" defaultChecked={initial.hideFinished} /> Hide finished books from picks</label>
    <button className="ls-primary">Save preferences</button>
  </form>;
}

function Collection({ shelf, change }: { shelf: Shelf; change: (value: object) => void }) {
  const [tab, setTab] = useState('For you');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(24);
  const picks = tab === 'For you';
  const byId = new Map(shelf.books.map(b => [b.id, b]));
  const list = picks ? shelf.recommendations.map(r => ({ book: byId.get(r.id)!, reason: r.reason }))
    : shelf.books.filter(b => (tab !== 'Saved' || b.saved) &&
      [b.title, b.author, ...b.genres].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
      .map(book => ({ book, reason: '' }));
  return <>
    <nav aria-label="My books">{['For you', 'Library', 'Saved'].map(name =>
      <button key={name} aria-pressed={name === tab} onClick={() => {
        setTab(name); setSearch(''); setLimit(24);
      }}>{name}</button>)}</nav>
    {!picks && <input aria-label="Search books" type="search" placeholder="Search title, author or genre"
      value={search} onChange={e => { setSearch(e.target.value); setLimit(24); }} />}
    {!list.length && <p>{tab === 'Saved' ? 'Use the bookmark on a book to save it here.'
      : picks ? 'No matching picks. Check your preferences or sync your library.' : 'No books found.'}</p>}
    <div className="ls-grid">{list.slice(0, limit).map(({ book, reason }) => (
      <article className="ls-panel" key={book.id}>
        <small>{book.finished ? 'Finished' : book.progress ? Math.round(book.progress * 100) + '% played' : reason}</small>
        <h2>{book.title}</h2>
        <p>{book.author}</p><small>{book.genres.slice(0, 3).join(' · ')}</small>
        <div className="ls-tools">
          {(['accepted', 'rejected'] as const).map(verdict => {
            const active = book.verdict === verdict;
            const label = verdict === 'accepted' ? 'More like this' : 'Less like this';
            return <button key={verdict} title={label} aria-label={label + ' — ' + book.title} aria-pressed={active}
              onClick={() => change({ type: 'vote', bookId: book.id, verdict: active ? null : verdict })}>
              {verdict === 'accepted' ? <ThumbsUp /> : <ThumbsDown />}</button>;
          })}
          <button title={book.saved ? 'Remove bookmark' : 'Save'} aria-label={'Save — ' + book.title}
            aria-pressed={book.saved} onClick={() => change({ type: 'save', bookId: book.id, saved: !book.saved })}>
            <Bookmark /></button>
        </div>
      </article>
    ))}</div>
    {limit < list.length && <button onClick={() => setLimit(limit + 24)}>Show more</button>}
  </>;
}

export default function ListenerApp() {
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);
  const started = useRef(false);

  function clear() {
    generation.current++;
    setUnconfirmed(false); setShelf(null); setEditing(false); setBusy(false); setError('');
  }

  const send = useCallback(async (action: string, body: object = {}, binding?: string) => {
    const seq = ++generation.current;
    setBusy(true); setError('');
    try {
      let res = await post(action, body, binding);
      if (seq !== generation.current) return;
      if (action === 'logout' && (res.ok || res.status === 401)) {
        channel.current?.postMessage('clear'); clear(); return;
      }
      if (action === 'login' && res.ok) {
        channel.current?.postMessage('clear');
        res = await post('open', {});
        if (seq !== generation.current) return;
      }
      if (res.status === 401) {
        clear();
        if (action !== 'open') setError(action === 'login'
          ? 'Check your Audiobookshelf username and password.' : 'Please sign in again.');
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
      setUnconfirmed(false); setShelf(next);
      if (action === 'change') setEditing(false);
    } catch {
      if (seq !== generation.current) return;
      // The cookie may have been issued before an interrupted /open. Hide
      // any stale private results but always offer a way to revoke it.
      setUnconfirmed(true); setShelf(null); setEditing(false);
      setError(action === 'logout' ? 'Sign out failed. Reconnect and try again.'
        : 'Could not reach your Audiobookshelf library. Please try again.');
    } finally {
      if (seq === generation.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!started.current) { started.current = true; void send('open'); }
    const events = typeof BroadcastChannel === 'function' ? new BroadcastChannel('audioshelf-listener') : null;
    channel.current = events;
    if (events) events.onmessage = () => clear();
    const restore = (event: PageTransitionEvent) => { if (event.persisted) clear(); };
    window.addEventListener('pageshow', restore);
    return () => { events?.close(); window.removeEventListener('pageshow', restore); };
  }, [send]);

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
      <p>Sign in with your Audiobookshelf account to sync listening history and get personal picks.</p>
      <label>Username<input name="username" required autoComplete="username" /></label>
      <label>Password<input name="password" type="password" required autoComplete="current-password" /></label>
      <button className="ls-primary">Sign in with Audiobookshelf</button>
    </form>}
    {shelf && <fieldset key={shelf.binding} disabled={busy}>
      <section className="ls-intro">
        <div><h1>{shelf.username}’s shelf</h1>
          <p>{shelf.taste.available ? 'Taste profile active · ' + shelf.taste.positives + ' books shaping your picks'
            : 'Taste profile · ' + shelf.taste.positives + ' of ' + shelf.taste.minimum + ' books'}</p>
          {!shelf.taste.available && <p>Choose favorites in Preferences or like books in Library. Finished and liked books with embeddings build your profile.</p>}
          <small>{shelf.books.length} books · {shelf.taste.finished} finished · Synced {new Date(shelf.syncedAt).toLocaleString()}</small>
        </div>
        <div className="ls-tools">
          <button onClick={() => send('sync', {}, shelf.binding)}><RefreshCw />Sync</button>
          <button aria-expanded={editing} onClick={() => setEditing(!editing)}><SlidersHorizontal />Preferences</button>
        </div>
      </section>
      {editing ? <PreferencesForm initial={shelf.preferences} save={preferences => send('change', { type: 'preferences', preferences }, shelf.binding)} />
        : <Collection shelf={shelf} change={value => send('change', value, shelf.binding)} />}
    </fieldset>}
  </main>;
}
