export type HistoryReview = {
  previewId: string; matched: number; finished: number; added: number; updated: number;
  removed: number; unmatched: number; newSessions: number;
  examples: { title: string; finished: boolean; progress: number }[];
  removedExamples: string[];
};

export function HistoryPreview({ review, username, busy, cancel, confirm }: {
  review: HistoryReview; username: string; busy: boolean; cancel: () => void; confirm: () => void;
}) {
  const changed = review.added + review.updated + review.removed + review.newSessions > 0;
  return <section className="ls-panel ls-history" aria-labelledby="history-heading">
    <small>Audiobookshelf · {username}</small>
    <h1 id="history-heading" tabIndex={-1}>Review listening history</h1>
    <p>Sync replaces your AudioShelf progress with the matched books below. It also clears progress
      for books no longer in your accessible catalog. Your votes, saved books and Audiobookshelf stay unchanged.</p>
    {!changed && <p>{review.matched ? 'No changes to matched books.' : 'No matching history to import.'}
      {' '}You can still update your sync date and missing book count.</p>}
    <dl>
      <div><dt>Books matched</dt><dd>{review.matched}</dd></div>
      <div><dt>Finished</dt><dd>{review.finished}</dd></div>
      <div><dt>New sessions</dt><dd>{review.newSessions}</dd></div>
    </dl>
    <h2>Book progress</h2>
    <p>{review.added} new · {review.updated} updated · {review.removed} removed</p>
    {review.examples.length > 0 && <div className="ls-history-list">
      <small>Recent changes · up to five books</small>
      {review.examples.map((book, i) => <div key={i}><span>{book.title}</span>
        <strong>{book.finished ? 'Finished' : Math.round(book.progress * 100) + '%'}</strong></div>)}
    </div>}
    {review.removed > 0 && <div className="ls-history-warning">
      <strong>{review.matched ? 'Some saved progress will be cleared' : 'All visible saved progress will be cleared'}</strong>
      <p>Audiobookshelf no longer reports progress for {review.removed === 1 ? 'this book' : 'these books'}.
        {' '}Cancel if this looks unexpected.</p>
      <small>{review.removedExamples.join(' · ')}{review.removed > review.removedExamples.length && ' …'}</small>
    </div>}
    {review.unmatched > 0 && <p>{review.unmatched} {review.unmatched === 1 ? 'book is' : 'books are'} missing from the local catalog.
      {' '}Their progress will be skipped. Try again after the next catalog sync.</p>}
    <p><small>AudioShelf checks the latest 500 listening sessions and adds only new ones.</small></p>
    <div className="ls-tools">
      <button disabled={busy} className="ls-primary" onClick={confirm}>
        {review.removed && !review.matched ? 'Clear saved progress' : changed ? 'Import history' : 'Confirm sync'}
      </button>
      <button disabled={busy} onClick={cancel}>Cancel</button>
    </div>
  </section>;
}
