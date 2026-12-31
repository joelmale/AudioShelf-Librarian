import { load } from 'cheerio';
import { z } from 'zod';
import { readBoundedText, type ScoutBook } from './externalAudiobookLookup.js';
import { normalizedCredit, seriesSuffix } from './feedback/listenerSeries.js';

type Details = Pick<ScoutBook, 'narrators' | 'series' | 'seriesSequence'> & { ambiguousSeries?: boolean };

const name = z.string().trim().min(1).max(200);
const record = z.object({
  id: z.string(), type: z.literal('audio-books'),
  attributes: z.object({
    name: z.string(), artistName: z.string(),
    narrator: name.optional().catch(undefined),
    narratorNames: z.string().trim().max(2000).optional().catch(undefined),
  }),
  relationships: z.object({
    'audio-book-series': z.object({ data: z.array(z.unknown()) }).optional(),
  }).optional().nullable().catch(null),
});
const membership = z.object({
  type: z.literal('audio-book-series'),
  attributes: z.object({ name }),
  meta: z.object({ seriesInfo: z.object({
    seriesName: name, sequenceNumber: z.string().regex(/^[1-9]\d{0,4}$/),
  }) }),
});

function cast(first?: string, credits?: string) {
  if (!first || /^(?:various(?: narrators| artists)?|unknown|n\/a|full cast)$/i.test(first)) return undefined;
  if (!credits || credits === first) return [first];
  // Apple's singular field anchors the first name, including suffixes and commas.
  if (!credits.startsWith(first + ', ') && !credits.startsWith(first + ' & ')) return undefined;
  const others = credits.slice(first.length).replace(/^(?:, | & )/, '').split(/, | & /);
  const names = [first];
  for (const part of others) {
    if (/^(?:jr|sr|ii|iii|iv)\.?$/i.test(part)) names[names.length - 1] += ', ' + part;
    else if (name.safeParse(part).success) names.push(part.trim());
    else return undefined;
  }
  return [...new Set(names)];
}

// The same page can contain print editions, related books and reviews.
// Read only the top-level audiobook record for the search result's Apple ID.
function parseAppleDetails(html: string, book: ScoutBook): Details | null {
  const data = load(html)('script#shoebox-media-api-cache-amp-books').text();
  const cache = z.record(z.string(), z.unknown()).parse(JSON.parse(data));
  const matches: z.infer<typeof record>[] = [];
  for (const value of Object.values(cache)) {
    if (typeof value !== 'string') continue;
    const payload = z.object({ d: z.array(z.unknown()) }).safeParse(JSON.parse(value));
    if (!payload.success) continue;
    for (const row of payload.data.d) {
      const parsed = record.safeParse(row);
      if (parsed.success && parsed.data.id === String(book.providerId)) matches.push(parsed.data);
    }
  }
  const hit = matches[0];
  if (!hit || matches.length !== 1 || hit.attributes.name !== book.appleDetail?.name ||
      hit.attributes.artistName !== book.author) return null;
  const narrators = cast(hit.attributes.narrator, hit.attributes.narratorNames);
  if (hit.relationships === null) return { narrators, ambiguousSeries: true };
  const series = hit.relationships?.['audio-book-series']?.data;
  if (!series?.length) return { narrators };
  const parsed = membership.safeParse(series[0]);
  if (series.length !== 1 || !parsed.success) return { narrators, ambiguousSeries: true };
  const { seriesName, sequenceNumber } = parsed.data.meta.seriesInfo;
  if (normalizedCredit(parsed.data.attributes.name) !== normalizedCredit(seriesName)) return { narrators, ambiguousSeries: true };
  return { narrators, series: seriesName, seriesSequence: Number(sequenceNumber) };
}

function detailUrl(book: ScoutBook) {
  const url = book.appleDetail?.url.split(/[?#]/, 1)[0];
  if (!url || !/^https:\/\/books\.apple\.com\/us\/audiobook\/[a-zA-Z0-9%._~-]+\/id[0-9]+$/.test(url)
      || !url.endsWith('/id' + book.providerId)) return;
  const parsed = new URL(url);
  if (parsed.href === url) return url;
}

function combine(book: ScoutBook, details: Details | null): ScoutBook {
  // Require a distinct title, series name and explicit positive book number.
  // Never guess from free text, search position or release date.
  const suffix = seriesSuffix(book.title);
  const narrators = details?.narrators;
  if (details?.ambiguousSeries) return { ...book, narrators };
  if (!suffix) return { ...book, ...details };
  const { series, seriesSequence } = suffix;
  if (details?.series && (normalizedCredit(series) !== normalizedCredit(details.series)
      || seriesSequence !== details.seriesSequence)) return { ...book, narrators };
  return { ...book, narrators, series, seriesSequence };
}

// Only follow a fixed prefix of the public results, before consulting any
// private feedback. Cache public credits only, never a personalized slate.
export function createScoutMetadata(request: typeof fetch) {
  const cache = new Map<string, { details: Details; expires: number }>();
  let active = 0;
  async function lookup(book: ScoutBook, signal: AbortSignal) {
    const url = detailUrl(book);
    if (!url) return null;
    const key = JSON.stringify([url, book.appleDetail!.name, book.author]);
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now()) return cached.details;
    if (active >= 6 || signal.aborted) return null;
    active++;
    try {
      const response = await request(url, { redirect: 'error', signal });
      if (!response.ok) { await response.body?.cancel(); return null; }
      const body = await readBoundedText(response, 1_000_000);
      if (!body || signal.aborted) return null;
      const details = parseAppleDetails(body, book);
      if (details) {
        if (cache.size >= 256) cache.delete(cache.keys().next().value!);
        cache.set(key, { details, expires: Date.now() + 6 * 60 * 60_000 });
      }
      return details;
    } catch {
      // The search result is still usable when its optional detail page fails.
      return null;
    } finally {
      active--;
    }
  }
  return async (catalog: ScoutBook[]) => {
    const signal = AbortSignal.timeout(4500);
    const results = catalog.map(book => combine(book, null));
    let cursor = 0;
    async function worker() {
      while (cursor < Math.min(12, catalog.length)) {
        const i = cursor++;
        const book = catalog[i]!;
        results[i] = combine(book, await lookup(book, signal));
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    return results;
  };
}
