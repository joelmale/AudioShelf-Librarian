import { useId, useMemo, useRef, useState } from 'react';
import { CANONICAL_GENRE_LABELS, suggestCanonicalGenre } from '@audioshelf/shared';
import { X } from 'lucide-react';

export interface AppendChipResult {
  values: string[];
  notice: string;
}

export function appendChipTerms(
  existing: readonly string[],
  raw: string,
  maxItems = 30,
  maxLength = 100,
): AppendChipResult {
  return appendChipValues(existing, raw.split(','), maxItems, maxLength);
}

export function appendChipTerm(
  existing: readonly string[],
  raw: string,
  maxItems = 30,
  maxLength = 100,
): AppendChipResult {
  return appendChipValues(existing, [raw], maxItems, maxLength);
}

function appendChipValues(
  existing: readonly string[],
  pieces: readonly string[],
  maxItems: number,
  maxLength: number,
): AppendChipResult {
  const next = [...existing];
  const seen = new Set(existing.map((item) => item.trim().toLowerCase()));
  let notice = '';

  for (const piece of pieces) {
    const trimmed = piece.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxLength) {
      notice = `Entries must be ${maxLength} characters or fewer.`;
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    if (next.length >= maxItems) {
      notice = `Up to ${maxItems} entries per field.`;
      break;
    }
    seen.add(key);
    next.push(trimmed);
  }

  return { values: next, notice };
}

interface SuggestionOption {
  label: string;
  hint?: string;
}

export interface ChipInputProps {
  name: string;
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  suggestions?: readonly string[];
  normalizeGenre?: boolean;
  libraryGenres?: readonly string[];
  maxItems?: number;
  maxLength?: number;
  splitOnComma?: boolean;
}

export function ChipInput({
  name,
  label,
  values,
  onChange,
  placeholder,
  suggestions = [],
  normalizeGenre = false,
  libraryGenres = [],
  maxItems = 30,
  maxLength = 100,
  splitOnComma = true,
}: ChipInputProps) {
  const inputId = useId();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState('');
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [notice, setNotice] = useState('');

  const selectedLower = useMemo(
    () => new Set(values.map((item) => item.trim().toLowerCase())),
    [values],
  );

  const visibleSuggestions = useMemo<SuggestionOption[]>(() => {
    const query = draft.trim();
    if (!focused || !query) return [];
    const queryLower = query.toLowerCase();
    const out: SuggestionOption[] = [];
    const seen = new Set<string>(selectedLower);

    const add = (candidate: string, hint?: string) => {
      const trimmed = candidate.trim();
      if (!trimmed) return;
      const key = trimmed.toLowerCase();
      if (seen.has(key) || out.length >= 6) return;
      seen.add(key);
      out.push(hint ? { label: trimmed, hint } : { label: trimmed });
    };

    if (normalizeGenre) {
      const suggestion = suggestCanonicalGenre(query, libraryGenres);
      if (suggestion && suggestion.isAlias) {
        add(suggestion.label, `matches “${query}”`);
      }
    }

    const prefixMatches: string[] = [];
    const substringMatches: string[] = [];
    for (const candidate of suggestions) {
      const candidateLower = candidate.trim().toLowerCase();
      if (!candidateLower.includes(queryLower)) continue;
      if (candidateLower.startsWith(queryLower)) prefixMatches.push(candidate);
      else substringMatches.push(candidate);
    }
    for (const match of prefixMatches) add(match);
    for (const match of substringMatches) add(match);

    if (normalizeGenre) {
      const canonicalPrefix: string[] = [];
      const canonicalSubstring: string[] = [];
      for (const candidate of CANONICAL_GENRE_LABELS) {
        const candidateLower = candidate.toLowerCase();
        if (!candidateLower.includes(queryLower)) continue;
        if (candidateLower.startsWith(queryLower)) canonicalPrefix.push(candidate);
        else canonicalSubstring.push(candidate);
      }
      for (const match of canonicalPrefix) add(match);
      for (const match of canonicalSubstring) add(match);
    }

    return out;
  }, [draft, focused, libraryGenres, normalizeGenre, selectedLower, suggestions]);

  const normalizationHints = useMemo(() => {
    if (!normalizeGenre) return [];
    const hints: Array<{ chip: string; label: string }> = [];
    for (const chip of values) {
      const suggestion = suggestCanonicalGenre(chip, libraryGenres);
      if (suggestion && suggestion.isAlias) {
        hints.push({ chip, label: suggestion.label });
      }
    }
    return hints;
  }, [libraryGenres, normalizeGenre, values]);

  function commitRaw(raw: string) {
    const append = splitOnComma ? appendChipTerms : appendChipTerm;
    const result = append(values, raw, maxItems, maxLength);
    setNotice(result.notice);
    if (result.values.length !== values.length) {
      onChange(result.values);
    }
  }

  function removeAt(index: number) {
    setNotice('');
    onChange(values.filter((_, i) => i !== index));
    inputRef.current?.focus();
  }

  function replaceChip(oldValue: string, nextValue: string) {
    const nextLower = nextValue.trim().toLowerCase();
    const updated: string[] = [];
    const seen = new Set<string>();
    for (const item of values) {
      const candidate = item === oldValue ? nextValue : item;
      const key = candidate.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      updated.push(candidate);
    }
    if (updated.some((item) => item.trim().toLowerCase() === nextLower)) {
      setNotice('');
      onChange(updated);
    }
  }

  function selectSuggestion(option: SuggestionOption) {
    commitRaw(option.label);
    setDraft('');
    setActiveIndex(-1);
    inputRef.current?.focus();
  }

  return (
    <div className="ls-field">
      <label htmlFor={inputId}>{label}</label>
      <div className="ls-chip-wrap">
        <div
          className="ls-chip-box"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              inputRef.current?.focus();
            }
          }}
        >
          {values.map((chip, index) => (
            <span key={chip} className="ls-chip">
              <span>{chip}</span>
              <button
                type="button"
                aria-label={`Remove ${chip}`}
                onClick={() => removeAt(index)}
              >
                <X aria-hidden="true" />
              </button>
            </span>
          ))}
          <input
            ref={inputRef}
            id={inputId}
            name={name}
            type="text"
            value={draft}
            placeholder={values.length ? '' : placeholder}
            autoComplete="off"
            maxLength={maxLength}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={visibleSuggestions.length > 0}
            aria-controls={visibleSuggestions.length > 0 ? listId : undefined}
            aria-activedescendant={
              activeIndex >= 0 && activeIndex < visibleSuggestions.length
                ? `${listId}-${activeIndex}`
                : undefined
            }
            onFocus={() => setFocused(true)}
            onBlur={() => {
              if (draft.trim()) {
                commitRaw(draft);
                setDraft('');
              }
              setFocused(false);
              setActiveIndex(-1);
            }}
            onChange={(event) => {
              const raw = event.target.value;
              setActiveIndex(-1);
              if (splitOnComma && raw.includes(',')) {
                const lastComma = raw.lastIndexOf(',');
                commitRaw(raw.slice(0, lastComma));
                setDraft(raw.slice(lastComma + 1));
              } else {
                setNotice('');
                setDraft(raw);
              }
            }}
            onPaste={(event) => {
              if (!splitOnComma) return;
              const pasted = event.clipboardData.getData('text');
              if (!pasted.includes(',')) return;
              event.preventDefault();
              commitRaw(`${draft}${pasted}`);
              setDraft('');
              setActiveIndex(-1);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' && visibleSuggestions.length > 0) {
                event.preventDefault();
                setActiveIndex((current) => (current + 1) % visibleSuggestions.length);
              } else if (event.key === 'ArrowUp' && visibleSuggestions.length > 0) {
                event.preventDefault();
                setActiveIndex((current) =>
                  current <= 0 ? visibleSuggestions.length - 1 : current - 1,
                );
              } else if (event.key === 'Escape') {
                if (visibleSuggestions.length > 0 || focused) {
                  setFocused(false);
                  setActiveIndex(-1);
                }
              } else if (event.key === 'Enter') {
                if (activeIndex >= 0 && activeIndex < visibleSuggestions.length) {
                  event.preventDefault();
                  selectSuggestion(visibleSuggestions[activeIndex]!);
                } else if (draft.trim()) {
                  event.preventDefault();
                  commitRaw(draft);
                  setDraft('');
                  setActiveIndex(-1);
                }
              } else if (event.key === 'Backspace' && draft === '' && values.length > 0) {
                event.preventDefault();
                removeAt(values.length - 1);
              }
            }}
          />
        </div>
        {visibleSuggestions.length > 0 && (
          <ul id={listId} role="listbox" className="ls-chip-suggestions">
            {visibleSuggestions.map((option, index) => (
              <li
                key={option.label}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
              >
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectSuggestion(option)}
                >
                  <span>{option.label}</span>
                  {option.hint && <small>{option.hint}</small>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {normalizationHints.length > 0 && (
        <div className="ls-chip-hints">
          {normalizationHints.map(({ chip, label: target }) => (
            <div key={chip} className="ls-chip-hint">
              <small>“{chip}” matches {target}</small>
              <button
                type="button"
                onClick={() => replaceChip(chip, target)}
              >
                Use {target}
              </button>
            </div>
          ))}
        </div>
      )}
      {notice && <small role="status" className="ls-chip-notice">{notice}</small>}
    </div>
  );
}
