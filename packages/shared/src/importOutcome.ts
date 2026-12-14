export type ImportListing = 'standalone' | 'unconfirmed' | 'setup_incomplete' | 'unknown' | 'verified';

/** User-facing account of a successful file import. */
export interface ImportOutcome {
  listing: ImportListing;
  label: string;
  absUrl?: string;
  recheckItemId?: string;
  warning?: string;
}

export interface ImportCounts {
  imported: number;
  verified: number;
}
