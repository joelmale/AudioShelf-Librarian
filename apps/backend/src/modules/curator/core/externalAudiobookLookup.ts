import { z } from 'zod';
import { editionEvidence, type Edition } from './edition.js';

export interface ExternalAudiobookCandidate {
  title: string;
  author: string;
  reason: string;
}

export interface VerifiedExternalAudiobook extends ExternalAudiobookCandidate {
  description: string | null;
  durationSeconds: number | null;
  genre: string | null;
  coverUrl: string | null;
  storeUrl: string | null;
}

export interface ExternalAudiobookVerifier {
  verify(
    candidate: ExternalAudiobookCandidate,
    constraints?: { maxDurationHours?: number | null },
  ): Promise<VerifiedExternalAudiobook | null>;
}

interface ItunesAudiobook {
  collectionName?: string;
  artistName?: string;
  description?: string;
  trackTimeMillis?: number;
  primaryGenreName?: string;
  artworkUrl100?: string;
  collectionViewUrl?: string;
}

const itunesPayloadSchema = z.object({
  results: z.array(z.object({
    collectionName: z.string().max(500).optional(),
    artistName: z.string().max(500).optional(),
    description: z.string().max(20_000).optional(),
    trackTimeMillis: z.number().finite().nonnegative().optional(),
    primaryGenreName: z.string().max(200).optional(),
    artworkUrl100: z.string().max(2_048).optional(),
    collectionViewUrl: z.string().max(2_048).optional(),
  }).passthrough()).max(5),
});

function cleanEditionMarker(title: string): string {
  return title
    .replace(/[([](?:un)?abridged(?:\s+edition)?[)\]]/gi, '')
    .replace(/[\s,:;–—-]+(?:un)?abridged(?:\s+edition)?\s*$/i, '')
    .trim();
}

function candidateMatches(candidate: ExternalAudiobookCandidate, result: ItunesAudiobook): boolean {
  const wantedTitle = cleanEditionMarker(candidate.title);
  const foundTitle = cleanEditionMarker(result.collectionName ?? '');
  const foundAuthor = result.artistName ?? '';
  return Boolean(wantedTitle && foundTitle && candidate.author && foundAuthor)
    && wantedTitle === foundTitle
    && candidate.author === foundAuthor;
}

const verifierOptionsSchema = z.object({
  timeoutMs: z.number().int().positive().max(120_000).default(10_000),
  maxResponseBytes: z.number().int().positive().max(2_000_000).default(256_000),
});

const verifierConstraintsSchema = z.object({
  maxDurationHours: z.number().positive().max(100).nullable().optional(),
});

export async function readBoundedText(response: Response, maxResponseBytes: number): Promise<string | null> {
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (!Number.isFinite(declared) || declared < 0 || declared > maxResponseBytes) {
      await response.body?.cancel();
      return null;
    }
  }
  if (!response.body) return null;

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxResponseBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function readBoundedJson(response: Response, maxResponseBytes: number): Promise<unknown> {
  const body = await readBoundedText(response, maxResponseBytes);
  return body === null ? null : JSON.parse(body) as unknown;
}

const scoutItem = z.object({
  wrapperType: z.literal('audiobook'),
  collectionId: z.number().int().positive().safe(),
  collectionName: z.string().trim().min(1).max(500),
  artistName: z.string().trim().min(1).max(500),
  primaryGenreName: z.string().trim().min(1).max(200).optional(),
  trackTimeMillis: z.number().positive().finite().optional(),
  collectionExplicitness: z.enum(['notExplicit', 'cleaned']),
  collectionViewUrl: z.string().max(2048).optional().catch(undefined),
});

export interface ScoutBook extends Edition {
  appleDetail?: { url: string; name: string };
  narrators?: string[];
  series?: string;
  seriesSequence?: number;
  providerId: number;
  title: string;
  author: string;
  genre: string | null;
  durationSeconds: number | null;
}

// Only the listener's explicit search text leaves the server. Never forward
// headers, library examples or inferred preferences to a catalog provider.
export async function searchScoutCatalog(query: string, request: typeof fetch): Promise<ScoutBook[]> {
  const url = new URL('https://itunes.apple.com/search');
  url.search = new URLSearchParams({ term: query, media: 'audiobook', limit: '40', explicit: 'No' }).toString();
  const response = await request(url.href, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
  if (!response.ok) throw new Error('Catalog unavailable');
  const payload = z.object({ results: z.array(z.unknown()).max(200) })
    .parse(await readBoundedJson(response, 1_000_000));
  const books: ScoutBook[] = [];
  // Apple can exceed the requested limit. Bound both parsing and ranking.
  for (const entry of payload.results.slice(0, 40)) {
    const result = scoutItem.safeParse(entry);
    if (!result.success) continue;
    const item = result.data;
    const title = cleanEditionMarker(item.collectionName);
    if (title) books.push({
      ...editionEvidence(item.collectionName),
      ...(item.collectionViewUrl && { appleDetail: { url: item.collectionViewUrl, name: item.collectionName } }),
      title, providerId: item.collectionId, author: item.artistName,
      genre: item.primaryGenreName ?? null,
      durationSeconds: item.trackTimeMillis ? item.trackTimeMillis / 1000 : null,
    });
  }
  return books;
}

export function createItunesAudiobookVerifier(options: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
} = {}): ExternalAudiobookVerifier {
  const fetchImpl = options.fetchImpl ?? fetch;
  const { timeoutMs, maxResponseBytes } = verifierOptionsSchema.parse({
    timeoutMs: options.timeoutMs,
    maxResponseBytes: options.maxResponseBytes,
  });

  return {
    async verify(candidate, constraints = {}): Promise<VerifiedExternalAudiobook | null> {
      try {
        const verifiedConstraints = verifierConstraintsSchema.parse(constraints);
        const term = encodeURIComponent(`${candidate.title} ${candidate.author}`);
        const response = await fetchImpl(
          `https://itunes.apple.com/search?term=${term}&media=audiobook&limit=5`,
          { signal: AbortSignal.timeout(timeoutMs) },
        );
        if (!response.ok) return null;

        const parsed = itunesPayloadSchema.safeParse(await readBoundedJson(response, maxResponseBytes));
        if (!parsed.success) return null;
        const match = parsed.data.results.find((item) => candidateMatches(candidate, item));
        if (!match?.collectionName || !match.artistName) return null;

        const durationSeconds = match.trackTimeMillis === undefined
          ? null
          : Math.round(match.trackTimeMillis / 1000);
        const maxDurationHours = verifiedConstraints.maxDurationHours ?? null;
        // A strict duration constraint requires affirmative evidence. Unknown
        // runtime is preserved as null when unconstrained, but cannot be
        // represented as satisfying a bound that iTunes did not substantiate.
        if (maxDurationHours !== null
          && (durationSeconds === null || durationSeconds > maxDurationHours * 3600)) return null;

        return {
          title: cleanEditionMarker(match.collectionName),
          author: match.artistName,
          reason: candidate.reason,
          description: match.description ?? null,
          durationSeconds,
          genre: match.primaryGenreName ?? null,
          coverUrl: match.artworkUrl100?.replace('100x100bb', '300x300bb') ?? null,
          storeUrl: match.collectionViewUrl ?? null,
        };
      } catch {
        // Verification is deliberately per candidate: transport failures,
        // timeouts, and malformed bodies drop one result without aborting the
        // rest of the recommendation response.
        return null;
      }
    },
  };
}
