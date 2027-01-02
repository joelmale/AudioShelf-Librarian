import { canonicalGenreLabel, canonicalizeGenreTerm } from '@audioshelf/shared';
import { languageName, scoutLanguages, type Edition } from '../edition.js';
import type { ScoutBook } from '../externalAudiobookLookup.js';

export interface ScoutTurn extends Edition { query: string; maxHours?: number }

export interface ScoutIntent extends Edition {
  topic: string;
  author?: string;
  narrator?: string;
  nextSeries?: string;
  reference?: string;
  excluded: string[];
  maxHours?: number;
  strict: boolean;
  mood?: string;
  coastal: boolean;
}

type Clarification = { clarification: string };

const numbers = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven',
  'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen',
  'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const duration = /\b(under|less than|shorter than|at most|up to|no more than|within)\s+(\d+(?:\.\d+)?|[a-z]+)\s*(?:hours?|hrs?|h)\b/gi;
const timeHelp = 'Please use a single upper limit such as “under ten hours” or “at most 8 hours”.';
const genreHelp = 'Which genre should I leave out? Try “no horror” or “no romance or thrillers”.';

const languageNames = scoutLanguages.join('|');
const spokenLanguage = new RegExp(
  '\\b(?:(?:only )?in (' + languageNames + ')|(' + languageNames + ')[ -](?:language|edition))\\b', 'gi');
const unclearEdition = new RegExp(
  '\\b(?:no|not|without|avoid|except|exclude|neither|nor|or) ' +
  '(?:an? )?(?:in )?(?:(?:un)?abridged|' + languageNames + ')\\b', 'i');
const multipleLanguages = new RegExp('\\bin (?:' + languageNames + ') (?:and|or) (?:' + languageNames + ')\\b', 'i');
const formatPhrase = /\b(?:only )?(unabridged|abridged)(?: edition)?(?: only)?\b/gi;
const editionHelp = 'Choose one language and one edition type. Start a new search to change a previous requirement.';

function limit(plan: ScoutIntent, hours: number, strict: boolean) {
  if (plan.maxHours === undefined || hours < plan.maxHours || (hours === plan.maxHours && strict)) {
    plan.maxHours = hours;
    plan.strict = strict;
  }
}

// Replay only the explicitly submitted turns. A fresh request has no implicit
// history, and these preferences never become part of the listener profile.
export function interpretScout(turns: readonly ScoutTurn[], scope: 'catalog' | 'library' = 'catalog'): ScoutIntent | Clarification {
  const plan: ScoutIntent = { topic: '', excluded: [], strict: false, coastal: false };
  for (const turn of turns) {
    let text = turn.query.replace(/\s+/g, ' ').trim();
    text = text.replace(/^i(?:'d|’d| would) like\s+/i, '')
      .replace(/\b(?:by|near|at) the (?:sea|beach|coast)\b/gi, 'coastal')
      .replace(/\b(?:written by|authored by)\b/gi, 'by');
    text = text.replace(/\b(?:i )?(?:(?:do not|don['’]t) (?:want|include|give me)|excluding|anything but|other than|apart from|but not|nothing|skip|except for|free of|leave out|steer clear of)\s+/gi, 'no ');
    const languages = new Set([plan.language, turn.language].filter(Boolean));
    const formats = new Set([plan.abridged, turn.abridged].filter(value => value != null));
    // A negative or disjunctive request cannot safely be treated as a
    // positive edition requirement. Ask before any catalog lookup.
    if (unclearEdition.test(text) || multipleLanguages.test(text)) {
      return { clarification: editionHelp };
    }
    text = text.replace(spokenLanguage, (_, spoken: string, edition: string) => {
      languages.add(languageName(spoken ?? edition));
      return ',';
    }).replace(formatPhrase, (_, phrase: string) => {
      formats.add(phrase.toLowerCase() === 'abridged');
      return ',';
    });
    if (languages.size > 1 || formats.size > 1 || /\b(?:language|abridg\w*|unabridg\w*)\b/i.test(text)) {
      return { clarification: editionHelp };
    }
    if (languages.size) plan.language = [...languages][0];
    if (formats.size) plan.abridged = [...formats][0];
    if (turn.maxHours !== undefined) limit(plan, turn.maxHours, false);
    const times = [...text.matchAll(duration)];
    if (times.length > 1) return { clarification: timeHelp };
    for (const [phrase, comparison, amount] of times) {
      const hours = Number(amount) || numbers.indexOf(amount!.toLowerCase());
      if (hours <= 0 || hours > 100 || /(?:[\d.-]|minus )$/i.test(text.slice(0, text.indexOf(phrase)))) {
        return { clarification: timeHelp };
      }
      limit(plan, hours, /^(under|less than|shorter than)$/i.test(comparison!));
      text = text.replace(phrase, ',');
    }
    if (/\b(?:hours?|hrs?|minutes?|mins?|under|at least|at most|shorter than|longer than)\b|\d(?:h|m)\b/i.test(text)) {
      return { clarification: timeHelp };
    }

    // Narrator names are local constraints, never author or topic terms.
    const narrator = text.match(/\b(?:narrated|read) by ([\p{L}\p{M} .’'-]+?)(?=\s*(?:[,;!?]|$))/iu);
    if (narrator) {
      const value = narrator[1]!.trim().replace(/\.$/, '');
      const before = text.slice(0, narrator.index).trim();
      if (!/\p{L}/u.test(value) || /\b(?:and|or|but|no|not|by|without|except|avoid|exclude)\b/i.test(value) ||
          /\b(?:no|not|without|except|avoid|exclude|never|nor|or)\b[^,;!?]*$/i.test(before) ||
          (plan.narrator && !same(plan.narrator, value))) {
        return { clarification: 'Please name one required narrator after “narrated by”.' };
      }
      plan.narrator = value;
      text = text.replace(narrator[0], ',');
    }
    const next = text.match(/^next in (?:the )?([^,;!?]+?) series[.,!?\s]*$/i);
    if (next && (!plan.nextSeries || same(plan.nextSeries, next[1]!))) {
      plan.nextSeries = next[1]!.trim();
      text = '';
    }
    if (/\b(?:narrat\w*|read by|standalone|series|volume)\b/i.test(text)) {
      return { clarification: 'Try “Mystery narrated by Robin Miles” or “Next in the Harbor series”.' };
    }

    // Split clauses before extracting a name so a later exclusion cannot
    // accidentally become part of the required author or public lookup.
    text = text.replace(/\b(?:and |but )?(?:still )?(no|without|avoid|exclude|not|except|by|like|similar to|in the style of)\s+/gi,
        (_, op: string) => ',' + op.toLowerCase() + ' ');
    const terms: string[] = [];
    let exclusionList = false;
    for (const part of text.split(/[,;!?]/)) {
      const clause = part.trim().replace(/[.]+$/, '').replace(/\s+(?:and|but)$/i, '');
      if (!clause) continue;
      const negative = clause.match(/^(?:no|without|avoid|exclude|not|except)\s+(.+)/i);
      // A comma following an exclusion can continue that list. Never turn
      // an ambiguous continuation into a positive search term.
      if (negative || (exclusionList && !/^(?:by|like|similar to|in the style of)\s/i.test(clause))) {
        exclusionList = true;
        const labels = negative?.[1] ?? clause.replace(/^(?:and|or)\s+/i, '');
        for (const raw of labels.split(/\s+(?:and|or)\s+|[&/]/i)) {
          const label = canonicalGenreLabel(canonicalizeGenreTerm(raw));
          if (!label) return { clarification: genreHelp };
          if (!plan.excluded.includes(label)) plan.excluded.push(label);
        }
        continue;
      }
      exclusionList = false;
      const name = clause.match(/^(by|like|similar to|in the style of)\s+(.+)/i);
      if (name) {
        const key = name[1]!.toLowerCase() === 'by' ? 'author' : 'reference';
        const value = name[2]!.trim();
        if (!/[\p{L}]/u.test(value) || /\b(?:or|and|but)\b/i.test(value) || (plan[key] && !same(plan[key], value))) {
          return { clarification: 'Please use one author after “by” or one style reference after “like”. Start a new search to change it.' };
        }
        plan[key] = value;
        continue;
      }
      if (/\b(?:no|not|without|except|avoid|exclude|excluding|never|only|must|by|like|neither|nor|minus|don['’]t|cannot|won['’]t|free)\b/i.test(clause)) {
        return { clarification: 'Try “by” for a required author, “like” for a style reference, or “no” followed by a genre.' };
      }
      const words = clause.toLowerCase()
        .replace(/\b(?:beachy|beach|seaside|coastal|oceanfront)\b/g, () => { plan.coastal = true; return ' '; })
        .replace(/\b(?:lighter|lighthearted|light|cozy|cosy|gritty|dark|darker|funny|uplifting|suspenseful)\b/g, mood => {
          plan.mood = ({ lighter: 'lighthearted', light: 'lighthearted', darker: 'dark', cosy: 'cozy' } as Record<string, string>)[mood] ?? mood;
          return ' ';
        })
        .replace(/\b(?:i(?:'d|’d)?|please|want|would|recommend|suggest|give|find|show|me|something|some|looking|for|a|an|the|novels?|stories|story|protagonist|audiobooks?|books?|make|it|more|still|and|but|with|at|in|set|on|that|is|to|listen)\b/g, ' ')
        .replace(/\s+/g, ' ').trim();
      if (words) terms.push(words.replace(/\bdetective(?: fiction)?\b/g, 'mystery'));
    }
    if (terms.length) plan.topic = terms.join(' ');
  }
  if (scope === 'catalog' && !plan.topic && !plan.nextSeries && !plan.author && !plan.reference && !plan.mood && !plan.coastal) {
    return { clarification: 'What kind of audiobook would you like? Add a topic, author or style reference.' };
  }
  return plan;
}

const same = (a: string, b: string) => a.normalize('NFC').trim().toLowerCase() === b.normalize('NFC').trim().toLowerCase();

export function fitsScoutIntent(book: ScoutBook, intent: ScoutIntent): boolean {
  if (intent.narrator && !book.narrators?.some(name => same(name, intent.narrator!))) return false;
  if (intent.nextSeries && (!book.series || !same(book.series, intent.nextSeries))) return false;
  if (intent.author && !same(book.author, intent.author)) return false;
  if (intent.strict && intent.maxHours !== undefined &&
      (book.durationSeconds === null || book.durationSeconds >= intent.maxHours * 3600)) return false;
  return true;
}

// At most two public lookups. A reference contributes genre evidence, never
// an author requirement. Without a reference, blend a more specific search
// with the broad topic so that atmosphere remains optional.
export async function discoverScout(plan: ScoutIntent, search: (terms: string) => Promise<ScoutBook[]>) {
  const hints = [plan.coastal && 'coastal', plan.mood].filter(Boolean).join(' ');
  const interpretation: string[] = [];
  const topic = plan.topic;
  let referenceGenre: string | undefined;
  let focused: ScoutBook[] = [];
  if (plan.reference) {
    const reference = plan.reference;
    const matches = await search(reference);
    const authorHits = matches.filter(book => same(book.author, reference));
    const titles = matches.filter(book => same(book.title, reference));
    const uniqueWork = titles.length && titles.every(book => same(book.author, titles[0]!.author));
    const evidence = authorHits.length ? authorHits : uniqueWork ? titles : [];
    referenceGenre = evidence.find(book => book.genre)?.genre ?? undefined;
    if (!referenceGenre && !topic && !plan.author) {
      return { clarification: 'I couldn’t identify that reference. Add a genre or topic to search for.' };
    }
    interpretation.push(referenceGenre ? 'Genre reference from ' + reference + ' · ' + referenceGenre
      : 'No verified genre for ' + reference + '. Using your other terms.');
  }
  const broad = plan.nextSeries || plan.author || topic || referenceGenre || hints;
  const specific = [hints, topic || plan.author].filter(Boolean).join(' ');
  if (!plan.reference && hints && specific !== broad) focused = await search(specific);
  const general = await search(broad);
  const catalog: ScoutBook[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < Math.max(focused.length, general.length) && catalog.length < 40; i++) {
    for (const book of [focused[i], general[i]]) {
      if (!book || seen.has(book.providerId) || catalog.length >= 40) continue;
      seen.add(book.providerId);
      catalog.push(book);
    }
  }
  if (plan.narrator) interpretation.push('Narrated by ' + plan.narrator);
  if (plan.nextSeries) interpretation.push('Next in ' + plan.nextSeries);
  if (plan.language) interpretation.push('Language · ' + plan.language);
  if (plan.abridged != null) interpretation.push(plan.abridged ? 'Abridged' : 'Unabridged');
  if (topic) interpretation.push('Topic · ' + topic);
  if (hints) interpretation.push('Prefer ' + hints);
  if (plan.author) interpretation.push('By ' + plan.author);
  if (plan.maxHours !== undefined) interpretation.push((plan.strict ? 'Under ' : 'At most ') + plan.maxHours + ' hours');
  if (plan.excluded.length) interpretation.push('Exclude listed genres · ' + plan.excluded.join(', '));
  return { catalog, interpretation, referenceGenre };
}
