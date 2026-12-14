import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ImportCounts, ImportListing, ImportOutcome } from '@audioshelf/shared';
import type { ABSClient } from '../../curator/core/absClient.js';
import type { Acquisition } from '../../curator/core/types.js';
import type { IngestJobItem, IngestStore } from '../ingestStore.js';
import { COLLECTION_REVIEW_REASON } from './audioLayout.js';

export type ListingEvidence =
  | { listing: 'standalone' | 'setup_incomplete' | 'unconfirmed' }
  | { listing: 'verified'; target: string; itemId: string };

interface ListingSettings {
  absUrl?: string | null;
  absToken?: string | null;
  defaultLibraryId?: string | null;
}

type ListingConnection =
  | { mode: 'standalone' | 'setup_incomplete' }
  | { mode: 'configured'; baseUrl: string; token: string; libraryId: string; target: string };

const labels = {
  standalone: 'Imported',
  setup_incomplete: 'Imported · setup incomplete',
  unconfirmed: 'Imported · listing unconfirmed',
  unknown: 'Imported · listing unknown',
  verified: 'Listed in Audiobookshelf',
} satisfies Record<ImportListing, string>;

export const ABS_LISTING_WARNING_PREFIX = 'Moved into the library, but Audiobookshelf has not listed it yet:';

export function listingConnection(settings: ListingSettings, requestedLibrary?: string | null): ListingConnection {
  const url = settings.absUrl?.trim();
  const token = settings.absToken?.trim();
  const libraryId = requestedLibrary?.trim() || settings.defaultLibraryId?.trim();
  if (!url && !token && !libraryId) return { mode: 'standalone' };
  if (!url || !token || !libraryId) return { mode: 'setup_incomplete' };
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      return { mode: 'setup_incomplete' };
    }
    const baseUrl = parsed.href.replace(/\/+$/, '');
    const target = createHash('sha256').update(JSON.stringify([baseUrl, libraryId])).digest('hex');
    return { mode: 'configured', baseUrl, token, libraryId, target };
  } catch {
    return { mode: 'setup_incomplete' };
  }
}

export function isPackParent(item: IngestJobItem): boolean {
  return item.action.action_type === 'error' && item.action.reason === COLLECTION_REVIEW_REASON;
}

export function completedBook(item: IngestJobItem): boolean {
  return item.state === 'complete' && !isPackParent(item)
    && ['move', 'rename', 'duplicate'].includes(item.action.action_type);
}

function listingState(item: IngestJobItem, connection?: ListingConnection): ImportListing {
  const evidence = item.listingEvidence;
  if (!evidence) return item.error?.startsWith(ABS_LISTING_WARNING_PREFIX) ? 'unconfirmed' : 'unknown';
  if (evidence.listing === 'verified' && connection?.mode === 'configured'
    && connection.target === evidence.target && item.absItemId === evidence.itemId
    && validItemId(evidence.itemId)) return 'verified';
  if (evidence.listing === 'standalone' && connection?.mode !== 'configured') return 'standalone';
  if (connection?.mode === 'setup_incomplete' || (!connection && evidence.listing === 'setup_incomplete')) return 'setup_incomplete';
  return 'unconfirmed';
}

function validItemId(id: string): boolean {
  return Boolean(id.trim()) && id !== '.' && id !== '..';
}

export function projectImportOutcome(item: IngestJobItem, connection?: ListingConnection): ImportOutcome | undefined {
  if (!completedBook(item)) return;
  const listing = listingState(item, connection);
  const absUrl = listing === 'verified' && connection?.mode === 'configured' && item.absItemId
    ? `${connection.baseUrl}/item/${encodeURIComponent(item.absItemId)}`
    : undefined;
  return {
    listing,
    label: labels[listing],
    ...(absUrl ? { absUrl } : {}),
    ...(connection?.mode === 'configured' && listing !== 'verified' ? { recheckItemId: item.id } : {}),
    ...(item.error && !item.error.startsWith(ABS_LISTING_WARNING_PREFIX) ? { warning: item.error } : {}),
  };
}

export async function lookupImportItem(
  client: Pick<ABSClient, 'getLibraryItems'>,
  libraryId: string,
  targetPath: string,
): Promise<string | undefined> {
  if (!path.isAbsolute(targetPath)) return;
  const target = path.resolve(targetPath);
  const matches = (await client.getLibraryItems(libraryId)).filter(item =>
    validItemId(item.id) && item.path && path.isAbsolute(item.path) && path.resolve(item.path) === target);
  return matches.length === 1 ? matches[0]?.id : undefined;
}

export function importOutcomeForAcquisition(
  acquisition: Acquisition,
  store: Pick<IngestStore, 'getItem' | 'readParentCollection'> | undefined,
  project: (item: IngestJobItem) => ImportOutcome | undefined,
): { importOutcome?: ImportOutcome; importCounts?: ImportCounts } {
  const item = acquisition.ingestItemId ? store?.getItem(acquisition.ingestItemId) : undefined;
  if (item && isPackParent(item) && store) {
    const record = store.readParentCollection(item);
    if (!record) return {};
    const { groups } = JSON.parse(record) as { groups?: { itemId?: string }[] };
    const ids = new Set(groups?.flatMap(group => group.itemId ? [group.itemId] : []));
    const outcomes = [...ids].flatMap(id => {
      const child = store.getItem(id);
      const outcome = child && project(child);
      return outcome ? [outcome] : [];
    });
    return { importCounts: { imported: outcomes.length, verified: outcomes.filter(outcome => outcome.listing === 'verified').length } };
  }
  if (item) return { importOutcome: project(item) };
  if (acquisition.status === 'shelved') return { importOutcome: { listing: 'unknown', label: labels.unknown } };
  return {};
}
