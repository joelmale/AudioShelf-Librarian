import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Bookmark, Plus, Trash2 } from 'lucide-react';

type Turn = {
  question: string;
  answer: string;
  picks: { id: string; title: string; author: string | null; durationSeconds: number | null; reason: string }[];
};
type Summary = { id: string; title: string | null; version: number };
type Desk = { threads: Summary[]; thread: { id: string; turns: Turn[] } | null };
type Request = { action: 'list' } | { action: 'open'; id: string } | { action: 'delete'; id: string; version: number }
  | { action: 'send'; message: string; thread?: { id: string; version: number } };

export function ListenerDesk({ binding, books, denied, post, change }: {
  binding: string;
  books: { id: string; saved: boolean }[];
  denied: (status: number) => void;
  post: (path: string, body: object, binding: string) => Promise<Response>;
  change: (value: object) => void;
}) {
  const [desk, setDesk] = useState<Desk | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [remove, setRemove] = useState<Summary | null>(null);
  const generation = useRef(0);
  const selected = useRef<string | undefined>(undefined);
  const onDenied = useRef(denied);
  onDenied.current = denied;

  const request = useCallback(async (body: Request) => {
    const seq = ++generation.current;
    setBusy(true);
    setError('');
    setRemove(null);
    try {
      const response = await post('desk', body, binding);
      if (generation.current !== seq) return;
      if (response.status === 401 || response.status === 403) {
        onDenied.current(response.status);
        return;
      }
      if (response.status === 422) {
        const { error, threads, thread } = await response.json();
        if (generation.current === seq) {
          setDesk({ threads, thread });
          setError(error);
        }
        return;
      }
      if (!response.ok) throw new Error();
      const data: Desk = await response.json();
      if (generation.current !== seq) return;
      selected.current = data.thread?.id;
      setDesk(data);
      setDraft('');
    } catch {
      if (generation.current !== seq) return;
      selected.current = undefined;
      setDesk(null);
      setDraft('');
      setError('Could not verify this conversation. Reload Desk to check your saved conversations.');
    } finally {
      if (generation.current === seq) setBusy(false);
    }
  }, [post, binding]);

  // A shelf refresh can also change permissions. Reopen the selected thread
  // against fresh access before showing any previous titles or messages.
  useLayoutEffect(() => {
    setDesk(null);
    const guard = generation;
    const seq = guard.current;
    queueMicrotask(() => {
      if (seq === generation.current) {
        void request(selected.current ? { action: 'open', id: selected.current } : { action: 'list' });
      }
    });
    return () => { guard.current++; };
  }, [request, books]);

  const thread = desk?.thread;
  const byId = new Map(books.map(book => [book.id, book]));
  return <fieldset disabled={busy} className="ls-desk" aria-label="Private Desk">
    <div className="ls-desk-header">
      <h2>Private Desk</h2>
      {desk && <button onClick={() => {
        selected.current = undefined;
        setDesk({ ...desk, thread: null });
        setRemove(null);
        setDraft('');
        setError('');
      }}><Plus />New conversation</button>}
    </div>
    <p>Ask for picks from your library. Conversations stay on this server under your listener account.</p>
    {busy && <p role="status">Checking your shelf…</p>}
    {error && <p role="alert">{error}</p>}
    {!desk && !busy && <button onClick={() => request({ action: 'list' })}>Reload Desk</button>}
    {desk && <div className="ls-desk-body">
      <aside aria-label="Saved conversations">
        <strong>Conversations</strong>
        {!desk.threads.length && <small>Your first request starts a conversation.</small>}
        {desk.threads.map(summary => <div key={summary.id} className="ls-desk-row">
          <button disabled={summary.title === null} aria-pressed={thread?.id === summary.id}
            onClick={() => request({ action: 'open', id: summary.id })}>{summary.title ?? 'Library access changed'}</button>
          <button aria-label={'Delete conversation — ' + (summary.title ?? 'Unavailable')} onClick={() => setRemove(summary)}>
            <Trash2 />
          </button>
          {remove?.id === summary.id && <div className="ls-tools">
            <small>Delete all messages in this conversation?</small>
            <button onClick={() => setRemove(null)}>Cancel</button>
            <button onClick={() => request({ action: 'delete', id: summary.id, version: summary.version })}>Delete</button>
          </div>}
        </div>)}
      </aside>
      <section className="ls-panel">
        {!thread && <>
          <strong>What would you like to listen to?</strong>
          <p>Try a genre, title or author. Add a time limit, narrator or language to narrow your picks.</p>
          <div className="ls-tools">
            {['What should I listen to next?', 'Mystery under 10 hours', 'Science fiction, no horror'].map(text =>
              <button key={text} onClick={() => setDraft(text)}>{text}</button>)}
          </div>
        </>}
        <div aria-live="polite">
          {thread?.turns.map((turn, i) => <div key={i} className="ls-desk-turn">
            <p className="ls-question">{turn.question}</p>
            <p>{turn.answer}</p>
            {turn.picks.map(pick => {
              const book = byId.get(pick.id);
              return <article key={pick.id}>
                <div><strong>{pick.title}</strong>
                  <small>{[pick.author, pick.durationSeconds && Math.round(pick.durationSeconds / 60) + ' min',
                    pick.reason].filter(Boolean).join(' · ')}</small>
                </div>
                {book && <button aria-label={'Save — ' + pick.title} aria-pressed={book.saved}
                  onClick={() => change({ type: 'save', bookId: book.id, saved: !book.saved })}><Bookmark /></button>}
              </article>;
            })}
          </div>)}
        </div>
        <form onSubmit={event => {
          event.preventDefault();
          if (!draft.trim() || busy) return;
          void request({ action: 'send', message: draft.trim(),
            thread: thread ? { id: thread.id, version: thread.turns.length } : undefined });
        }}>
          <label>{thread ? 'Follow up' : 'Ask Desk'}
            <input required autoComplete="off" maxLength={500} value={draft}
              onChange={event => setDraft(event.target.value)}
              placeholder={thread ? 'Under 8 hours' : 'Find a book on my shelf'} />
          </label>
          <button className="ls-primary" disabled={!draft.trim()}>Send</button>
        </form>
      </section>
    </div>}
  </fieldset>;
}
