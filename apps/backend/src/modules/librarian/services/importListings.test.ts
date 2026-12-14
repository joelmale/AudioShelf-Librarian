import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { OrganizationAction } from '@audioshelf/shared';
import type { Acquisition, ABSLibraryItem } from '../../curator/core/types.js';
import type { IngestJobItem } from '../ingestStore.js';
import { COLLECTION_REVIEW_REASON } from './audioLayout.js';
import {
  ABS_LISTING_WARNING_PREFIX,
  importOutcomeForAcquisition,
  listingConnection,
  lookupImportItem,
  projectImportOutcome,
} from './importListings.js';

const targetPath = path.resolve('sample', 'library', 'Sample title');
const config = { absUrl: 'https://example.invalid/abs/', absToken: 'fixture', defaultLibraryId: 'books' };
const connected = listingConnection(config);
if (connected.mode !== 'configured') throw new Error('Test listing connection is invalid');
const item: IngestJobItem = {
  id: 'ingest-book', jobId: 'job', state: 'complete', attempts: 1, error: null, absItemId: null, updatedAt: 1,
  action: {
    action_type: 'move', source_path: path.resolve('sample', 'source'), target_path: targetPath, book: { title: 'Sample title' },
  } as OrganizationAction,
};
const verified: IngestJobItem = {
  ...item,
  absItemId: 'book?id',
  listingEvidence: { listing: 'verified', itemId: 'book?id', target: connected.target },
};
const lookup = (id: string, filePath: string): ABSLibraryItem => ({
  id, path: filePath, media: { metadata: { title: 'Sample title' } },
});

describe('import listing projection', () => {
  it('distinguishes intentional standalone, partial setup, outages, and legacy rows', () => {
    expect(projectImportOutcome({ ...item, listingEvidence: { listing: 'standalone' } }, listingConnection({})))
      .toEqual({ listing: 'standalone', label: 'Imported' });
    const partial = listingConnection({ absUrl: config.absUrl });
    expect(projectImportOutcome({ ...item, listingEvidence: { listing: 'setup_incomplete' } }, partial))
      .toEqual({ listing: 'setup_incomplete', label: 'Imported · setup incomplete' });
    expect(projectImportOutcome({ ...item, error: `${ABS_LISTING_WARNING_PREFIX} offline` }, connected))
      .toEqual({ listing: 'unconfirmed', label: 'Imported · listing unconfirmed', recheckItemId: item.id });
    expect(projectImportOutcome({ ...item, absItemId: 'legacy' }, connected))
      .toEqual({ listing: 'unknown', label: 'Imported · listing unknown', recheckItemId: item.id });
    expect(projectImportOutcome({ ...item, state: 'failed' }, connected)).toBeUndefined();
  });

  it('binds the exact item link to verified server and library evidence', () => {
    expect(projectImportOutcome({ ...verified, error: 'Other warning' }, connected)).toEqual({
      listing: 'verified', label: 'Listed in Audiobookshelf', absUrl: 'https://example.invalid/abs/item/book%3Fid', warning: 'Other warning',
    });
    for (const configuration of [
      listingConnection({ ...config, absUrl: 'https://other.invalid/abs' }),
      listingConnection({ ...config, defaultLibraryId: 'other' }),
      listingConnection({ ...config, absUrl: 'https://bad:secret@example.invalid' }),
    ]) {
      expect(projectImportOutcome(verified, configuration)?.absUrl).toBeUndefined();
    }
    expect(projectImportOutcome({ ...verified, absItemId: 'different' }, connected)?.absUrl).toBeUndefined();
  });

  it('counts imported and verified pack children by distinct ingest ID', () => {
    const parent: IngestJobItem = {
      ...item, id: 'pack', action: { ...item.action, action_type: 'error', reason: COLLECTION_REVIEW_REASON },
    };
    const another: IngestJobItem = { ...item, id: 'second', listingEvidence: { listing: 'unconfirmed' } };
    const failed: IngestJobItem = { ...item, id: 'failed', state: 'failed' };
    const items = new Map([parent, verified, another, failed].map(entry => [entry.id, entry]));
    const outcome = importOutcomeForAcquisition({ ingestItemId: parent.id, status: 'shelved' } as Acquisition, {
      getItem: id => items.get(id),
      readParentCollection: () => JSON.stringify({ groups: [verified, another, failed, verified].map(entry => ({ itemId: entry.id })) }),
    }, entry => projectImportOutcome(entry, connected));
    expect(outcome).toEqual({ importCounts: { imported: 2, verified: 1 } });
    expect(projectImportOutcome(parent, connected)).toBeUndefined();
  });
});

describe('lookup-only ABS verification', () => {
  it('requires one exact destination match and never matches by title', async () => {
    const client = { getLibraryItems: vi.fn()
      .mockResolvedValueOnce([lookup('same-title', path.resolve('other', 'Sample title'))])
      .mockResolvedValueOnce([lookup('correct', targetPath)])
      .mockResolvedValueOnce([lookup('duplicate-a', targetPath), lookup('duplicate-b', targetPath)]) };
    await expect(lookupImportItem(client, 'books', targetPath)).resolves.toBeUndefined();
    await expect(lookupImportItem(client, 'books', targetPath)).resolves.toBe('correct');
    await expect(lookupImportItem(client, 'books', targetPath)).resolves.toBeUndefined();
    expect(client.getLibraryItems).toHaveBeenCalledWith('books');
  });
});
