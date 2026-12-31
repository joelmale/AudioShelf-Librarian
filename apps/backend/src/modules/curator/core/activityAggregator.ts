import { COLLECTION_REVIEW_REASON } from "../../librarian/services/audioLayout.js";
import path from 'node:path';
import type { OperationRegistry } from './operations.js';
import type { CuratorDb } from './db.js';
import type { IngestStore } from '../../librarian/ingestStore.js';
import { torrentHashes, torrentMatchesHash, type QBittorrentService, type QbitTorrent } from '../../librarian/services/qbittorrent.js';
import type { OperationSnapshot } from './operations.js';
import type { EncodeHistoryItem, EncodeQueueItem } from './encoder/encodeTypes.js';
import type { IngestJobItem } from '../../librarian/ingestStore.js';
import type { Acquisition } from './types.js';
import type { ImportCounts, ImportOutcome } from '@audioshelf/shared';
import { importOutcomeForAcquisition, isPackParent, projectImportOutcome } from '../../librarian/services/importListings.js';

export type ActivityEntityType = 'curator_op' | 'encode_job' | 'ingest_item' | 'torrent' | 'acquisition';

export interface ActivityItem {
  id: string;
  entityType: ActivityEntityType;
  rawId: string;
  title: string;
  subtitle?: string;
  status: 'error' | 'requires_input' | 'running' | 'queued' | 'completed' | 'cancelled';
  category: 'needs_attention' | 'in_progress' | 'completed';
  progress?: {
    current?: number;
    total?: number;
    percent?: number;
    speed?: string;
    eta?: number;
    message?: string;
  };
  error?: string;
  importOutcome?: ImportOutcome;
  importCounts?: ImportCounts;
  pack?: { id: string; books: { id: string; title: string; outcome?: ImportOutcome }[] };
  source?: string;
  actionRequired?: {
    type: 'review_intake' | 'search_again' | 'check_transfer' | 'dismiss_acquisition' | 'inspect_op' | 'retry_encode';
    label: string;
    targetRoute?: string;
  };
  /** A held intake item that can be imported over its duplicate warning. */
  canImport?: boolean;
  updatedAt: number;
  startedAt?: number;
  completedAt?: number;
}

export interface ActivityFeedResponse {
  success: boolean;
  needsAttention: ActivityItem[];
  inProgress: ActivityItem[];
  completed: ActivityItem[];
  counts: {
    needsAttention: number;
    inProgress: number;
    completed: number;
  };
  providers: {
    operations: 'ok' | 'error';
    encodes: 'ok' | 'error';
    ingest: 'ok' | 'error';
    torrents: 'ok' | 'error' | 'not-configured';
  };
  providerErrors?: Partial<Record<'operations' | 'encodes' | 'ingest' | 'torrents', string>>;
  generatedAt: number;
  retentionWindowMs: number;
}

export interface ActivityEntityResult {
  found: boolean;
  entity?: ActivityItem;
  rawDetails?: unknown;
  unavailableReason?: string;
}

export interface ActivityAggregatorDependencies {
  operations?: OperationRegistry;
  db?: CuratorDb;
  ingestStore?: IngestStore;
  qbtService?: QBittorrentService;
  projectListing?: (item: IngestJobItem) => ImportOutcome | undefined;
}

const RETENTION_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours

const INGEST_PROCESSING_STATES = new Set([
  'approved',
  'staging',
  'finalized',
  'scan_requested',
  'abs_item_resolved',
  'enriched',
]);

const INGEST_STATE_LABELS: Record<string, string> = {
  approved: 'Approved, preparing',
  staging: 'Moving files to library',
  finalized: 'Finalizing metadata',
  scan_requested: 'Audiobookshelf library scan requested',
  abs_item_resolved: 'Resolving in Audiobookshelf',
  enriched: 'Applying library tags',
};

function formatSpeed(bytesPerSec: number): string {
  if (bytesPerSec <= 0) return '0 KB/s';
  const mb = bytesPerSec / 1024 / 1024;
  if (mb >= 1) return `${mb.toFixed(1)} MB/s`;
  const kb = bytesPerSec / 1024;
  return `${kb.toFixed(0)} KB/s`;
}

export class ActivityAggregator {
  constructor(private deps: ActivityAggregatorDependencies) {}

  public async getFeed(now = Date.now()): Promise<ActivityFeedResponse> {
    const needsAttention: ActivityItem[] = [];
    const inProgress: ActivityItem[] = [];
    const completed: ActivityItem[] = [];
    const transfers = new Map<string, ActivityItem>();
    const transferHashAlias = new Map<string, string>();
    const providerStatus: ActivityFeedResponse['providers'] = {
      operations: 'ok',
      encodes: 'ok',
      ingest: 'ok',
      torrents: 'ok',
    };
    const providerErrors: Record<string, string> = {};
    const cutoff = now - RETENTION_WINDOW_MS;

    // 1. Curator Operations
    if (this.deps.operations) {
      try {
        const ops = this.deps.operations.list();
        for (const op of ops) {
          const item = this.mapOperation(op);
          if (item.category === 'needs_attention') {
            needsAttention.push(item);
          } else if (item.category === 'in_progress') {
            inProgress.push(item);
          } else if (item.category === 'completed' && item.updatedAt >= cutoff) {
            completed.push(item);
          }
        }
      } catch (err: unknown) {
        providerStatus.operations = 'error';
        providerErrors.operations = (err as Error).message || 'Failed to list operations';
      }
    }

    // 2. M4B Encodes (Queue and History)
    if (this.deps.db) {
      try {
        const queue = this.deps.db.listEncodeQueue();
        for (const queueItem of queue) {
          const item = this.mapEncodeQueueItem(queueItem);
          if (item.category === 'needs_attention') {
            needsAttention.push(item);
          } else if (item.category === 'in_progress') {
            inProgress.push(item);
          }
        }

        const history = this.deps.db.listEncodeHistory(30);
        for (const histItem of history) {
          const item = this.mapEncodeHistoryItem(histItem);
          if (item && item.updatedAt >= cutoff) {
            completed.push(item);
          }
        }
      } catch (err: unknown) {
        providerStatus.encodes = 'error';
        providerErrors.encodes = (err as Error).message || 'Failed to list encode jobs';
      }
    }

    const packs = new Map<string, NonNullable<ActivityItem['pack']>>();
    // 3. Ingest Store Items
    if (this.deps.ingestStore) {
      try {
        const jobs = this.deps.ingestStore.list().filter((j) => !j.planOnly);
        for (const job of jobs) {
          for (const ingestItem of job.items) {
            if (isPackParent(ingestItem) && ['complete', 'discovered', 'failed'].includes(ingestItem.state)) {
              const raw = this.deps.ingestStore.readParentCollection(ingestItem);
              if (raw) {
                const { groups } = JSON.parse(raw) as { groups: { itemId?: string }[] };
                const books = [...new Set(groups.map(group => group.itemId))].flatMap(id => {
                  const child = id && this.deps.ingestStore?.getItem(id);
                  if (!child || child.state === 'cancelled') return [];
                  return [{ id: child.id, title: child.action.book.title,
                    outcome: (this.deps.projectListing ?? projectImportOutcome)(child) }];
                });
                packs.set(ingestItem.id, { id: ingestItem.id, books });
              }
            }
            const mapped = this.mapIngestItem(ingestItem);
            if (!mapped) continue;
            if (mapped.category === 'needs_attention') {
              needsAttention.push(mapped);
            } else if (mapped.category === 'in_progress') {
              inProgress.push(mapped);
            } else if (mapped.category === 'completed' && mapped.updatedAt >= cutoff) {
              completed.push(mapped);
            }
          }
        }
      } catch (err: unknown) {
        providerStatus.ingest = 'error';
        providerErrors.ingest = (err as Error).message || 'Failed to list ingest jobs';
      }
    }

    // 4. Live torrent transfers
    if (this.deps.qbtService) {
      try {
        const torrents = await this.deps.qbtService.getTorrents('all', 'audiobooks');
        for (const torrent of torrents) {
          if (torrent.progress < 1) {
            const key = torrent.hash.toLowerCase();
            transfers.set(key, this.mapTorrent(torrent));
            for (const alias of torrentHashes(torrent)) {
              transferHashAlias.set(alias, key);
            }
          }
        }
      } catch (err: unknown) {
        providerStatus.torrents = 'error';
        providerErrors.torrents = (err as Error).message || 'Failed to connect to torrent client';
      }
    } else {
      providerStatus.torrents = 'not-configured';
    }

    // 5. Correlated Acquisitions
    if (this.deps.db && typeof this.deps.db.listAcquisitions === 'function') {
      try {
        const acquisitions = this.deps.db.listAcquisitions();
        for (const acq of acquisitions) {
          if (acq.status === 'dismissed') continue;
          // A held intake item already has its own card; a second one for the
          // same book would just double the count. Dismissing the intake card
          // resolves the acquisition through the ingest listener.
          if (
            (acq.status === 'needs_review' || acq.status === 'failed') &&
            acq.ingestItemId &&
            needsAttention.some((existing) => existing.entityType === 'ingest_item' && existing.rawId === acq.ingestItemId)
          ) continue;
          if (acq.ingestItemId && inProgress.some(entry => entry.entityType === 'ingest_item' && entry.rawId === acq.ingestItemId)) continue;
          const item = this.mapAcquisition(acq);
          if (acq.ingestItemId) item.pack = packs.get(acq.ingestItemId);
          if (item.category === 'needs_attention') {
            needsAttention.push(item);
          } else if (item.category === 'in_progress') {
            const hash = acq.status === 'downloading' ? acq.torrentHash?.toLowerCase() : undefined;
            const transferKey = hash ? (transferHashAlias.get(hash) ?? hash) : undefined;
            const transfer = transferKey ? transfers.get(transferKey) : undefined;
            if (transferKey && transfer) {
              // Keep the most recent acquisition's identity and controls with
              // the live progress from its transfer. The database sorts by recency.
              if (transfer.entityType === 'torrent') {
                transfers.set(transferKey, this.withLiveTransfer(item, transfer));
              }
            } else {
              inProgress.push(item);
            }
          } else if (item.category === 'completed' && acq.updatedAt >= cutoff) {
            const linked = completed.findIndex(entry => entry.entityType === 'ingest_item' && entry.rawId === acq.ingestItemId);
            if (linked !== -1) completed.splice(linked, 1);
            completed.push(item);
          }
        }
      } catch (err: unknown) {
        console.error('Error querying acquisitions for activity feed:', err);
      }
    }

    inProgress.push(...transfers.values());
    const grouped = new Set<string>();
    for (const item of [...needsAttention, ...inProgress, ...completed]) {
      if (item.entityType === 'ingest_item') item.pack = packs.get(item.rawId);
      if (!item.pack) continue;
      for (const child of item.pack.books) grouped.add(child.id);
      item.importCounts = {
        imported: item.pack.books.filter(child => child.outcome).length,
        verified: item.pack.books.filter(child => child.outcome?.listing === 'verified').length,
      };
    }
    for (const section of [needsAttention, inProgress, completed]) {
      for (let i = section.length - 1; i >= 0; i--) {
        if (section[i].entityType === 'ingest_item' && grouped.has(section[i].rawId)) section.splice(i, 1);
      }
    }
    needsAttention.sort((a, b) => b.updatedAt - a.updatedAt);
    inProgress.sort((a, b) => b.updatedAt - a.updatedAt);
    completed.sort((a, b) => b.updatedAt - a.updatedAt);

    return {
      success: true,
      needsAttention,
      inProgress,
      completed,
      counts: {
        needsAttention: needsAttention.length,
        inProgress: inProgress.length,
        completed: completed.length,
      },
      providers: providerStatus,
      ...(Object.keys(providerErrors).length > 0 ? { providerErrors } : {}),
      generatedAt: now,
      retentionWindowMs: RETENTION_WINDOW_MS,
    };
  }

  public async resolveEntity(id: string): Promise<ActivityEntityResult> {
    const rawId = id.replace(/^(op|enc|ing|tor|acq)_/, '');

    // 1. Check Operations
    if (this.deps.operations) {
      const op = this.deps.operations.get(rawId) || (id !== rawId ? this.deps.operations.get(id) : null);
      if (op) {
        const snapshot = op.snapshot();
        return {
          found: true,
          entity: this.mapOperation(snapshot),
          rawDetails: snapshot,
        };
      }
    }

    // 2. Check Encode Queue & History
    if (this.deps.db) {
      const queueItem = this.deps.db.getEncodeQueueItem(rawId);
      if (queueItem) {
        return {
          found: true,
          entity: this.mapEncodeQueueItem(queueItem),
          rawDetails: queueItem,
        };
      }
      const history = this.deps.db.listEncodeHistory(50);
      const histItem = history.find((h) => h.libraryItemId === rawId || h.libraryItemId === id);
      if (histItem) {
        return {
          found: true,
          entity: this.mapEncodeHistoryItem(histItem)!,
          rawDetails: histItem,
        };
      }
    }

    // 3. Check Ingest Store
    if (this.deps.ingestStore) {
      const jobs = this.deps.ingestStore.list();
      for (const job of jobs) {
        const match = job.items.find((i) => i.id === rawId || i.id === id);
        if (match) {
          const mapped = this.mapIngestItem(match);
          return {
            found: true,
            entity: mapped ?? undefined,
            rawDetails: match,
          };
        }
      }
    }

    // 4. Check Torrents
    let torrents: QbitTorrent[] = [];
    if (this.deps.qbtService) {
      try {
        const snapshot = await this.deps.qbtService.getTorrents('all', 'audiobooks');
        const match = snapshot.find((t) => torrentMatchesHash(t, rawId) || torrentMatchesHash(t, id));
        if (match) {
          return {
            found: true,
            entity: this.mapTorrent(match),
            rawDetails: match,
          };
        }
        torrents = snapshot;
      } catch {
        // qbt unreachable or error
      }
    }

    // 5. Check Acquisitions
    if (this.deps.db && typeof this.deps.db.getAcquisition === 'function') {
      const acq = this.deps.db.getAcquisition(rawId) || (id !== rawId ? this.deps.db.getAcquisition(id) : null);
      if (acq) {
        const item = this.mapAcquisition(acq);
        const hash = acq.torrentHash?.toLowerCase();
        const transfer = hash ? torrents.find((torrent) => torrentMatchesHash(torrent, hash)) : undefined;
        if (acq.status === 'needs_confirmation') {
          item.subtitle = transfer ? 'Transfer found in qBittorrent' : 'Transfer unconfirmed. Check qBittorrent before requesting another copy.';
          if (transfer) item.error = undefined;
        }
        return {
          found: true,
          entity: transfer && acq.status === 'downloading' ? this.withLiveTransfer(item, this.mapTorrent(transfer)) : item,
          rawDetails: transfer ? { ...acq, torrent: transfer } : acq,
        };
      }
    }

    return {
      found: false,
      unavailableReason: `Activity entity "${id}" was not found or has expired from active retention.`,
    };
  }

  private withLiveTransfer(item: ActivityItem, transfer: ActivityItem): ActivityItem {
    return { ...item, subtitle: transfer.subtitle, progress: transfer.progress, updatedAt: transfer.updatedAt };
  }

  private mapAcquisition(acq: Acquisition): ActivityItem {
    const needsReview = acq.status === 'needs_review';
    const isError = acq.status === 'failed' || acq.status === 'needs_confirmation' || needsReview;
    const isRunning = ['requested', 'downloading', 'seeding', 'importing', 'processing'].includes(acq.status);
    const isCompleted = acq.status === 'shelved';
    const category = isError ? 'needs_attention' : isRunning ? 'in_progress' : 'completed';
    // A finished download waiting on import is not "downloading" and not "seeding"
    // from the user's side; say what is actually pending.
    const query = new URLSearchParams({ q: acq.editionTitle, returnTo: '/activity' });
    if (acq.candidateId) query.set('candidateId', acq.candidateId);
    const outcome = importOutcomeForAcquisition(acq, this.deps.ingestStore, this.deps.projectListing ?? projectImportOutcome);
    const detail = acq.status === 'seeding' ? 'Downloaded, waiting to import'
      : outcome.importOutcome?.label || acq.detail || acq.status;

    return {
      id: acq.id,
      entityType: 'acquisition',
      rawId: acq.id,
      title: acq.editionTitle,
      source: acq.source,
      subtitle: `Acquisition: ${detail} (${acq.source})`,
      status: isError ? (needsReview ? 'requires_input' : 'error') : isRunning ? 'running' : 'completed',
      category,
      ...outcome,
      progress: {
        percent: acq.progress,
        message: outcome.importOutcome?.label ?? acq.detail ?? undefined,
      },
      error: isError ? (acq.detail || 'Acquisition needs confirmation') : undefined,
      actionRequired: !isError ? undefined : acq.ingestItemId || acq.inboxPath ? {
        type: 'review_intake',
        label: 'Review in Intake',
        targetRoute: acq.ingestItemId ? `/scout/intake?item=${encodeURIComponent(acq.ingestItemId)}` : '/scout/intake',
      } : acq.status === 'failed' && !acq.torrentHash ? {
        type: 'search_again',
        label: 'Search again',
        targetRoute: `/discover/search?${query}`,
      } : {
        type: 'check_transfer',
        label: 'Check transfer',
        targetRoute: `/activity/${encodeURIComponent(acq.id)}`,
      },
      updatedAt: acq.updatedAt,
      startedAt: acq.createdAt,
      completedAt: isCompleted ? acq.updatedAt : undefined,
    };
  }

  private mapOperation(op: OperationSnapshot): ActivityItem {
    const isError = op.status === 'error';
    const isRunning = op.status === 'running' || op.status === 'paused' || op.status === 'cancelling';
    const isCompleted = op.status === 'completed';
    const category = isError ? 'needs_attention' : isRunning ? 'in_progress' : 'completed';

    const current = op.progress?.current ?? 0;
    const total = op.progress?.total ?? 0;
    const percent = total > 0 ? Math.round((current / total) * 100) : 0;

    return {
      id: `op_${op.id}`,
      entityType: 'curator_op',
      rawId: op.id,
      title: `Operation: ${op.type}`,
      subtitle: op.progress?.message || op.status,
      status: isError ? 'error' : isRunning ? 'running' : isCompleted ? 'completed' : 'cancelled',
      category,
      progress: {
        current,
        total,
        percent,
        message: op.progress?.message,
      },
      error: op.error?.message,
      ...(isError
        ? {
            actionRequired: {
              type: 'inspect_op',
              label: 'Inspect Operation',
            },
          }
        : {}),
      updatedAt: op.finishedAt ?? op.updatedAt,
      startedAt: op.createdAt,
      completedAt: op.finishedAt ?? undefined,
    };
  }

  private mapEncodeQueueItem(item: EncodeQueueItem): ActivityItem {
    const isFailed = item.status === 'error' || item.status === 'cancelled';
    const isRunning = item.status === 'running' || item.status === 'queued';
    const category = isFailed ? 'needs_attention' : isRunning ? 'in_progress' : 'completed';
    const detail = item.detail as { message?: string; percent?: number } | null;

    return {
      id: `enc_${item.id}`,
      entityType: 'encode_job',
      rawId: item.id,
      title: item.name || `Encode ${item.id}`,
      subtitle: item.status === 'running' ? 'Encoding to M4B' : item.status === 'queued' ? 'Queued for encoding' : 'Encode failed',
      status: isFailed ? 'error' : item.status === 'queued' ? 'queued' : 'running',
      category,
      progress: {
        percent: detail?.percent ?? 0,
        message: item.status === 'running' ? detail?.message : undefined,
      },
      error: isFailed ? detail?.message : undefined,
      ...(isFailed
        ? {
            actionRequired: {
              type: 'retry_encode',
              label: 'Review in M4B Encoder',
              targetRoute: '/library/manage/audio',
            },
          }
        : {}),
      updatedAt: item.addedAt,
    };
  }

  private mapEncodeHistoryItem(hist: EncodeHistoryItem): ActivityItem | null {
    // History rows are keyed by an autoincrement id, but the feed addresses
    // encode activity by the AudiobookShelf library item id — which is also
    // what the queue mapper emits, so an item keeps its identity across the
    // queue → history transition.
    const rawId = hist.libraryItemId;
    return {
      id: `enc_${rawId}`,
      entityType: 'encode_job',
      rawId,
      title: hist.name || `Encode ${rawId}`,
      subtitle: hist.status === 'completed' ? 'Successfully converted to M4B' : 'Conversion ended',
      status: hist.status === 'completed' ? 'completed' : 'error',
      category: 'completed',
      progress: { percent: 100 },
      updatedAt: hist.finishedAt ?? hist.startedAt,
      completedAt: hist.finishedAt ?? undefined,
    };
  }

  private mapIngestItem(item: IngestJobItem): ActivityItem | null {
    const title =
      item.action?.book?.title ||
      (item.action?.source_path ? path.basename(item.action.source_path) : `Item ${item.id}`);

    // Needs attention: failed OR discovered with duplicate/error
    if (item.state === 'failed' || (item.state === 'discovered' && (item.action?.action_type === 'duplicate' || item.action?.action_type === 'error'))) {
      return {
        id: `ing_${item.id}`,
        entityType: 'ingest_item',
        rawId: item.id,
        title,
        subtitle: item.error || item.action?.reason || 'Requires review before import',
        status: item.state === 'failed' ? 'error' : 'requires_input',
        category: 'needs_attention',
        error: item.error ?? undefined,
        actionRequired: {
          type: 'review_intake',
          label: 'Review in Intake',
          targetRoute: item.action?.reason === COLLECTION_REVIEW_REASON
            ? `/scout/intake?collection=${encodeURIComponent(item.id)}` : `/scout/intake?item=${encodeURIComponent(item.id)}`,
        },
        canImport: item.action?.action_type === 'duplicate' || ((item.action?.action_type === 'move' || item.action?.action_type === 'rename') && item.state === 'failed'),
        updatedAt: item.updatedAt || Date.now(),
      };
    }

    // In progress
    if (INGEST_PROCESSING_STATES.has(item.state) && item.action?.action_type !== 'skip') {
      return {
        id: `ing_${item.id}`,
        entityType: 'ingest_item',
        rawId: item.id,
        title,
        subtitle: INGEST_STATE_LABELS[item.state] || 'Processing',
        status: 'running',
        category: 'in_progress',
        updatedAt: item.updatedAt || Date.now(),
      };
    }

    // Completed
    if (item.state === 'complete' && isPackParent(item)) {
      return {
        id: `ing_${item.id}`, rawId: item.id, title, entityType: 'ingest_item',
        subtitle: 'Multi-book import', category: 'completed', status: 'completed',
        updatedAt: item.updatedAt, completedAt: item.updatedAt,
      };
    }
    const importOutcome = (this.deps.projectListing ?? projectImportOutcome)(item);
    if (importOutcome) {
      return {
        id: `ing_${item.id}`,
        entityType: 'ingest_item',
        rawId: item.id,
        title,
        subtitle: importOutcome.label,
        importOutcome,
        status: 'completed',
        category: 'completed',
        progress: { percent: 100 },
        updatedAt: item.updatedAt || Date.now(),
        completedAt: item.updatedAt,
      };
    }

    return null;
  }

  private mapTorrent(torrent: QbitTorrent): ActivityItem {
    const percent = Math.max(0, Math.min(100, Math.round(torrent.progress * 100)));
    const speed = torrent.dlspeed > 0 ? formatSpeed(torrent.dlspeed) : torrent.state;

    return {
      id: `tor_${torrent.hash}`,
      entityType: 'torrent',
      rawId: torrent.hash,
      title: torrent.name,
      source: 'qBittorrent',
      subtitle: `${speed}${torrent.eta > 0 && torrent.eta < 86400 ? ` · ETA ${Math.round(torrent.eta / 60)}m` : ''}`,
      status: 'running',
      category: 'in_progress',
      progress: {
        percent,
        speed: formatSpeed(torrent.dlspeed),
        eta: torrent.eta,
      },
      updatedAt: Date.now(),
    };
  }
}
