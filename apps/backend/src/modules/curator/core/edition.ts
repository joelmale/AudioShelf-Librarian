import { z } from 'zod';

// Use the same labels for ABS fields, explicit catalog edition labels,
// saved filters and the Describe interpreter. Never infer from a storefront.
const names = new Map<string, string>();
const labels = new Intl.DisplayNames('en', { type: 'language', fallback: 'none' });
const codes = [
  'af', 'ar', 'az', 'be', 'bg', 'bn', 'bs', 'ca', 'cs', 'cy', 'da', 'de', 'el', 'en', 'es', 'et',
  'eu', 'fa', 'fi', 'fr', 'ga', 'gl', 'gu', 'he', 'hi', 'hr', 'hu', 'hy', 'id', 'is', 'it', 'ja',
  'ka', 'kn', 'ko', 'lt', 'lv', 'ml', 'mr', 'ms', 'nb', 'ne', 'nl', 'nn', 'no', 'pa', 'pl', 'pt',
  'ro', 'ru', 'sk', 'sl', 'sq', 'sr', 'sv', 'sw', 'ta', 'te', 'th', 'tr', 'uk', 'ur', 'vi', 'zh',
];
for (const code of codes) {
  const label = labels.of(code);
  if (!label) continue;
  names.set(code, label);
  names.set(label.toLowerCase(), label);
  const native = new Intl.DisplayNames(code, { type: 'language' }).of(code);
  if (native) names.set(native.toLowerCase(), label);
}
export const scoutLanguages = [...new Set(names.values())].sort();

export function languageName(value: string | null | undefined): string | null {
  const key = value?.normalize('NFC').trim().toLowerCase();
  if (!key) return null;
  const direct = names.get(key);
  if (direct) return direct;
  // Intl canonicalizes common three-letter codes (eng, spa, fra, ...) and
  // regional forms. Reject lists, arbitrary text and locale extensions.
  if (!/^[a-z]{2,3}(?:[-_][a-z]{4})?(?:[-_](?:[a-z]{2}|\d{3}))?$/.test(key)) return null;
  try {
    return names.get(new Intl.Locale(key.replaceAll('_', '-')).language) ?? null;
  } catch {
    return null;
  }
}

export const languageFilter = z.string().trim().min(1).max(80)
  .transform(languageName).pipe(z.string());

export interface Edition {
  language?: string | null;
  abridged?: boolean | null;
}

export function matchesEdition(book: Edition, filter: Edition) {
  return (filter.language == null || book.language === filter.language)
    && (filter.abridged == null || book.abridged === filter.abridged);
}

// Only terminal edition labels count. Do not classify a work like
// "The Unabridged Journals" from a word in its title. Conflicts stay unknown.
export function editionEvidence(title: string, metadata: Edition = {}) {
  return parseEditionTitle(title, metadata).edition;
}

export function parseEditionTitle(title: string, metadata: Edition = {}) {
  const languages = new Set<string | null>();
  const formats = new Set<boolean>();
  if (metadata.language) languages.add(languageName(metadata.language));
  if (typeof metadata.abridged === 'boolean') formats.add(metadata.abridged);
  let rest = title.trim();
  while (rest) {
    const suffix = rest.match(/(?:\(([^()]*)\)|\[([^[\]]*)\]|[,:;–—-]\s*((?:un)?abridged(?: edition)?))$/i);
    if (!suffix) break;
    const text = (suffix[1] ?? suffix[2] ?? suffix[3] ?? '').trim();
    const format = text.match(/^(un)?abridged(?: edition)?$/i);
    const language = text.match(/^(.+?) (?:edition|language edition)$/i);
    if (format) formats.add(!format[1]);
    else if (language && languageName(language[1])) languages.add(languageName(language[1]));
    else break;
    rest = rest.slice(0, suffix.index).trimEnd();
  }
  return { title: rest, edition: {
    language: languages.size === 1 ? [...languages][0] ?? null : null,
    abridged: formats.size === 1 ? [...formats][0] ?? null : null,
  } };
}
