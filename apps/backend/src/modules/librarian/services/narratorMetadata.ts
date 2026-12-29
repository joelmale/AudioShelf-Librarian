export interface AudioComment {
  descriptor?: string;
  language?: string;
  text?: string;
}

const AMBIGUOUS_NARRATORS: ReadonlySet<string> = new Set([
  "??",
  "?",
  "unknown",
  "multicast",
  "full cast",
  "various",
  "cast",
]);

const BOILERPLATE_LINE_RE = /^(?:unabridged|unabr\.?|abridged|abr\.?|length\s*:?)$/i;
const TRAILING_NOISE_RE = /(?:\s*[;,.]\s*|\s+)(?:unabridged|unabr\.?|abridged|abr\.?|length\s*:?)\s*$/i;
const NARRATOR_CREDIT_RE = /^\s*(?:read|narrated)\s+by\s*:?\s*(.+?)\s*$/i;
const SENTENCE_WORDS_RE = /\b(?:novel|story|bestselling|bestseller|author|classic|tale|adventures?|world|life|years?|book|series|presents)\b/i;

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&quot;/gi, '"');
}

function dedupeNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const cleaned = raw.replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

/**
 * Normalize ABS `narrators` (array of strings or `{ name }` objects) or a
 * comma-separated narrator string into a deduplicated string array.
 */
export function normalizeNarratorList(value: unknown): string[] {
  if (Array.isArray(value)) {
    const collected: string[] = [];
    for (const entry of value) {
      if (typeof entry === "string") {
        collected.push(entry);
      } else if (entry && typeof entry === "object" && "name" in entry && typeof (entry as { name: unknown }).name === "string") {
        collected.push((entry as { name: string }).name);
      }
    }
    return dedupeNames(collected);
  }
  if (typeof value === "string") {
    return dedupeNames(value.split(","));
  }
  return [];
}

/**
 * Extract narrator name(s) when a comment/description consists ONLY of a short
 * narrator credit (e.g., "Read by Frank Muller", "Narrated by Richard Ferrone.",
 * "Read by George Guidall & Davina Porter"). Returns null for real book blurbs
 * or ambiguous values such as "Read by ??" or "Read by Multicast; Unabr".
 */
export function parseNarratorCredit(raw: unknown): string[] | null {
  if (typeof raw !== "string") return null;
  const decoded = decodeBasicEntities(raw).trim();
  if (!decoded || decoded.length > 120) return null;

  const lines = decoded
    .split(/[\r\n]+/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !BOILERPLATE_LINE_RE.test(line));

  const uniqueLines = dedupeNames(lines);
  if (uniqueLines.length !== 1) return null;

  const match = NARRATOR_CREDIT_RE.exec(uniqueLines[0]);
  if (!match) return null;

  let body = match[1].trim();
  let previous: string | undefined;
  while (previous !== body) {
    previous = body;
    body = body.replace(TRAILING_NOISE_RE, "").trim().replace(/[.;:,]+$/, "").trim();
  }
  if (!body || body.length > 80 || SENTENCE_WORDS_RE.test(body)) return null;

  const parts = body
    .split(/\s*(?:&|;|\band\b)\s*/i)
    .map(part => part.replace(/[.;:,]+$/, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const valid: string[] = [];
  for (const part of parts) {
    if (AMBIGUOUS_NARRATORS.has(part.toLowerCase())) return null;
    if (!/[A-Za-z]/.test(part) || /[?<>/{}[\]|]/.test(part)) return null;
    const words = part.split(" ");
    if (words.length < 2 || words.length > 5) return null;
    valid.push(part);
  }

  const deduped = dedupeNames(valid);
  return deduped.length > 0 ? deduped : null;
}

/**
 * Check non-iTunes ID3/MP4 comments for a narrator-only credit when the
 * composer tag is absent, ignoring technical frames like iTunNORM.
 */
export function extractNarratorFromComments(comments: readonly AudioComment[] | undefined): string | undefined {
  if (!Array.isArray(comments)) return undefined;
  for (const entry of comments) {
    if (!entry || (entry.descriptor && /^itun/i.test(entry.descriptor.trim()))) continue;
    const parsed = parseNarratorCredit(entry.text);
    if (parsed) return parsed.join(", ");
  }
  return undefined;
}
