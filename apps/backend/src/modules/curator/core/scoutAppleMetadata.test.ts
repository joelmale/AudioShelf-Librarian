import { expect, it, vi } from 'vitest';
import { createScoutMetadata } from './scoutAppleMetadata.js';
import type { ScoutBook } from './externalAudiobookLookup.js';

function candidate(id = 42, title = 'Crossing'): ScoutBook {
  return { title, providerId: id, author: 'Bay', durationSeconds: null, genre: null,
    appleDetail: { url: 'https://books.apple.com/us/audiobook/crossing/id' + id + '?uo=4', name: title } };
}

const series = (number: string) => ({
  type: 'audio-book-series', attributes: { name: 'Harbor' },
  meta: { seriesInfo: { seriesName: 'Harbor', sequenceNumber: number } },
});

function record(id = 42, title = 'Crossing') {
  return { id: String(id), type: 'audio-books', attributes: {
    name: title, artistName: 'Bay', narrator: 'A. Reader', narratorNames: 'A. Reader, B. Voice & C. Jones, Jr.',
  }, relationships: { 'audio-book-series': { data: [series('2')] } } };
}

function page(...d: unknown[]) {
  const cache = JSON.stringify({ lookup: JSON.stringify({ d }) });
  return new Response('<script type="fastboot/shoebox" id="shoebox-media-api-cache-amp-books">' + cache + '</script>');
}

it('extracts only the exact Apple edition, strips tracking and caches public credits', async () => {
  const request = vi.fn(async () => page(record(22), record()));
  const enrich = createScoutMetadata(request);
  const result = await enrich([candidate()]);
  expect(result[0]).toMatchObject({ narrators: ['A. Reader', 'B. Voice', 'C. Jones, Jr.'], series: 'Harbor', seriesSequence: 2 });
  expect(await enrich([candidate()])).toEqual(result);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('https://books.apple.com/us/audiobook/crossing/id42',
    { redirect: 'error', signal: expect.any(AbortSignal) });
  expect((await enrich([{ ...candidate(), author: 'Different' }]))[0]?.narrators).toBeUndefined();
});

it('rejects unrelated, ambiguous, malformed and oversize records without losing search results', async () => {
  for (const response of [page(record(43)), page(record(42, 'Other')), page(record(), record()),
    page({ ...record(), type: 'books' }), new Response('unavailable', { status: 503 }),
    new Response('bad page'), new Response('x'.repeat(1_000_001))]) {
    const enrich = createScoutMetadata(async () => response);
    expect(await enrich([candidate()])).toEqual([candidate()]);
  }
});

it('limits requests and never follows a mismatched, untrusted or malformed detail URL', async () => {
  const request = vi.fn(async () => { throw new Error('timeout'); });
  const enrich = createScoutMetadata(request);
  const urls = ['https://books.apple.com.evil.test/us/audiobook/x/id42',
    'https://books.apple.com/us/audiobook/x/id43', 'https://books.apple.com/us/audiobook/../id42',
    'http://books.apple.com/us/audiobook/x/id42', 'https://books.apple.com@other.test/us/audiobook/x/id42'];
  await enrich(urls.map(url => ({ ...candidate(), appleDetail: { name: 'Crossing', url } })));
  expect(request).not.toHaveBeenCalled();
  expect(await enrich(Array.from({ length: 40 }, (_, i) => candidate(i + 1)))).toHaveLength(40);
  expect(request).toHaveBeenCalledTimes(12);
});

it('uses explicit title labels and refuses conflicting series numbers and fractional positions', async () => {
  const title = 'Crossing: Harbor, Book 3';
  const enrich = createScoutMetadata(async () => page(record(42, title)));
  expect((await enrich([candidate(42, title)]))[0]?.series).toBeUndefined();
  const entry = record();
  entry.relationships['audio-book-series'].data = [series('1.5')];
  const partial = createScoutMetadata(async () => page(entry));
  const [book] = await partial([candidate()]);
  expect(book?.narrators).toContain('B. Voice');
  expect(book?.seriesSequence).toBeUndefined();
  entry.attributes.name = title;
  expect((await partial([candidate(42, title)]))[0]?.series).toBeUndefined();
  entry.relationships['audio-book-series'].data = [series('2'), series('3')];
  const ambiguous = createScoutMetadata(async () => page(entry));
  expect((await ambiguous([candidate(42, title)]))[0]?.series).toBeUndefined();
  const noDetail = createScoutMetadata(async () => { throw new Error('offline'); });
  const [labeled, unknown] = await noDetail([candidate(42, title), candidate(43, 'Crossing: Harbor, Book 2.5')]);
  expect(labeled).toMatchObject({ series: 'Harbor', seriesSequence: 3 });
  expect(unknown?.series).toBeUndefined();
});

it('cancels a detail body whose declared size exceeds the budget', async () => {
  const cancel = vi.fn();
  const enrich = createScoutMetadata(async () => new Response(new ReadableStream({ cancel }),
    { headers: { 'content-length': '2000000' } }));
  expect(await enrich([candidate()])).toEqual([candidate()]);
  expect(cancel).toHaveBeenCalledOnce();
});
