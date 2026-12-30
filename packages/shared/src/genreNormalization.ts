export interface GenreAliasLookup {
  resolveAlias?: (normalizedForm: string) => string | null;
}

export interface GenreSuggestion {
  canonical: string;
  label: string;
  isAlias: boolean;
}

interface GenreEntry {
  canonical: string;
  label: string;
  aliases: readonly string[];
  parents?: readonly string[];
}

const GENRE_ENTRIES: readonly GenreEntry[] = [
  { canonical: 'science-fiction', label: 'Science Fiction', aliases: ['sci-fi', 'scifi', 'sci fi', 'sf', 'sci-fi-fiction', 'science-fiction-fiction'] },
  { canonical: 'fantasy', label: 'Fantasy', aliases: ['fantasies'] },
  { canonical: 'horror', label: 'Horror', aliases: ['scary', 'spooky', 'creepy', 'terrifying', 'frightening', 'macabre', 'chiller', 'chillers', 'ghost-stories', 'ghost-story'] },
  { canonical: 'mystery', label: 'Mystery', aliases: ['mysteries', 'whodunit', 'whodunnit', 'detective', 'detective-fiction', 'sleuth'] },
  { canonical: 'thriller', label: 'Thriller', aliases: ['thrillers', 'suspense', 'suspenseful', 'gripping', 'page-turner'] },
  { canonical: 'crime', label: 'Crime', aliases: ['crime-fiction', 'noir'] },
  { canonical: 'romance', label: 'Romance', aliases: ['romantic', 'love-stories', 'love-story'] },
  { canonical: 'humor', label: 'Humor', aliases: ['humour', 'comedy', 'comedic', 'funny', 'hilarious', 'satire', 'humorous'] },
  { canonical: 'young-adult', label: 'Young Adult', aliases: ['ya', 'teen', 'teens', 'teen-fiction', 'young-adult-fiction'] },
  { canonical: 'children', label: "Children's", aliases: ['childrens', 'kids', 'kid', 'juvenile', 'middle-grade'] },
  { canonical: 'nonfiction', label: 'Nonfiction', aliases: ['non-fiction', 'non fiction'] },
  { canonical: 'biography', label: 'Biography', aliases: ['biographies', 'bio', 'autobiography', 'autobiographies', 'memoir', 'memoirs', 'biography-memoir'], parents: ['nonfiction'] },
  { canonical: 'history', label: 'History', aliases: ['historical-nonfiction'], parents: ['nonfiction'] },
  { canonical: 'historical-fiction', label: 'Historical Fiction', aliases: ['hist-fic', 'histfic', 'historical'] },
  { canonical: 'self-help', label: 'Self-Help', aliases: ['selfhelp', 'self-improvement', 'personal-development', 'personal-growth'], parents: ['nonfiction'] },
  { canonical: 'business', label: 'Business', aliases: ['business-finance', 'entrepreneurship', 'management', 'leadership'], parents: ['nonfiction'] },
  { canonical: 'true-crime', label: 'True Crime', aliases: ['truecrime'], parents: ['nonfiction', 'crime'] },
  { canonical: 'science', label: 'Science', aliases: ['popular-science', 'pop-science', 'science-nature'], parents: ['nonfiction'] },
  { canonical: 'philosophy', label: 'Philosophy', aliases: [], parents: ['nonfiction'] },
  { canonical: 'psychology', label: 'Psychology', aliases: [], parents: ['nonfiction'] },
  { canonical: 'litrpg', label: 'LitRPG', aliases: ['lit-rpg', 'gamelit', 'game-lit', 'progression-fantasy'], parents: ['fantasy'] },
  { canonical: 'rom-com', label: 'Romantic Comedy', aliases: ['romcom', 'romantic-comedy'], parents: ['romance', 'humor'] },
  { canonical: 'romantasy', label: 'Romantasy', aliases: ['romantic-fantasy'], parents: ['romance', 'fantasy'] },
  { canonical: 'cozy-mystery', label: 'Cozy Mystery', aliases: ['cosy-mystery', 'cozy-mysteries'], parents: ['mystery'] },
  { canonical: 'urban-fantasy', label: 'Urban Fantasy', aliases: [], parents: ['fantasy'] },
  { canonical: 'epic-fantasy', label: 'Epic Fantasy', aliases: ['high-fantasy'], parents: ['fantasy'] },
  { canonical: 'dark-fantasy', label: 'Dark Fantasy', aliases: [], parents: ['fantasy'] },
  { canonical: 'hard-sci-fi', label: 'Hard Sci-Fi', aliases: ['hard-scifi', 'hard-science-fiction'], parents: ['science-fiction'] },
  { canonical: 'space-opera', label: 'Space Opera', aliases: [], parents: ['science-fiction'] },
  { canonical: 'military-sci-fi', label: 'Military Sci-Fi', aliases: ['military-scifi', 'military-science-fiction'], parents: ['science-fiction'] },
  { canonical: 'cyberpunk', label: 'Cyberpunk', aliases: [], parents: ['science-fiction'] },
  { canonical: 'dystopian', label: 'Dystopian', aliases: ['dystopia', 'post-apocalyptic'], parents: ['science-fiction'] },
  { canonical: 'psychological-thriller', label: 'Psychological Thriller', aliases: ['psych-thriller'], parents: ['thriller'] },
  { canonical: 'cosmic-horror', label: 'Cosmic Horror', aliases: ['lovecraftian', 'lovecraftian-horror'], parents: ['horror'] },
  { canonical: 'gothic-horror', label: 'Gothic Horror', aliases: ['gothic'], parents: ['horror'] },
  { canonical: 'supernatural-horror', label: 'Supernatural Horror', aliases: ['paranormal-horror'], parents: ['horror'] },
  { canonical: 'literary-fiction', label: 'Literary Fiction', aliases: ['lit-fic', 'litfic'] },
  { canonical: 'classics', label: 'Classics', aliases: ['classic', 'classic-literature', 'classic-fiction'] },
  { canonical: 'action', label: 'Action', aliases: [] },
  { canonical: 'adventure', label: 'Adventure', aliases: [] },
  { canonical: 'western', label: 'Western', aliases: ['westerns'] },
  { canonical: 'poetry', label: 'Poetry', aliases: ['poems'] },
  { canonical: 'drama', label: 'Drama', aliases: ['dramatic'] },
  { canonical: 'religion', label: 'Religion & Spirituality', aliases: ['spirituality', 'spiritual', 'faith'], parents: ['nonfiction'] },
  { canonical: 'health', label: 'Health & Wellness', aliases: ['wellness', 'fitness', 'health-fitness', 'health-wellness'], parents: ['nonfiction'] },
  { canonical: 'travel', label: 'Travel', aliases: ['travelogue'], parents: ['nonfiction'] },
  { canonical: 'cooking', label: 'Cooking', aliases: ['cookbooks', 'food', 'food-wine'], parents: ['nonfiction'] },
  { canonical: 'technology', label: 'Technology', aliases: ['tech', 'computers', 'computing'], parents: ['nonfiction'] },
  { canonical: 'politics', label: 'Politics', aliases: ['political', 'current-events', 'current-affairs'], parents: ['nonfiction'] },
  { canonical: 'sports', label: 'Sports', aliases: ['sport', 'sports-recreation'] },
  { canonical: 'erotica', label: 'Erotica', aliases: ['erotic', 'adult-romance'] },
  { canonical: 'manga', label: 'Manga', aliases: ['anime'] },
  { canonical: 'graphic-novels', label: 'Graphic Novels', aliases: ['graphic-novel', 'comics', 'comic-books'] },
  { canonical: 'short-stories', label: 'Short Stories', aliases: ['short-story', 'anthology', 'anthologies'] },
];

const AUTO_PARENT_SUFFIXES = new Set([
  'horror',
  'mystery',
  'thriller',
  'fantasy',
  'romance',
  'science-fiction',
  'crime',
  'western',
  'humor',
  'biography',
]);

const ALIAS_TO_CANONICAL = new Map<string, string>();
const CANONICAL_TO_LABEL = new Map<string, string>();
const CANONICAL_TO_PARENTS = new Map<string, readonly string[]>();

export function normalizeGenreSurface(raw: string): string {
  return raw
    .trim()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

for (const entry of GENRE_ENTRIES) {
  CANONICAL_TO_LABEL.set(entry.canonical, entry.label);
  ALIAS_TO_CANONICAL.set(normalizeGenreSurface(entry.canonical), entry.canonical);
  ALIAS_TO_CANONICAL.set(normalizeGenreSurface(entry.label), entry.canonical);
  for (const alias of entry.aliases) {
    const norm = normalizeGenreSurface(alias);
    if (norm) ALIAS_TO_CANONICAL.set(norm, entry.canonical);
  }
  if (entry.parents?.length) {
    CANONICAL_TO_PARENTS.set(entry.canonical, entry.parents);
  }
}

export const CANONICAL_GENRE_LABELS: readonly string[] = GENRE_ENTRIES.map((entry) => entry.label);

export function canonicalGenreLabel(key: string): string | null {
  return CANONICAL_TO_LABEL.get(key) ?? null;
}

export function splitCompoundGenres(raw: string): string[] {
  return raw
    .split(/[,;/|]|\s+(?:&|and)\s+|(?<=[a-z0-9]{2})&(?=[a-z0-9]{2})/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

function singularizeGenreForm(norm: string): string {
  const parts = norm.split('-');
  const last = parts.at(-1) ?? '';
  if (last.length > 3 && !/(?:ss|us|is)$/.test(last)) {
    if (last.length > 4 && last.endsWith('ies')) {
      parts[parts.length - 1] = `${last.slice(0, -3)}y`;
    } else if (last.length > 4 && /(?:sses|shes|ches|xes|zes)$/.test(last)) {
      parts[parts.length - 1] = last.slice(0, -2);
    } else if (last.endsWith('s')) {
      parts[parts.length - 1] = last.slice(0, -1);
    }
  }
  return parts.join('-');
}

export function canonicalizeGenreTerm(raw: string, lookup?: GenreAliasLookup): string {
  const norm = normalizeGenreSurface(raw);
  if (!norm) return '';

  const resolvedDirect = lookup?.resolveAlias?.(norm);
  if (resolvedDirect) {
    const resolvedNorm = normalizeGenreSurface(resolvedDirect);
    if (resolvedNorm) return ALIAS_TO_CANONICAL.get(resolvedNorm) ?? resolvedNorm;
  }

  const builtInDirect = ALIAS_TO_CANONICAL.get(norm);
  if (builtInDirect) return builtInDirect;

  const sing = singularizeGenreForm(norm);
  if (sing !== norm) {
    const resolvedSing = lookup?.resolveAlias?.(sing);
    if (resolvedSing) {
      const resolvedNorm = normalizeGenreSurface(resolvedSing);
      if (resolvedNorm) return ALIAS_TO_CANONICAL.get(resolvedNorm) ?? resolvedNorm;
    }
    const builtInSing = ALIAS_TO_CANONICAL.get(sing);
    if (builtInSing) return builtInSing;
  }

  return sing;
}

export function preferenceGenreKeys(raw: string, lookup?: GenreAliasLookup): string[] {
  const keys = new Set<string>();
  for (const part of splitCompoundGenres(raw)) {
    const key = canonicalizeGenreTerm(part, lookup);
    if (key) keys.add(key);
  }
  return [...keys];
}

export function bookGenreKeys(raw: string, lookup?: GenreAliasLookup): string[] {
  const keys = new Set<string>();
  for (const part of splitCompoundGenres(raw)) {
    const key = canonicalizeGenreTerm(part, lookup);
    if (!key) continue;
    keys.add(key);

    const parents = CANONICAL_TO_PARENTS.get(key);
    if (parents) {
      for (const parent of parents) keys.add(parent);
    }

    const tokens = normalizeGenreSurface(part).split('-').filter(Boolean);
    if (tokens.length >= 2) {
      for (const suffixLen of [1, 2]) {
        if (tokens.length <= suffixLen) continue;
        const suffix = tokens.slice(-suffixLen).join('-');
        const suffixCanonical = ALIAS_TO_CANONICAL.get(suffix);
        if (suffixCanonical && AUTO_PARENT_SUFFIXES.has(suffixCanonical)) {
          keys.add(suffixCanonical);
        }
      }
    }
  }
  return [...keys];
}

export function suggestCanonicalGenre(raw: string, libraryGenres?: readonly string[]): GenreSuggestion | null {
  const trimmed = raw.trim();
  if (!trimmed || splitCompoundGenres(trimmed).length > 1) return null;

  const canonical = canonicalizeGenreTerm(trimmed);
  if (!canonical) return null;

  const lowered = trimmed.toLowerCase();
  const exactLib = libraryGenres?.find((genre) => genre.trim().toLowerCase() === lowered);
  if (exactLib) {
    return { canonical, label: exactLib.trim(), isAlias: false };
  }

  const builtInLabel = CANONICAL_TO_LABEL.get(canonical);
  if (builtInLabel && lowered === builtInLabel.toLowerCase()) {
    return { canonical, label: builtInLabel, isAlias: false };
  }

  const matchingLib = libraryGenres?.find((genre) => {
    const candidate = genre.trim();
    if (!candidate || splitCompoundGenres(candidate).length > 1) return false;
    return canonicalizeGenreTerm(candidate) === canonical;
  });
  if (matchingLib) {
    return { canonical, label: matchingLib.trim(), isAlias: true };
  }

  if (builtInLabel) {
    return { canonical, label: builtInLabel, isAlias: true };
  }

  return null;
}
