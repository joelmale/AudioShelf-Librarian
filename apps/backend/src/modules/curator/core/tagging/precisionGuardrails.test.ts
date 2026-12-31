import { describe, expect, it } from 'vitest';
import {
  filterContradictoryTags,
  isClearNonFiction,
  isPureFantasyWithoutScifiEvidence,
  moodSynonymsFor,
} from './precisionGuardrails.js';
import type { GeneratedTag } from '../types.js';

function tag(name: string, category: GeneratedTag['category']): GeneratedTag {
  return { tag: name, category, confidence: 0.9 };
}

describe('precisionGuardrails', () => {
  it('returns symmetric mood synonyms excluding the queried term', () => {
    expect(moodSynonymsFor('meditative')).toEqual(['philosophical', 'contemplative', 'reflective']);
    expect(moodSynonymsFor('Philosophical')).toEqual(['meditative', 'contemplative', 'reflective']);
    expect(moodSynonymsFor('dark')).toEqual([]);
  });

  it('drops speculative tags from clear non-fiction while keeping legitimate tags', () => {
    const natureBook = {
      title: 'In Trees',
      genres: ['Nature'],
      description: 'An essay collection exploring ancient forest ecology.',
      descriptionEnriched: null,
    };
    expect(isClearNonFiction(natureBook.genres)).toBe(true);
    expect(isClearNonFiction(['History', 'Biography'])).toBe(true);
    // Fiction indicators must prevent non-fiction classification.
    expect(isClearNonFiction(['Science', 'Science Fiction'])).toBe(false);
    expect(isClearNonFiction(['Historical Fiction'])).toBe(false);
    expect(isClearNonFiction(['Non-Fiction', 'Novel'])).toBe(false);
    expect(isClearNonFiction(['Time Travel'])).toBe(false);
    expect(isClearNonFiction(['Space Travel'])).toBe(false);
    expect(isClearNonFiction(['Alternate History'])).toBe(false);

    // Science/physics non-fiction keeps relativity topics (time-travel / faster-than-light).
    const physicsBook = {
      title: 'A Brief History of Spacetime',
      genres: ['Science', 'Physics'],
      description: 'Relativity, wormholes, and theoretical causality.',
      descriptionEnriched: null,
    };
    const physicsResult = filterContradictoryTags(physicsBook, [
      tag('time-travel', 'theme'),
      tag('faster-than-light', 'theme'),
      tag('space-opera', 'genre'),
    ]);
    expect(physicsResult.kept.map((t) => `${t.category}:${t.tag}`)).toEqual([
      'theme:time-travel',
      'theme:faster-than-light',
    ]);
    expect(physicsResult.dropped.map((d) => `${d.tag.category}:${d.tag.tag}`)).toEqual(['genre:space-opera']);

    const result = filterContradictoryTags(natureBook, [
      tag('first-contact', 'theme'),
      tag('space-opera', 'genre'),
      tag('time-travel', 'theme'),
      tag('hard-magic', 'trope'),
      tag('survival', 'theme'),
      tag('political', 'theme'),
      tag('meditative', 'mood'),
      tag('space-exploration', 'theme'),
    ]);

    expect(result.kept.map((t) => `${t.category}:${t.tag}`)).toEqual([
      'theme:survival',
      'theme:political',
      'mood:meditative',
      'theme:space-exploration',
    ]);
    expect(result.dropped.map((d) => `${d.tag.category}:${d.tag.tag}`)).toEqual([
      'theme:first-contact',
      'genre:space-opera',
      'theme:time-travel',
      'trope:hard-magic',
    ]);
    expect(result.dropped.every((d) => d.reason === 'nonfiction-speculative-conflict')).toBe(true);
  });

  it('drops sci-fi tags from pure fantasy without sci-fi cues while protecting combo genres and sci-fi descriptions', () => {
    const pureFantasy = {
      title: 'A Clash of Kings',
      genres: ['Fantasy', 'Epic Fantasy'],
      description: 'War erupts across seven medieval kingdoms for the Iron Throne.',
      descriptionEnriched: null,
    };
    expect(isPureFantasyWithoutScifiEvidence(pureFantasy)).toBe(true);

    const filtered = filterContradictoryTags(pureFantasy, [
      tag('space-opera', 'genre'),
      tag('military-sci-fi', 'genre'),
      tag('hard-sci-fi', 'genre'),
      tag('cyberpunk', 'genre'),
      tag('first-contact', 'theme'),
      tag('fantasy', 'genre'),
      tag('political', 'theme'),
      tag('chosen-one', 'trope'),
    ]);
    expect(filtered.kept.map((t) => `${t.category}:${t.tag}`)).toEqual([
      'genre:fantasy',
      'theme:political',
      'trope:chosen-one',
    ]);
    expect(filtered.dropped.every((d) => d.reason === 'pure-fantasy-scifi-conflict')).toBe(true);

    // Combo genre tag must NOT be treated as pure fantasy.
    const combo = {
      title: 'Star Crown',
      genres: ['Sci-Fi & Fantasy'],
      description: 'A royal heir fights across realms.',
      descriptionEnriched: null,
    };
    expect(isPureFantasyWithoutScifiEvidence(combo)).toBe(false);
    expect(isPureFantasyWithoutScifiEvidence({ ...combo, genres: ['Science Fantasy'] })).toBe(false);
    expect(isPureFantasyWithoutScifiEvidence({ ...combo, genres: ['Space Fantasy'] })).toBe(false);
    expect(filterContradictoryTags(combo, [tag('space-opera', 'genre')]).dropped).toHaveLength(0);

    // Explicit plural sci-fi cue in description protects the tag.
    const sciFantasy = {
      title: 'Orbital Spire',
      genres: ['Fantasy'],
      description: 'Wizards awaken aboard ancient starships drifting past an alien planet.',
      descriptionEnriched: null,
    };
    expect(isPureFantasyWithoutScifiEvidence(sciFantasy)).toBe(false);
    expect(filterContradictoryTags(sciFantasy, [tag('first-contact', 'theme')]).dropped).toHaveLength(0);
  });
});
