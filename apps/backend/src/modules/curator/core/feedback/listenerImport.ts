import { createHash } from 'node:crypto';
import type { Book, ListeningProgress, ListeningSession } from '../types.js';
import type { ListenerStore } from './listenerStore.js';

function playback(row: ListeningProgress) {
  // updatedAt is the local fetch time, different on every ABS request.
  return [row.bookId, row.progress, row.isFinished, row.startedAt, row.finishedAt,
    row.timeListening, row.lastPlayedAt];
}

export function planListenerImport(
  store: ListenerStore, books: Book[], visible: Set<string>,
  incoming: ListeningProgress[], history: ListeningSession[],
) {
  const titles = new Map(books.map(book => [book.id, book.title]));
  const allowed = new Set(titles.keys());
  const previous = store.read(allowed, visible);
  const before = new Map(previous.progress.map(row => [row.bookId, row]));
  const gaps = new Set<string>();
  const byBook = new Map<string, ListeningProgress>();
  for (const row of incoming) {
    if (allowed.has(row.bookId)) byBook.set(row.bookId, row);
    else if (visible.has(row.bookId)) gaps.add(row.bookId);
  }

  // Match the store's last-progress and first-session wins behavior.
  const progress = [...byBook.values()];
  const sessions = store.newSessions(history.filter(row => allowed.has(row.bookId)));
  const added = progress.filter(row => !before.has(row.bookId));
  const updated = progress.filter(row => {
    const old = before.get(row.bookId);
    return old && JSON.stringify(playback(old)) !== JSON.stringify(playback(row));
  });
  const removed = previous.progress.filter(row => !byBook.has(row.bookId));
  const examples = [...added, ...updated].sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0))
    .slice(0, 5).map(row => ({
      title: titles.get(row.bookId)!, finished: row.isFinished, progress: row.progress,
    }));
  const preview = {
    matched: progress.length, finished: progress.filter(row => row.isFinished).length,
    added: added.length, updated: updated.length, removed: removed.length,
    unmatched: gaps.size, newSessions: sessions.length, examples,
    removedExamples: removed.slice(0, 5).map(row => titles.get(row.bookId)!),
  };

  // Keep only a digest of the reviewed changes server-side. Never trust a
  // browser-supplied count, book ID or playback value on confirmation.
  const digest = createHash('sha256').update(JSON.stringify([
    previous.syncedAt, [...allowed].sort(), [...gaps].sort(),
    progress.map(row => JSON.stringify([titles.get(row.bookId), ...playback(row)])).sort(),
    sessions.map(row => JSON.stringify([row.id, row.bookId, row.startedAt, row.duration])).sort(),
  ])).digest('hex');
  return { preview, digest, progress, sessions, gaps };
}
