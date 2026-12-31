import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it } from 'vitest';
import { CuratorDb } from './db.js';
import { editionEvidence, languageName, matchesEdition, scoutLanguages } from './edition.js';
import { mapItemToBook } from './sync.js';
import { absLibraryItemSchema } from './types.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function recording(language: unknown, abridged: unknown) {
  return mapItemToBook(absLibraryItemSchema.parse({
    id: 'entry', media: { metadata: { title: 'Harbor', language, abridged } },
  }), 10);
}

it('upgrades a populated mirror and round-trips both ABS flags, unknowns and corrections', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edition-db-'));
  dirs.push(dir);
  const file = path.join(dir, 'library.db');
  const initial = new CuratorDb(file);
  try {
    expect(initial.upsertBook(recording('en-US', false))).toBe('added');
    expect(initial.getBook('entry')).toMatchObject({ language: 'en-US', abridged: false });
  } finally { initial.close(); }
  const legacy = new Database(file);
  try {
    legacy.exec('ALTER TABLE books DROP COLUMN language; ALTER TABLE books DROP COLUMN abridged');
  } finally { legacy.close(); }
  const db = new CuratorDb(file);
  try {
    expect(db.getBook('entry')).toMatchObject({ title: 'Harbor', language: null, abridged: null });
    expect(db.upsertBook(recording('en', false))).toBe('updated');
    expect(db.upsertBook(recording('en', false))).toBe('unchanged');
    expect(db.upsertBook(recording('es', false))).toBe('updated');
    expect(db.upsertBook(recording('es', true))).toBe('updated');
    expect(db.getAllBooks()[0]).toMatchObject({ language: 'es', abridged: true });
    expect(db.upsertBook(recording(['en'], 'false'))).toBe('updated');
    expect(db.getBook('entry')).toMatchObject({ language: null, abridged: null });
    expect(db.upsertBook(recording(undefined, undefined))).toBe('unchanged');
  } finally { db.close(); }
});

it('recognizes regional codes and names, with no default language or edition', () => {
  for (const term of ['en-US', 'EN', 'en_GB', ' English ', 'eng']) expect(languageName(term)).toBe('English');
  expect(languageName('Español')).toBe('Spanish');
  expect(languageName('zh-Hant-TW')).toBe('Chinese');
  for (const term of ['unknown', 'en,de', 'multilingual', 'und', '', null]) expect(languageName(term)).toBeNull();
  for (const label of scoutLanguages) expect(languageName(label)).toBe(label);
  expect(matchesEdition({}, {})).toBe(true);
  expect(matchesEdition({}, { abridged: false })).toBe(false);
  expect(matchesEdition({}, { language: 'English' })).toBe(false);
});

it('requires explicit edition evidence and treats contradictions as unknown', () => {
  expect(editionEvidence('The Unabridged Journals of an English Patient')).toEqual({ language: null, abridged: null });
  expect(editionEvidence('Harbor [Spanish Edition] (Unabridged)')).toEqual({ language: 'Spanish', abridged: false });
  expect(editionEvidence('Harbor, Abridged Edition')).toMatchObject({ abridged: true });
  expect(editionEvidence('Harbor (Abridged) (Unabridged)')).toMatchObject({ abridged: null });
  expect(editionEvidence('Harbor (Spanish Edition) (Abridged)', { language: 'eng', abridged: false }))
    .toEqual({ language: null, abridged: null });
  expect(editionEvidence('Harbor [Unabridged)')).toMatchObject({ abridged: null });
});
