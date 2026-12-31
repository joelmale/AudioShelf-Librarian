import { parseEditionTitle } from '../edition.js';
import type { Book } from '../types.js';

type Volume = Pick<Book, 'id' | 'title' | 'author' | 'series' | 'seriesSequence'>;

export const normalizedCredit = (name: string) =>
  name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

// Only an explicit terminal "Title: Series, Book N" can supply a Scout
// position when Apple has no series relationship.
export function seriesSuffix(title: string) {
  const match = parseEditionTitle(title).title.match(/^(.+):\s+([^:,]{1,200}),\s+Book ([1-9]\d{0,4})$/i);
  if (!match || !match[1]!.trim() || !match[2]!.trim()) return null;
  return { title: match[1]!.trim(), series: match[2]!.trim(), seriesSequence: Number(match[3]) };
}

function workTitle(title: string) {
  return normalizedCredit(parseEditionTitle(title).title);
}

interface Slot {
  titles: Set<string>;
  ids: string[];
  finished: boolean;
  canAdvance: boolean;
}

// Only use the listener's visible mirror. The mirror has no stable series ID,
// so keep same-named series by different authors apart. Missing metadata and
// side stories can't establish a position in the main sequence.
export function listenerSeries(books: readonly Volume[], finished: ReadonlySet<string>,
  rejected: ReadonlySet<string>, hideFinished: boolean) {
  const groups = new Map<string, Map<number, Slot>>();
  const next = new Set<string>();
  const withheld = new Set<string>();
  const editions = new Map<string, string>();

  for (const book of books) {
    const series = normalizedCredit(book.series ?? '');
    const author = normalizedCredit(book.author ?? '');
    const number = book.seriesSequence;
    const title = workTitle(book.title);
    if (!author || !title) continue;
    editions.set(book.id, JSON.stringify([author, title, series, number]));
    if (!series || number === null || !Number.isSafeInteger(number) || number < 1) continue;

    const key = JSON.stringify([author, series]);
    const volumes = groups.get(key) ?? new Map<number, Slot>();
    groups.set(key, volumes);
    const slot: Slot = volumes.get(number) ?? {
      titles: new Set(), ids: [], finished: false, canAdvance: false,
    };
    volumes.set(number, slot);
    slot.titles.add(title);
    slot.ids.push(book.id);
    slot.finished ||= finished.has(book.id);
    slot.canAdvance ||= finished.has(book.id) && !rejected.has(book.id);
  }

  for (const volumes of groups.values()) {
    let last = 0;
    for (const [number, slot] of volumes) {
      if (slot.canAdvance && slot.titles.size === 1 && number > last) last = number;
    }
    for (const [number, slot] of volumes) {
      // Never jump over a missing, hidden or rejected successor. An unread
      // series starts at volume one, even if a late volume scores higher.
      const successor = last > 0 && number === last + 1;
      if (number > last + 1 || (successor && slot.titles.size > 1) ||
          (slot.finished && hideFinished && slot.titles.size === 1)) {
        for (const id of slot.ids) withheld.add(id);
      } else if (successor && !slot.finished) {
        // Library votes refer to individual editions. An eligible sibling
        // may still be the best match, e.g. with a different narrator.
        for (const id of slot.ids) if (!rejected.has(id)) next.add(id);
      }
    }
  }
  return { next, withheld, editions };
}
