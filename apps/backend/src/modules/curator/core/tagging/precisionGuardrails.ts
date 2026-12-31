import type { Book, TagCategory } from '../types.js';

export const COMPOSE_GUARDRAILS_VERSION = 1;

export const MOOD_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ['meditative', 'philosophical', 'contemplative', 'reflective'],
];

const MOOD_SYNONYM_MAP = new Map<string, readonly string[]>();
for (const group of MOOD_SYNONYM_GROUPS) {
  for (const term of group) {
    MOOD_SYNONYM_MAP.set(
      term,
      group.filter((candidate) => candidate !== term),
    );
  }
}

/** Return sibling mood terms for `tag` (excluding `tag` itself), or an empty list. */
export function moodSynonymsFor(tag: string): readonly string[] {
  return MOOD_SYNONYM_MAP.get(tag.trim().toLowerCase()) ?? [];
}

export type ContradictionReason =
  | 'nonfiction-speculative-conflict'
  | 'pure-fantasy-scifi-conflict';

const NONFICTION_GENRE_RE =
  /\b(?:non[\s-]?fiction|nature|history|biography|memoir|autobiography|business|economics|self[\s-]?help|self[\s-]?development|essays|true\s+crime|travel|reference|politics|journalism|health|psychology|cookbooks?|religion|spirituality|education)\b|\bscience\b(?!\s+fiction)/i;

const SCIENCE_NONFICTION_RE = /\b(?:science|physics|astronomy|cosmology)\b(?!\s+fiction)/i;

const FICTION_GENRE_RE =
  /(?<!non[\s-])\bfiction\b|\b(?:sci[\s-]?fi|science\s+fiction|science\s+fantasy|sci[\s-]?fantasy|space\s+fantasy|fantasy|novel|mystery|thriller|horror|romance|young\s+adult|dystopian|cyberpunk|space\s+opera|adventure|litrpg|steampunk|suspense|short\s+stories|anthology|classics|time[\s-]travel|space[\s-]travel|alternate\s+history|speculative|post[\s-]?apocalyptic|paranormal|supernatural|magical\s+realism|western|mythology|folklore|fairy\s+tales?|drama|war)\b/i;

const FANTASY_GENRE_RE = /\bfantasy\b|sword\s*(?:&|and)\s*sorcery/i;
const SCIFI_GENRE_RE =
  /\b(?:sci[\s-]?fi|science\s+fiction|science\s+fantasy|sci[\s-]?fantasy|space\s+fantasy|space\s+opera|cyberpunk|dystopian|post[\s-]?apocalyptic|steampunk|speculative)\b/i;
const SCIFI_CUE_RE =
  /\b(?:spaceships?|starships?|spacecraft|space\s+stations?|interstellar|galactic|galaxy|extraterrestrial|aliens?|planetary|planets?|orbital|orbiting|cybernetic|cyborgs?|androids?|robots?|robotic|ftl|hyperspace|hyperdrive|wormholes?|warp\s+drive|astronauts?|cosmonauts?|colony\s+ship|generation\s+ship|terraforming|artificial\s+intelligence|outer\s+space|quantum|clones?)\b/i;

const SCIENCE_ALLOWED_THEMES = new Set(['time-travel', 'faster-than-light']);

const NONFICTION_BLOCKED_TAGS: Partial<Record<TagCategory, ReadonlySet<string>>> = {
  genre: new Set([
    'space-opera',
    'military-sci-fi',
    'hard-sci-fi',
    'cyberpunk',
    'high-fantasy',
    'epic-fantasy',
    'urban-fantasy',
    'dark-fantasy',
    'sword-and-sorcery',
    'litrpg',
  ]),
  theme: new Set([
    'first-contact',
    'time-travel',
    'faster-than-light',
    'alien-invasion',
    'magic-system',
  ]),
  trope: new Set(['hard-magic', 'soft-magic', 'chosen-one']),
};

const PURE_FANTASY_BLOCKED_SCIFI_TAGS: Partial<Record<TagCategory, ReadonlySet<string>>> = {
  genre: new Set(['space-opera', 'military-sci-fi', 'hard-sci-fi', 'cyberpunk']),
  theme: new Set(['first-contact']),
};

export type GuardrailBookInput = Pick<Book, 'title' | 'genres' | 'description' | 'descriptionEnriched'>;

export function isClearNonFiction(genres: readonly string[]): boolean {
  if (genres.length === 0) return false;
  const joined = genres.join(' | ');
  if (FICTION_GENRE_RE.test(joined)) return false;
  return NONFICTION_GENRE_RE.test(joined);
}

export function isPureFantasyWithoutScifiEvidence(book: GuardrailBookInput): boolean {
  if (book.genres.length === 0) return false;
  const joined = book.genres.join(' | ');
  if (!FANTASY_GENRE_RE.test(joined)) return false;
  if (SCIFI_GENRE_RE.test(joined)) return false;
  const text = `${book.title} ${book.description?.trim() || book.descriptionEnriched?.trim() || ''}`;
  return !SCIFI_CUE_RE.test(text);
}

/**
 * Filter speculative/sci-fi tags that directly contradict unambiguous book
 * genres and description evidence.
 */
export function filterContradictoryTags<T extends { tag: string; category: TagCategory }>(
  book: GuardrailBookInput,
  tags: readonly T[],
): { kept: T[]; dropped: Array<{ tag: T; reason: ContradictionReason }> } {
  const nonFiction = isClearNonFiction(book.genres);
  const scienceNonFiction = nonFiction && SCIENCE_NONFICTION_RE.test(book.genres.join(' | '));
  const pureFantasy = !nonFiction && isPureFantasyWithoutScifiEvidence(book);

  const kept: T[] = [];
  const dropped: Array<{ tag: T; reason: ContradictionReason }> = [];

  for (const entry of tags) {
    const normTag = entry.tag.trim().toLowerCase();
    if (
      nonFiction &&
      NONFICTION_BLOCKED_TAGS[entry.category]?.has(normTag) &&
      !(scienceNonFiction && entry.category === 'theme' && SCIENCE_ALLOWED_THEMES.has(normTag))
    ) {
      dropped.push({ tag: entry, reason: 'nonfiction-speculative-conflict' });
      continue;
    }
    if (pureFantasy && PURE_FANTASY_BLOCKED_SCIFI_TAGS[entry.category]?.has(normTag)) {
      dropped.push({ tag: entry, reason: 'pure-fantasy-scifi-conflict' });
      continue;
    }
    kept.push(entry);
  }

  return { kept, dropped };
}
